import { cn } from 'cn';
import type { ComponentChildren } from 'preact';
import { lazy, Suspense } from 'preact/compat';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Redirect, useLocation } from 'wouter-preact';
import { CHAPTERS, DUNGEON_FLAWLESS, DUNGEON_REWARDS, STAGES, chapterOpen, dungeonWeapon, stageOpen, weaponSkinOf, type ChapterId, type MeDungeon, type MonsterKind, type StageId } from '@typewizard/shared';
import { useLoadout } from '../account/loadout.js';
import { NO_ACCOUNT } from '../account/model.js';
import { backgroundUrl, spriteUrl } from '../assets/load.js';
import type { Me } from '../auth.js';
import { ShardPill } from '../components/CurrencyPill.js';
import { GrimoireKey } from '../components/Grimoire.js';
import { StaffArt } from '../components/StaffArt.js';
import { TapWhy } from '../components/TapWhy.js';
import { WeaponIcon } from '../components/WeaponIcon.js';
import { WizardFigure } from '../components/WizardFigure.js';
import { SoftCurrencyIcon } from '../currency.js';
import { CHAPTER_ART, CHAPTER_MIST, CLOUD_SEA, HIT_STEP, LOCKER_FROM_PREP, chapterPath, clearedStages, isChapterId, landingChapter, lockerCloseWay, lockerPath, mapNodes, runClock, stageAt, stageMonsters, stagePath, type MapNode } from '../dungeon/chapterLayout.js';
import { MAP_ARRIVAL_CAP_MS, capWait, hitMapData, hitMapNow, lastChapter, rememberChapter, takeMapArrival } from '../dungeon/mapEntry.js';
import { BOOK_FROM_MAP, GRIMOIRE_PATH, bookCloseWay } from '../dungeon/grimoire.js';
import { runGate } from '../dungeon/runGate.js';
import { STAGE_CIRCLE, STAGE_GROUND, STAGE_PICTURE_ASPECT, monsterPortrait, pictureCircles } from '../dungeon/stageArt.js';
import { useT, type Dict } from '../i18n/index.js';
import { useVeil, veil } from '../ui/CloudVeil.js';
import { SPELL_BUFFER, matchSpell } from '../lobbySpells.js';
import { usePhone } from '../phone/mode.js';
import { outfitOf } from '../scene/outfits/index.js';
import { useServices } from '../services.js';
import { useStore } from '../ui/store.js';
import { detourFrom } from './RoomPage.js';

/**
 * docs/SPEC-pve-entrance.md §1.4: a chapter's map (`/chapter/<chapter>`; `/chapter` goes on to one) and a stage's 備戰室 (`/chapter/<chapter>/<number>`), lobby pages
 * (app.tsx Shell). The map is the owner's island picture (dungeon/chapterLayout.ts CHAPTER_ART) with each node's area over
 * it and the nodes' buttons on their painted circles (NODE_PLACES).
 * Without `/api/me`'s `dungeon` (a server without an account database, or no session) both go back to the lobby.
 */

/** /api/me's dungeon once it is read: 'wait' while it is not, 'none' when there is none (→ the lobby). */
export function useDungeon(): { me: Me; dungeon: MeDungeon } | 'wait' | 'none' {
  const { account } = useServices();
  const st = useStore(account?.state ?? NO_ACCOUNT);
  if (!account) return 'none';
  if (!st.loaded) return 'wait';
  return st.me?.dungeon ? { me: st.me, dungeon: st.me.dungeon } : 'none';
}

/** Esc goes `back` (the map → the lobby, a 備戰室 → the map, docs/SPEC-pve-grimoire.md §4: the book → the map), as the lobby's pages do. */
export function useEscBack(back: () => void): void {
  const ref = useRef(back);
  ref.current = back;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('#rewardOverlay')) return;
      e.preventDefault();
      ref.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
}

/**
 * The top band of both pages (§1.4 版面): the way back, then 副本 · the chapter's name (· the stage's number and name), the
 * coins on the right as the lobby shows them; `aside` left of the coins (docs/SPEC-pve-grimoire.md §4: the map's 魔導書 key).
 */
export function TopBand({
  id,
  back,
  backLabel,
  coins,
  aside,
  children,
}: {
  id: string;
  back: () => void;
  backLabel: string;
  coins: number | null;
  aside?: ComponentChildren;
  children: ComponentChildren;
}) {
  return (
    <header id={id} class="relative z-10 flex h-16 flex-none items-center gap-4 px-5 phone:h-auto phone:flex-wrap phone:gap-x-3 phone:gap-y-1.5 phone:px-3 phone:pt-[max(10px,env(safe-area-inset-top))] phone:pb-2">
      <button
        id={`${id}Back`}
        type="button"
        class="btn-paint btn-paint-room flex-none gap-2 font-game leading-none phone:px-3"
        onClick={back}
      >
        <span aria-hidden="true">←</span>
        {backLabel}
      </button>
      <div class="flex min-w-0 flex-wrap items-baseline gap-x-2.5 font-game text-fg text-shadow-[2px_2px_0_#02070f] phone:order-3 phone:basis-full">{children}</div>
      {aside || coins !== null ? (
        <div class="ml-auto flex flex-none items-center gap-4 phone:gap-3">
          {aside}
          {coins !== null ? <ShardPill value={coins} class="flex-none" /> : null}
        </div>
      ) : null}
    </header>
  );
}

export const Dot = () => (
  <span class="text-muted" aria-hidden="true">
    ·
  </span>
);

// ------------------------------------------------------------------------------------------------------------- the map

/**
 * The hit map's pixels (CHAPTER_ART `hit`), read once into memory (dungeon/mapEntry.ts `hitMapData`, which the lobby's START
 * may have read already, docs/SPEC-pve-entry-smooth.md §1); null until loaded (no hit test meanwhile: the buttons still work).
 */
function useHitMap(file: string): ImageData | null {
  const [data, setData] = useState<ImageData | null>(() => hitMapNow(file));
  useEffect(() => {
    let live = true;
    void hitMapData(file).then((d) => {
      if (live && d) setData(d);
    });
    return () => {
      live = false;
    };
  }, [file]);
  return data;
}

/** The node (its index) whose area is under the pointer, by the hit map; null: none, or the map not loaded. */
function nodeUnder(e: MouseEvent, hit: ImageData | null): number | null {
  if (!hit) return null;
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const x = Math.floor(((e.clientX - r.left) / r.width) * hit.width);
  const y = Math.floor(((e.clientY - r.top) / r.height) * hit.height);
  if (x < 0 || y < 0 || x >= hit.width || y >= hit.height) return null;
  const i = Math.round(hit.data[(y * hit.width + x) * 4]! / HIT_STEP) - 1;
  return i >= 0 ? i : null;
}

const enterable = (n: MapNode | undefined): n is MapNode & { stage: StageId } => !!n && n.state !== 'fog' && n.stage !== null;

/**
 * The island (the owner's art, chapterLayout CHAPTER_ART): the picture, and each node's area laid over it — fogged while not
 * open (a little dim and grey, the owner's mist drifting over it inside the area's soft mask, two layers at two speeds; it
 * fades away when the node opens), as painted once open or cleared, lit with a gold glow while the pointer is on it (its
 * area or its button). An open or cleared area is clicked like its button.
 */
function IslandPicture({
  chapter,
  nodes,
  hover,
  onHover,
  onOpen,
}: {
  chapter: ChapterId;
  nodes: readonly MapNode[];
  hover: number | null;
  onHover: (i: number | null) => void;
  onOpen: (stage: StageId) => void;
}) {
  const art = CHAPTER_ART[chapter];
  const hit = useHitMap(art.hit);
  const live = (e: MouseEvent) => {
    const i = nodeUnder(e, hit);
    return i !== null && enterable(nodes[i]) ? i : null;
  };
  return (
    <div
      class={cn('absolute inset-0 select-none', hover !== null && 'cursor-pointer')}
      onMouseMove={(e) => onHover(live(e))}
      onMouseLeave={() => onHover(null)}
      onClick={(e) => {
        const n = nodes[live(e) ?? -1];
        if (enterable(n)) onOpen(n.stage);
      }}
      aria-hidden="true"
    >
      <img src={spriteUrl(art.island)} alt="" draggable={false} class="pointer-events-none absolute inset-0 size-full" />
      {art.areas.map((a, i) => {
        const n = nodes[i];
        const lit = hover === i;
        const fog = !n || n.state === 'fog'; // docs/SPEC-pve-coming-soon.md §2: a 'soon' node's mist is gone too
        return [
          <img
            key={a.file}
            src={spriteUrl(a.file)}
            alt=""
            draggable={false}
            class={cn(
              'pointer-events-none absolute transition-[filter,opacity] duration-200',
              lit
                ? 'brightness-[1.12] saturate-[1.05] drop-shadow-[0_0_4px_rgb(255_209_102/0.7)] drop-shadow-[0_0_12px_rgb(255_209_102/0.4)]'
                : fog
                  ? 'brightness-[0.78] saturate-[0.55]'
                  : 'opacity-0',
            )}
            style={{
              left: `${a.x}%`,
              top: `${a.y}%`,
              width: `${a.w}%`,
              height: `${a.h}%`,
            }}
          />,
          <Mist key={a.fog} mask={a.fog} on={fog} />,
        ];
      })}
      {/* the air: the rocky underside fades into the sky's haze towards its point (the island's own shape as the mask) */}
      <div
        class="pointer-events-none absolute inset-0 bg-[linear-gradient(to_bottom,transparent_52%,rgb(196_214_242/0.35)_72%,rgb(206_222_246/0.7)_96%)]"
        style={{
          maskImage: `url('${spriteUrl(art.island)}')`,
          WebkitMaskImage: `url('${spriteUrl(art.island)}')`,
          maskSize: '100% 100%',
          WebkitMaskSize: '100% 100%',
        }}
      />
    </div>
  );
}

const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
/**
 * Whether the sea of clouds rolls: false (the owner's pick — it stays put, the island bobbing over it; two screen-wide layers
 * fewer to move every frame) or true (each band rolls left, the back one slower: `secs` per tile).
 */
const CLOUD_SEA_MOVES: boolean = false;

/**
 * A band of the sea of clouds (CLOUD_SEA) along the page's bottom (`drop` px of it below the bottom edge), `h` px tall, rolling left a tile every `secs` seconds
 * while CLOUD_SEA_MOVES (still with reduced motion): one behind the island (its point sinks into it) and one in front, hiding the point.
 */
function CloudSea({ h, secs, drop = 0, class: cls }: { h: number; secs: number; drop?: number; class?: string }) {
  const w = Math.round(h * CLOUD_SEA.aspect);
  return (
    <div class={cn('pointer-events-none absolute inset-x-0 overflow-hidden', cls)} style={{ height: `${h}px`, bottom: `${-drop}px` }} aria-hidden="true">
      <div
        class={cn('absolute top-0 left-0 h-full', CLOUD_SEA_MOVES && 'will-change-[translate]')}
        style={{
          width: `calc(100% + ${w}px)`,
          backgroundImage: `url('${spriteUrl(CLOUD_SEA.file)}')`,
          backgroundSize: `${w}px ${h}px`,
          backgroundRepeat: 'repeat-x',
          ['--sea-shift' as string]: `-${w}px`,
          animation: !CLOUD_SEA_MOVES || calm() ? undefined : `chapter-sea ${secs}s linear infinite`,
        }}
      />
    </div>
  );
}

/**
 * How many layers of mist drift over a fogged area: 2 (the owner's pick: a second, smaller tile drifting the other way
 * under the first, for depth) or 1 (one masked layer each, half the masks on the GPU, a thinner mist; tried and set aside).
 */
const MIST_LAYERS: 1 | 2 = 2;

/** The mist over one fogged area: the area's soft mask (the whole island's box), MIST_LAYERS tiles of CHAPTER_MIST drifting under it. */
function Mist({ mask, on }: { mask: string; on: boolean }) {
  const m = `url('${spriteUrl(mask)}')`;
  const tile = (size: number) => ({
    backgroundImage: `url('${spriteUrl(CHAPTER_MIST)}')`,
    backgroundSize: `${size}px ${size}px`,
  });
  return (
    <div
      class={cn('pointer-events-none absolute inset-0 overflow-hidden transition-opacity duration-[1200ms]', !on && 'opacity-0')}
      style={{
        maskImage: m,
        WebkitMaskImage: m,
        maskSize: '100% 100%',
        WebkitMaskSize: '100% 100%',
        maskRepeat: 'no-repeat',
        WebkitMaskRepeat: 'no-repeat',
      }}
    >
      {/* each layer is a tile bigger than the box and moves by exactly one tile per loop, so it never jumps */}
      <div
        class={cn(
          'absolute top-0 left-0 h-[calc(100%+512px)] w-[calc(100%+512px)] will-change-[translate]',
          MIST_LAYERS === 2 ? 'opacity-90' : 'opacity-100',
          on && 'motion-safe:animate-[chapter-mist-a_70s_linear_infinite]',
        )}
        style={tile(512)}
      />
      {MIST_LAYERS === 2 ? (
        <div
          class={cn(
            'absolute top-[-340px] left-0 h-[calc(100%+340px)] w-[calc(100%+340px)] opacity-60 will-change-[translate]',
            on && 'motion-safe:animate-[chapter-mist-b_45s_linear_infinite]',
          )}
          style={tile(340)}
        />
      ) : null}
    </div>
  );
}

/** docs/SPEC-pve-flawless.md §4, §5: the flawless seal (one picture, scaled wherever it shows). */
export const FLAWLESS_SEAL = 'flawless_seal.webp';

/**
 * A node: cleared lit, open stirring (a click enters its 備戰室), fog covered and silent; docs/SPEC-pve-coming-soon.md §2:
 * soon (no stage yet, the one before cleared) uncovered with an inert "coming soon" tag.
 * docs/SPEC-pve-flawless.md §4: a stage cleared flawless has a small gold seal on its label's corner (none otherwise).
 */
function Node({
  n,
  t,
  small,
  lit,
  flawless,
  onHover,
  onOpen,
}: {
  n: MapNode;
  t: Dict;
  small: boolean;
  lit: boolean;
  flawless: boolean;
  onHover: (on: boolean) => void;
  onOpen: (stage: StageId) => void;
}) {
  const place = { left: `${n.x}%`, top: `${n.y}%` };
  const big = n.ring === 'centre';
  if (n.state === 'soon') {
    return (
      <div
        id={`node-${n.index + 1}`}
        data-state="soon"
        class={cn('pointer-events-none absolute flex -translate-x-1/2 flex-col items-center font-game text-fg', small ? 'mt-[8px]' : big ? 'mt-[18px]' : 'mt-[14px]')}
        style={place}
      >
        <span class={cn('flex flex-col items-center rounded-lg border-2 border-transparent bg-[rgb(6_14_28/0.6)] leading-tight whitespace-nowrap opacity-85', small ? 'px-1.5 py-0.5' : 'px-2.5 py-1')}>
          <span class={small ? 'text-[11px] text-muted' : 'text-[12px] text-muted'}>{t.chapter.stageNo(n.index + 1)}</span>
          <b class={cn('text-muted', small ? 'text-[13px]' : 'text-[16px]')}>{t.chapter.nodeSoon}</b>
        </span>
      </div>
    );
  }
  if (n.state === 'fog' || !n.stage) {
    return (
      <div id={`node-${n.index + 1}`} data-state="fog" class="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2" style={place} aria-hidden="true">
        {/* the area's mist covers it (IslandPicture); nothing more on the node */}
      </div>
    );
  }
  const stage = n.stage;
  const text = t.dungeon.stage[stage];
  const open = n.state === 'open';
  return (
    <button
      id={`node-${n.index + 1}`}
      data-state={n.state}
      type="button"
      class={cn(
        'group focus-ring absolute flex -translate-x-1/2 cursor-pointer flex-col items-center gap-1 border-0 bg-transparent p-0 font-game text-fg',
        // the label just under the painted circle on the node's place
        small ? 'mt-[8px]' : big ? 'mt-[18px]' : 'mt-[14px]',
      )}
      style={place}
      onClick={() => onOpen(stage)}
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
    >
      {/* open: a gold edge, to draw the eye (the painted circle above it is the node); brighter while the pointer is on it */}
      <span
        class={cn(
          'flex flex-col items-center rounded-lg border-2 bg-[rgb(6_14_28/0.72)] leading-tight whitespace-nowrap transition-[filter,border-color]',
          open ? 'border-[#ffd166]/80' : 'border-transparent',
          lit ? 'brightness-125' : 'group-hover:brightness-125',
          small ? 'px-1.5 py-0.5' : 'px-2.5 py-1',
        )}
      >
        <span class={small ? 'text-[11px] text-muted' : 'text-[12px] text-muted'}>{t.chapter.stageNo(n.index + 1)}</span>
        <b class={small ? 'text-[13px]' : 'text-[16px]'}>{text.name}</b>
        {n.state === 'cleared' ? <span class="text-[12px] text-amber">{t.chapter.nodeCleared}</span> : null}
      </span>
      {flawless ? (
        <img
          data-flawless="1"
          src={spriteUrl(FLAWLESS_SEAL)}
          alt={t.chapter.nodeFlawless}
          title={t.chapter.nodeFlawless}
          draggable={false}
          class="absolute -top-2.5 -right-3 size-7 rotate-12 drop-shadow-[0_2px_0_rgb(2_7_15/0.7)] phone:-top-2 phone:-right-2.5 phone:size-5"
        />
      ) : null}
    </button>
  );
}

/**
 * `/chapter` (the lobby's START with 副本 picked): no page of its own — on to the map of the chapter last looked at, or of
 * the furthest open one (§1.4). The world page (every chapter as an island) takes this address when a second chapter exists.
 */
export function ChapterIndexPage() {
  const d = useDungeon();
  if (d === 'wait') return null;
  if (d === 'none') return <Redirect to="/" replace />;
  return <Redirect to={chapterPath(landingChapter(d.dungeon, lastChapter()))} replace />;
}

/** docs/SPEC-pve-entry-smooth.md §2: the wizard's locker over a 備戰室, from `/wizard`'s chunk (fetched once the lobby is idle). */
const WizardOverlay = lazy(() => import('./WizardPage.js').then((m) => ({ default: m.WizardOverlay })));
/** docs/SPEC-pve-grimoire.md §4: the book's layer, fetched when it is first opened (tier 5, a chunk of its own as the page it was). */
const GrimoireOverlay = lazy(() => import('./GrimoirePage.js').then((m) => ({ default: m.GrimoireOverlay })));

/**
 * `/chapter/<chapter>`: one island, its nodes (§1.4). docs/SPEC-pve-run-polish.md §4: `/grimoire` is this page too (app.tsx
 * gives both addresses to one route, so going between them never unmounts the map) — no chapter in the address: the map
 * of the chapter `/chapter` would land on, with the book (pages/GrimoirePage.tsx GrimoireOverlay) lying over it. The map
 * is inert under the book; Esc, a click outside the book and the book's ✕ close it (`closeBook`), and so does the
 * browser's Back (the address is a map's again).
 */
export function ChapterMapPage({ params }: { params: { chapter?: string } }) {
  const t = useT();
  const [, navigate] = useLocation();
  const { prefs } = useServices();
  const d = useDungeon();
  const phone = usePhone();
  const [hover, setHover] = useState<number | null>(null);
  // back to the academy through the clouds (the way the lobby's START came here), the lobby drifting them apart behind
  const leaving = useRef(false);
  const toLobby = () => {
    if (leaving.current) return;
    leaving.current = true;
    void veil.cover().then(() => {
      navigate('/', { replace: true });
      veil.reveal();
    });
  };
  const book = params.chapter === undefined;
  // closing the book: back to the map that opened it, or (the address opened by itself) this entry becomes the map's
  const closing = useRef(false);
  const mapOf = useRef('/chapter');
  const closeBook = () => {
    if (closing.current) return;
    if (bookCloseWay(history.state) === 'back') {
      closing.current = true; // the address changes a moment later: a second Esc must not go back twice
      history.back();
    } else navigate(mapOf.current, { replace: true });
  };
  const byKey = useRef(false);
  useEffect(() => {
    closing.current = false;
    // closed with Esc: the keyboard goes back to the key that opens it (the map was inert meanwhile)
    if (!book && byKey.current) document.getElementById('grimoireKey')?.focus({ preventScroll: true });
    byKey.current = false;
  }, [book]);
  // Esc: the book first, when it is open (not the map's way back to the lobby)
  useEscBack(
    book
      ? () => {
          byKey.current = true;
          closeBook();
        }
      : toLobby,
  );
  // came in through the lobby's clouds (its START with 副本 picked): drift them apart now the map is up (no-op otherwise).
  // docs/SPEC-pve-entry-smooth.md §1.2: through START's clouds (dungeon/mapEntry.ts marked it, and they still cover the
  // screen) — once the pictures START began loading are decoded, at most MAP_ARRIVAL_CAP_MS from now; any other way in: now
  const veiled = useVeil();
  const [arrival] = useState(() => {
    const a = takeMapArrival();
    return a && (veiled === 'cover' || veiled === 'covered') ? a : null;
  });
  useEffect(() => {
    if (!arrival) return veil.reveal();
    void capWait(arrival, MAP_ARRIVAL_CAP_MS).then(() => veil.reveal());
  }, []);
  // §1.3: and the mist, the sea of clouds and the floating island hold their first frame until the clouds are gone
  const still = arrival !== null && veiled !== 'off';
  // the book's address names no chapter: the one `/chapter` lands on (§4)
  const id = d === 'wait' || d === 'none' ? '' : book ? landingChapter(d.dungeon, lastChapter()) : (params.chapter ?? '');
  const shown = d !== 'wait' && d !== 'none' && isChapterId(id) && chapterOpen(id, clearedStages(d.dungeon)) ? id : null;
  if (shown) mapOf.current = chapterPath(shown);
  // docs/SPEC-dungeon-new-badge.md §1.3: the map is up (from START or a /chapter/… address alike) — the lobby's NEW tags go
  useEffect(() => {
    if (shown) prefs.markDungeonSeen();
  }, [shown]);
  useEffect(() => {
    if (shown) rememberChapter(shown);
  }, [shown]);
  if (d === 'wait') return null;
  if (d === 'none') return <Redirect to="/" replace />;
  // an address that names no chapter, or one not open yet: on to a chapter that is (the first always is — no loop)
  if (!shown) return <Redirect to={chapterPath(landingChapter(d.dungeon, null))} replace />;
  const nodes = mapNodes(d.dungeon, shown);
  const open = (stage: StageId) => navigate(stagePath(stage));
  // a chapter's name is written on its stages' texts; its first node always has one
  const first = CHAPTERS[shown].nodes[0].stage;
  const chapter = t.dungeon.stage[first].chapter;
  return (
    <>
      <div
        id="chapterMap"
        inert={book}
        data-still={still ? '' : undefined}
        class={cn('absolute inset-0 z-10 flex flex-col bg-[rgb(6_14_28/0.12)] phone:overflow-y-auto phone:overscroll-contain', still && '[&_*]:[animation-play-state:paused]!')}
      >
        {/* the sea of clouds behind the island: its rocky point sinks into it */}
        <CloudSea h={330} secs={170} drop={60} class="opacity-90 saturate-[0.85]" />
        <TopBand
          id="mapBand"
          back={toLobby}
          backLabel={t.chapter.backToLobby}
          coins={d.me.inventory?.coins ?? null}
          aside={<GrimoireKey count={d.dungeon.grimoire} t={t} onOpen={() => navigate(GRIMOIRE_PATH, { state: BOOK_FROM_MAP })} />}
        >
          <span class="text-[15px] text-muted">{t.chapter.mode}</span>
          <Dot />
          <h1 class="m-0 font-title text-[26px] leading-tight font-bold text-gold">{chapter}</h1>
        </TopBand>
        <main class="relative flex min-h-0 flex-1 flex-col items-center justify-center gap-2 pb-6 phone:pt-4">
          {/* pinned just under the top band: the island is raised into the space above it */}
          <p class="absolute top-[4px] left-1/2 z-10 m-0 -translate-x-1/2 font-game text-[14px] whitespace-nowrap text-muted text-shadow-[1px_1px_0_#02070f] phone:static phone:translate-x-0">
            {t.chapter.mapHint}
          </p>
          {/* the island's box at its picture's shape (CHAPTER_ART aspect); the nodes sit on it by % (chapterLayout NODE_PLACES).
              Phone: shrunk to the column's width (the places stay the same, the labels get smaller) */}
          <div
            id="chapterIsland"
            class="relative -mt-[70px] w-[min(900px,calc(100%-48px))] will-change-[translate] phone:mt-0 motion-safe:animate-[chapter-island-float_7s_ease-in-out_infinite_alternate] phone:w-[calc(100%-8px)]"
            style={{ aspectRatio: String(CHAPTER_ART[shown].aspect) }}
          >
            <IslandPicture chapter={shown} nodes={nodes} hover={hover} onHover={setHover} onOpen={open} />
            {nodes.map((n) => (
              <Node
                key={n.index}
                n={n}
                t={t}
                small={phone}
                lit={hover === n.index}
                flawless={!!n.stage && !!d.dungeon.flawless?.includes(n.stage)}
                onHover={(on) => setHover(on ? n.index : null)}
                onOpen={open}
              />
            ))}
          </div>
        </main>
        {/* and in front of it, over the point (never over a node: they are all higher) */}
        <CloudSea h={210} secs={95} drop={60} />
      </div>
      {/* §4: the book over the map (its own Suspense: the map must not blank while the book's code is fetched) */}
      {book ? (
        <Suspense fallback={null}>
          <GrimoireOverlay onClose={closeBook} />
        </Suspense>
      ) : null}
    </>
  );
}

// ------------------------------------------------------------------------------------------------------------- 備戰室

/** Each monster's chip colour on the stage panel (shown until its portrait is in, or when it cannot be loaded): its placeholder's colour on the stage. */
const MONSTER_TINT: Record<MonsterKind, string> = { mossling: '#6fae5a', stump: '#8a5a32', bloom: '#b565d8', stag: '#8a5a34' };

/** A stage's own touch on its picture: docs/SPEC-pve-stage2.md §6, 孢子窪's spore mist drifting over the ground (its colour). */
const STAGE_MIST: Partial<Record<StageId, string>> = { 'woods-2': 'rgb(199 139 255 / 0.34)' };

/**
 * docs/SPEC-pve-run-polish.md §2: the stage's picture — the ground the run is fought on (dungeon/stageArt.ts STAGE_GROUND:
 * the painted base and the stage's overlay, the files the run itself loads), whole, at the run's frame; its circles where
 * the run's camera draws them (`pictureCircles`), the one the run starts on bright and the others dim; a stage's own touch
 * over it (STAGE_MIST: the mist tile of the chapter map as a mask, drifting).
 */
function StagePicture({ stage }: { stage: StageId }) {
  const { base, overlay } = STAGE_GROUND[stage];
  const mist = STAGE_MIST[stage];
  const tile = `url('${spriteUrl(CHAPTER_MIST)}')`;
  return (
    <div
      id="stagePicture"
      data-stage={stage}
      class="relative w-full flex-none overflow-hidden rounded-lg border-2 border-[#3a2a16] bg-[#3d6b33] select-none"
      style={{ aspectRatio: String(STAGE_PICTURE_ASPECT) }}
      aria-hidden="true"
    >
      <img src={backgroundUrl(base)} alt="" draggable={false} class="absolute inset-0 size-full" />
      {overlay ? <img key={overlay} src={backgroundUrl(overlay)} alt="" draggable={false} class="absolute inset-0 size-full" /> : null}
      {mist ? (
        <div
          class="absolute top-0 left-0 h-[calc(100%+512px)] w-[calc(100%+512px)] will-change-[translate] motion-safe:animate-[chapter-mist-a_70s_linear_infinite]"
          style={{ background: mist, maskImage: tile, WebkitMaskImage: tile, maskSize: '512px 512px', WebkitMaskSize: '512px 512px' }}
        />
      ) : null}
      {pictureCircles(stage).map((c, i) => (
        <span
          key={i}
          data-circle={i}
          data-start={c.start}
          class="absolute -translate-x-1/2 -translate-y-1/2"
          style={{ left: `${c.x}%`, top: `${c.y}%`, width: `${c.w}%`, height: `${c.h}%` }}
        >
          {/* its light on the ground: there before the painted circle is in, and brighter under the start */}
          <i class={cn('absolute inset-[18%] rounded-[50%] blur-[3px]', c.start ? 'bg-[rgb(255_226_150/0.7)]' : 'bg-[rgb(255_236_190/0.25)]')} />
          <img
            src={backgroundUrl(STAGE_CIRCLE.file)}
            alt=""
            draggable={false}
            class={cn('absolute inset-0 size-full', c.start ? 'brightness-[1.25] drop-shadow-[0_0_4px_rgb(255_209_102/1)] drop-shadow-[0_0_10px_rgb(255_209_102/0.8)]' : 'opacity-80')}
          />
        </span>
      ))}
    </div>
  );
}

/**
 * docs/SPEC-pve-run-polish.md §2: one of the stage's monsters — its portrait in a round frame (dungeon/stageArt.ts
 * `monsterPortrait`, 44 px) with its name under it; until the portrait is in, and when it cannot be loaded, the chip it
 * was before (a dot of its colour and its name).
 */
function MonsterFace({ kind, name }: { kind: MonsterKind; name: string }) {
  const [state, setState] = useState<'wait' | 'ok' | 'bad'>('wait');
  const img = useRef<HTMLImageElement>(null);
  // a portrait already in the browser's cache may be complete before its handlers are on
  useEffect(() => {
    const el = img.current;
    if (el?.complete) setState(el.naturalWidth > 0 ? 'ok' : 'bad');
  }, []);
  const ok = state === 'ok';
  return (
    <span
      data-monster={kind}
      data-portrait={state}
      title={name}
      class={cn(
        'flex items-center font-bold',
        ok ? 'w-[76px] flex-col gap-0.5 text-center text-[12px] leading-tight' : 'gap-1.5 rounded-full border border-[#c9a96b] bg-[rgb(255_250_235/0.6)] py-px pr-2.5 pl-1 text-[13px]',
      )}
    >
      {state === 'bad' ? null : (
        <span class={cn('flex-none overflow-hidden rounded-full border-2 border-[#c9a96b] bg-[rgb(58_42_22/0.82)]', ok ? 'size-11' : 'hidden')}>
          <img ref={img} src={spriteUrl(monsterPortrait(kind))} alt="" draggable={false} class="size-full object-cover" onLoad={() => setState('ok')} onError={() => setState('bad')} />
        </span>
      )}
      {ok ? null : <i class="size-4 rounded-full" style={{ background: MONSTER_TINT[kind] }} aria-hidden="true" />}
      {name}
    </span>
  );
}

/**
 * `/chapter/<chapter>/<number>`: the stage's 備戰室 (§1.4 版面). The forest's own colours (not the lobby's sky); the top band; on the
 * left third the shared block (my wizard on the circle, name and level, the loadout: the staff held now, 換裝 → /wizard and
 * back here); on the right the stage's panel; START at the bottom centre (the START / PLAY spell too) → `enter`. The
 * refusals of `enter` are said over START. Phone mode: one column, and 需要鍵盤 where START would be.
 */
export function StagePrepPage({ params }: { params: { chapter?: string; no?: string; locker?: string } }) {
  const t = useT();
  const [, navigate] = useLocation();
  const { account } = useServices();
  const d = useDungeon();
  const l = useLoadout();
  const phone = usePhone();
  const run = useStore(runGate.view);
  const chapter = params.chapter ?? '';
  const mapPath = isChapterId(chapter) ? chapterPath(chapter) : '/chapter';
  // the address is the chapter and the stage's number on its map (`/chapter/woods/1`)
  const id = (isChapterId(chapter) && /^[1-9]\d?$/.test(params.no ?? '') && stageAt(chapter, Number(params.no))) || null;
  const toMap = () => navigate(mapPath, { replace: true });
  // docs/SPEC-pve-entry-smooth.md §2: the locker over this page (`…/wizard`). Closing goes back to this page's own entry when
  // it opened the locker, else (the address opened by itself) the entry becomes this page's
  const locker = params.locker !== undefined;
  const prepPath = `${mapPath}/${params.no ?? ''}`;
  const closingLocker = useRef(false);
  const closeLocker = () => {
    if (closingLocker.current) return;
    if (lockerCloseWay(history.state) === 'back') {
      closingLocker.current = true; // the address changes a moment later: a second click or Esc must not go back twice
      history.back();
    } else navigate(prepPath, { replace: true });
  };
  // the button that opened it gets the focus back when it closes (this page is inert meanwhile)
  const opener = useRef<string | null>(null);
  const lockerOpen = useRef(locker);
  lockerOpen.current = locker;
  useEffect(() => {
    closingLocker.current = false;
    if (locker) return;
    if (opener.current) document.getElementById(opener.current)?.focus({ preventScroll: true });
    opener.current = null;
  }, [locker]);
  // Esc: the locker first, when it is open (not this page's way back to the map); this is the locker's only Esc handler
  useEscBack(locker ? closeLocker : toMap);
  // the run's code and its stage's, ahead of START (they are not in the start-up tiers)
  useEffect(() => {
    void import('./RunPage.js').catch(() => {});
    void import('../scene/dungeon/DungeonScene.js').catch(() => {});
  }, []);
  // a refusal is this visit's (or the result card's 再打一次 that brought me here): forgotten when the page closes
  useEffect(() => () => runGate.clearRefusal(), []);
  const entering = run.status === 'entering';
  const start = async () => {
    const s = runGate.state.status;
    if (phone || id === null || (s !== 'none' && s !== 'ended')) return;
    if (account && !(await account.beforePlay())) return;
    void runGate.enter(id, dungeonWeapon(l.weapon));
  };
  const startRef = useRef(start);
  startRef.current = start;
  // the lobby's START / PLAY spell (lobbySpells.ts), typed anywhere on the page but in a field
  useEffect(() => {
    let typed = '';
    const onKey = (e: KeyboardEvent) => {
      if (lockerOpen.current || e.ctrlKey || e.metaKey || e.altKey || e.repeat || !/^[a-z]$/i.test(e.key)) return;
      const a = document.activeElement as HTMLElement | null;
      if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable)) return;
      typed = (typed + e.key.toLowerCase()).slice(-SPELL_BUFFER);
      if (matchSpell(typed)?.action !== 'play') return;
      typed = '';
      void startRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  if (d === 'wait') return null;
  if (d === 'none') return <Redirect to="/" replace />;
  if (id === null || !stageOpen(id, clearedStages(d.dungeon))) return <Redirect to={mapPath} replace />;
  const stage: StageId = id;
  const text = t.dungeon.stage[stage];
  const rec = d.dungeon.stages[stage];
  const reward = DUNGEON_REWARDS[stage];
  const claimed = rec.clearedAt !== null;
  // docs/SPEC-pve-flawless.md §4: the flawless seal's slot beside the first clear (gold once earned, empty before), with its hint
  const flawless = !!d.dungeon.flawless?.includes(stage);
  const chapterId = (Object.keys(CHAPTERS) as ChapterId[]).find((c) => CHAPTERS[c].nodes.some((n) => n.stage === stage));
  const frame = chapterId ? DUNGEON_FLAWLESS.frames[chapterId] : undefined;
  const flawlessTip = t.chapter.flawlessTip(DUNGEON_FLAWLESS.firstCoins, frame ? (t.profile.frame.name[frame] ?? frame) : '');
  const no = Number(params.no);
  const waves = STAGES[stage].waves.length;
  const refusal = run.refusal && run.stage === stage ? run.refusal : null;
  // two ways into the same locker, each to its own tab: the figure to the looks, the staff slot to the staffs
  // (docs/SPEC-pve-entry-smooth.md §2: lying over this page, at this page's address and `/wizard`)
  const toWizard = (tab?: 'hat') => {
    opener.current = tab ? 'prepFigure' : 'prepStaff';
    navigate(lockerPath(prepPath) + (tab ? `?tab=${tab}` : ''), { state: LOCKER_FROM_PREP });
  };
  // a cell not owned opens the shop, as from `/wizard`; the shop's way back comes back to the locker over this page
  const lockerToShop = () => {
    detourFrom(lockerPath(prepPath));
    navigate('/shop');
  };
  const skin = weaponSkinOf(l.equipped, l.weapon) ?? undefined;
  return (
    <>
      <div
        id="stagePrep"
        inert={locker}
        class="absolute inset-0 z-10 flex flex-col overflow-hidden bg-[rgb(6_14_28/0.12)] font-game text-fg phone:overflow-y-auto phone:overscroll-contain"
      >
        <TopBand id="prepBand" back={toMap} backLabel={t.chapter.toMap} coins={d.me.inventory?.coins ?? null}>
          <span class="text-[15px] text-muted">{t.chapter.mode}</span>
          <Dot />
          <span class="text-[17px]">{text.chapter}</span>
          <Dot />
          <span class="text-[15px] text-muted">{t.chapter.stageNo(no)}</span>
          <h1 class="m-0 font-title text-[26px] leading-tight font-bold text-gold">{text.name}</h1>
        </TopBand>

        <div class="relative grid min-h-0 flex-1 grid-cols-[1fr_2fr] gap-8 px-10 pt-2 pb-2 phone:flex phone:flex-none phone:flex-col phone:gap-3 phone:px-3">
          {/* the shared block (§1.4: where it sits and its size are the ones the ranked 備戰室 will use) */}
          <section id="prepWizard" class="flex min-h-0 flex-col items-center justify-center gap-2 phone:grid phone:grid-cols-[auto_1fr] phone:items-center phone:gap-x-4">
            <button
              id="prepFigure"
              type="button"
              class="relative isolate flex cursor-pointer justify-center border-0 bg-transparent px-6 pb-[40px] hover:brightness-[1.08] focus-visible:drop-shadow-[0_0_6px_#fff] phone:row-span-3 phone:px-1 phone:pb-[20px]"
              title={t.chapter.changeOutfit}
              onClick={() => toWizard('hat')}
            >
              <i
                class="absolute bottom-0 left-1/2 z-[-1] h-[84px] w-[260px] -translate-x-1/2 bg-[length:100%_100%] bg-no-repeat phone:h-[42px] phone:w-[130px]"
                style={{ backgroundImage: `url('${spriteUrl('lobby_runes_only.webp')}')` }}
                aria-hidden="true"
              />
              <WizardFigure weapon={l.weapon} outfit={outfitOf(l.equipped)} scale={phone ? 5 : 11} bend />
            </button>
            <div class="flex items-baseline gap-2.5 phone:flex-wrap">
              <b id="prepName" class="max-w-[260px] truncate text-[20px]">{l.name}</b>
              {l.level !== null ? <span class="text-[18px] font-bold text-amber text-shadow-[2px_2px_0_#4a3400]">{`Lv ${l.level}`}</span> : null}
            </div>
            {/* the loadout: the staff held now (later: the dungeon's gear slots to its right — none shown in this version) */}
            <div class="flex items-center gap-3">
              <button
                id="prepStaff"
                type="button"
                class="focus-ring flex cursor-pointer items-center gap-2.5 rounded-xl border-2 border-[#c9a96b] bg-[rgb(20_14_6/0.55)] py-1.5 pr-4 pl-2 text-left text-fg hover:border-[#ffd166]"
                title={`${t.weapon[l.weapon].name} · ${t.lobby.changeWeapon}`}
                onClick={() => toWizard()}
              >
                <span class="flex h-[64px] w-[34px] items-center justify-center phone:h-[48px]">
                  <StaffArt weapon={l.weapon} height={phone ? 48 : 64} skin={skin} />
                </span>
                <span class="flex flex-col leading-tight">
                  <span class="text-[12px] text-muted">{t.chapter.loadout}</span>
                  <b class="flex items-center gap-1 text-[16px]">
                    <WeaponIcon weapon={l.weapon} size={16} />
                    <span id="prepStaffName">{t.weapon[l.weapon].shortName}</span>
                  </b>
                </span>
              </button>
            </div>
          </section>

          {/* the stage's panel: its picture (the run's ground, whole) beside its name, lines and numbers; phone: the picture above them */}
          <section
            id="prepStage"
            class="panel theme-paper grid min-h-0 grid-cols-[minmax(0,13fr)_minmax(0,9fr)] items-center gap-x-6 gap-y-3 self-center overflow-y-auto px-7 pt-6 pb-5 text-left text-[#3b2a1e] phone:grid-cols-1 phone:self-stretch phone:overflow-visible phone:px-4"
          >
            <StagePicture stage={stage} />
            <div class="flex min-w-0 flex-col gap-3">
              <div class="flex items-baseline gap-3">
                <span class="text-[14px] text-muted">{t.chapter.stageNo(no)}</span>
                <h2 id="prepStageName" class="m-0 font-title text-[30px] leading-tight font-bold">{text.name}</h2>
              </div>
              <div id="prepLines" class="flex flex-col gap-0.5 text-[15px] leading-snug">
                <span>{text.line1}</span>
                <span>{text.line2}</span>
              </div>
              <dl class="m-0 grid grid-cols-[auto_1fr] items-center gap-x-5 gap-y-2 text-[15px] phone:gap-x-3">
                <dt class="text-muted">{t.chapter.firstClear}</dt>
                <dd id="prepFirstClear" class="m-0 flex flex-wrap items-center gap-2">
                  {claimed ? (
                    <span class="rounded-full border border-[#9a8a6a] px-2.5 py-px text-[13px] font-bold text-muted">{t.chapter.claimed}</span>
                  ) : (
                    <>
                      <b>{t.chapter.xp(reward.firstXp)}</b>
                      <span class="flex items-center gap-1 font-bold">
                        <SoftCurrencyIcon size={18} />
                        {reward.firstCoins}
                      </span>
                    </>
                  )}
                  <TapWhy why={flawlessTip} align="left">
                    <span
                      id="prepFlawless"
                      data-earned={flawless ? '1' : '0'}
                      class={cn(
                        'ml-1 flex cursor-help items-center gap-1.5 rounded-full border py-0.5 pr-2.5 pl-0.5 text-[13px] font-bold',
                        flawless ? 'border-[#c99a3a] bg-[rgb(255_214_110/0.22)] text-[#7a5200]' : 'border-dashed border-[#9a8a6a] text-muted',
                      )}
                      title={flawlessTip}
                    >
                      {flawless ? (
                        <img src={spriteUrl(FLAWLESS_SEAL)} alt="" draggable={false} class="size-7 drop-shadow-[0_1px_0_rgb(58_42_22/0.5)]" />
                      ) : (
                        <i class="block size-7 rounded-[40%_40%_50%_50%/35%_35%_65%_65%] border-2 border-dashed border-[#b8a57e] bg-[rgb(58_42_22/0.06)]" aria-hidden="true" />
                      )}
                      {t.chapter.flawless}
                      <span class="sr-only">{flawless ? t.chapter.flawlessDone : t.chapter.flawlessNot}</span>
                    </span>
                  </TapWhy>
                </dd>
                <dt class="text-muted">{t.chapter.clears}</dt>
                <dd id="prepClears" class="m-0 font-bold tabular-nums">{rec.clears}</dd>
                <dt class="text-muted">{t.chapter.best}</dt>
                <dd id="prepBest" class="m-0 font-bold tabular-nums">{rec.bestMs === null ? '—' : runClock(rec.bestMs)}</dd>
                {/* the monsters' portraits take the row under their label, the panel's whole width */}
                <dt class="col-span-2 text-muted">{t.chapter.monsters}</dt>
                <dd id="prepMonsters" class="col-span-2 m-0 -mt-1 flex flex-wrap items-center gap-1.5">
                  {stageMonsters(stage).map((k) => (
                    <MonsterFace key={k} kind={k} name={t.dungeon.monster[k]} />
                  ))}
                  <span class="ml-1 text-[13px] text-muted">{t.chapter.waves(waves)}</span>
                </dd>
              </dl>
            </div>
          </section>
        </div>

        {/* START at the bottom centre (§1.4); a refusal over it */}
        <footer class="relative flex flex-none flex-col items-center gap-2 pt-1 pb-7 phone:sticky phone:bottom-0 phone:mt-auto phone:bg-[rgb(8_24_14/0.92)] phone:pt-2.5 phone:pb-[max(12px,env(safe-area-inset-bottom))]">
          <p id="prepError" class={cn('m-0 min-h-5 text-center text-[15px] font-bold text-[#ffb3a7] text-shadow-[1px_1px_0_#02070f]', !refusal && 'invisible')} role="status">
            {refusal ? errorText(t, refusal.code) : ''}
          </p>
          {phone ? (
            <div id="prepNeedKeyboard" class="flex h-14 min-w-[220px] items-center justify-center rounded-xl border-2 border-dashed border-[#c9a96b] px-8 text-[20px] font-bold text-[#e8d9a8]">
              ⌨ {t.chapter.needKeyboard}
            </div>
          ) : (
            <button id="prepStart" type="button" class="btn-paint btn-paint-start min-w-[260px] px-12 text-[30px]" disabled={entering} onClick={() => void start()}>
              {entering ? t.chapter.entering : t.common.start}
            </button>
          )}
        </footer>
      </div>
      {/* §2: the locker over this page (its own Suspense: the page must not blank while the locker's code is fetched) */}
      {locker ? (
        <Suspense fallback={null}>
          <WizardOverlay onClose={closeLocker} toShop={lockerToShop} />
        </Suspense>
      ) : null}
    </>
  );
}

/** A refusal's line (`t.error[code]`; an unknown code shows as itself). */
function errorText(t: Dict, code: string): string {
  return Object.hasOwn(t.error, code) ? t.error[code as keyof Dict['error']] : code;
}
