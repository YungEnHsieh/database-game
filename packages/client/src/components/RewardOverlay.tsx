import { cn } from 'cn';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { useLocation } from 'wouter-preact';
import { AVATAR_FRAMES, COIN_TAG_COINS, attackFor, hpMaxFor, type WeaponId } from '@typewizard/shared';
import { useLoadout } from '../account/loadout.js';
import { NO_ACCOUNT } from '../account/model.js';
import { spriteUrl } from '../assets/load.js';
import { SoftCurrencyIcon } from '../currency.js';
import { dictOf, itemText, useT, type Dict } from '../i18n/index.js';
import { QUEST_DAY_COINS, QUEST_ICON, QUEST_ROWS, type Reward, nextGoal, rewards, setPieces, shiftReward } from '../rewards.js';
import { outfitOf } from '../scene/outfits/index.js';
import { useServices } from '../services.js';
import type { ShareCode } from '../share.js';
import { useStore } from '../ui/store.js';
import { runGate } from '../dungeon/runGate.js';
import { ShareButton } from './ShareButton.js';
import { PlayerAvatar } from './PlayerAvatar.js';
import { StaffArt } from './StaffArt.js';
import { WizardFigure } from './WizardFigure.js';

/** Keys close the page only this long after it shows (the player may still be typing the last word). */
const KEY_DELAY_MS = 500;

/**
 * The pages a reward waits behind (it shows once the player is off them): a match, the tutorial, the sound demo;
 * docs/SPEC-pve-entrance.md §1.5: a dungeon run — until its result card is up (a level-up shows over it, as over /results).
 */
const HOLD_PATH = /^\/(?:play|tutorial|demo|run)(?:\/|$)/;

/**
 * §1.3 "開著的時候底下的畫面不吃鍵盤": one keydown listener on window in the capture phase, added when this module loads (before
 * any page adds its own), so it runs first and stops every key from reaching the page. Enter, Space and Esc close the
 * reward; Tab moves between the page's own buttons. The share menu (docs/SPEC-share-menu.md; with the fallback field to copy by
 * hand) handles its own keys (Esc closes the menu, not the page) and keeps them from the page under it.
 */
let open: { root: HTMLElement; close: () => void; wakeAt: number } | null = null;

function guard(e: KeyboardEvent): void {
  const o = open;
  if (!o) return;
  const target = e.target instanceof HTMLElement && o.root.contains(e.target) ? e.target : null;
  // the share menu's keys go to it (it stops them there)
  if (target?.closest('[data-share-menu]')) return;
  e.stopImmediatePropagation();
  if (e.key === 'Tab') {
    e.preventDefault();
    const items = [...o.root.querySelectorAll<HTMLElement>('button')];
    if (!items.length) return;
    const i = target ? items.indexOf(target) : -1;
    items[(i + (e.shiftKey ? -1 : 1) + items.length) % items.length]!.focus();
    return;
  }
  const close = e.key === 'Enter' || e.key === ' ' || e.key === 'Escape';
  // a focused secondary button (share) is pressed by Enter / Space as usual
  if (target instanceof HTMLButtonElement && !target.dataset.rewardMain && (e.key === 'Enter' || e.key === ' ')) return;
  e.preventDefault();
  if (close && !e.repeat && performance.now() >= o.wakeAt) o.close();
}

if (typeof window !== 'undefined') window.addEventListener('keydown', guard, true);

/**
 * One theme's content: the small line, the picture (or big text; null: none), the headline, the body, the main button, the
 * share text (null: no share button).
 */
interface View {
  art: ComponentChildren | null;
  headline: string | null;
  body: ComponentChildren;
  main: string;
  /** the share code, its sentence and the share picture's two lines (docs/SPEC-share-menu.md §1.2); null: no share button */
  share: { code: ShareCode; sentence: string; image: readonly [string, string] } | null;
  /** docs/SPEC-pve-flawless.md §4: where the main button goes after closing the page (absent: nowhere) */
  go?: string;
}

const LINE = 'm-0 text-[17px] leading-snug';

function statLines(t: Dict, from: number, to: number) {
  return (
    <>
      <p class={cn(LINE, 'font-bold tabular-nums')}>{t.match.hpMax(hpMaxFor(from), hpMaxFor(to))}</p>
      {attackFor(from) !== attackFor(to) ? <p class={cn(LINE, 'font-bold tabular-nums')}>{t.match.attack(attackFor(from), attackFor(to))}</p> : null}
    </>
  );
}

/** §1.3: the `level` page's next goal and a bar of this level over the goal's (levels, not XP); nothing when there is none. */
function Goal({ t, level, owned }: { t: Dict; level: number; owned: readonly string[] }) {
  const g = nextGoal(level, owned);
  if (!g) return null;
  const name = t.weapon[g.weapon].name;
  const n = g.level - level;
  return (
    <div id="rewardGoal" class="mt-1 flex w-[300px] flex-col phone:w-full phone:max-w-[300px] items-center gap-1.5">
      <p class="m-0 text-[15px] text-muted">{g.kind === 'gate' ? t.reward.goalGate(n, name) : t.reward.goalShop(n, name)}</p>
      <div class="h-2.5 w-full overflow-hidden rounded-full border border-edge bg-sunk">
        <i class="block h-full bg-[linear-gradient(90deg,#c98a1e,#f6b73c)]" style={{ width: `${Math.round((100 * level) / g.level)}%` }} />
      </div>
    </div>
  );
}

const STAFF_PX = 176;

/**
 * §1.3 (owner's change): a level-up that unlocked a weapon — in place of the next goal, a framed 新武器 block under the HP
 * lines: the staff, 你拿到了火杖, where to pick it. Above the HP lines in weight, below the big level.
 */
function NewWeapon({ t, weapon }: { t: Dict; weapon: WeaponId }) {
  return (
    <div id="rewardWeapon" class="relative mt-3 flex w-[380px] items-center phone:w-full gap-4 rounded-md border-2 border-[#c99a3a] bg-[linear-gradient(180deg,#fff6dc,#f6e2ad)] py-2.5 pr-4 pl-3 text-left shadow-[0_0_16px_rgb(255_200_90/0.45)]">
      <span class="absolute -top-3 left-1/2 -translate-x-1/2 rounded-sm bg-[#9a6a00] px-2.5 py-0.5 text-xs font-bold tracking-[2px] whitespace-nowrap text-[#fff4d6] uppercase">
        {t.reward.newWeapon}
      </span>
      <span class="flex h-[96px] w-[56px] flex-none items-center justify-center motion-safe:animate-[reward-pop_650ms_cubic-bezier(0.2,0.9,0.3,1.2)_350ms_both]">
        <StaffArt weapon={weapon} height={96} />
      </span>
      <span class="flex min-w-0 flex-col gap-1">
        <b class="font-title text-[24px] leading-tight phone:text-[21px]">{t.reward.got(t.weapon[weapon].name)}</b>
        <span class="text-[15px] text-muted">{t.reward.weaponHint}</span>
      </span>
    </div>
  );
}

/** The ticks come in one after another this far apart (docs/SPEC-quest-reward.md §1.2; all at once when motion is reduced). */
const TICK_STEP_MS = 150;
/** …the first one once the page has faded in */
const TICK_FIRST_MS = 300;

/** One quest row's coins: the amount and the coin. */
function Coins({ n, size }: { n: number; size: number }) {
  return (
    <span class="flex flex-none items-center gap-1 font-bold tabular-nums">
      +{n}
      <SoftCurrencyIcon size={size} />
    </span>
  );
}

/**
 * docs/SPEC-quest-reward.md §1.2: the `quests` page's body — the three quests ticked (lobby icons and names, each one's
 * coins), the completion bonus bigger, the day's total. No wizard, no share, no next goal.
 */
function QuestList({ t }: { t: Dict }) {
  return (
    <>
      <ul id="rewardQuests" class="m-0 mt-2 flex w-[380px] list-none phone:w-full flex-col gap-2 p-0">
        {QUEST_ROWS.map((q, i) => (
          <li key={q.quest} class="flex items-center gap-3 rounded-md border border-edge bg-sunk px-3 py-1.5 text-left text-[17px] phone:gap-2.5 phone:px-2.5 phone:text-[16px]">
            <img class="size-8 flex-none object-contain" src={spriteUrl(QUEST_ICON[q.quest])} alt="" draggable={false} />
            <span class="min-w-0 flex-1">{t.lobby.quests[q.quest]}</span>
            <Coins n={COIN_TAG_COINS[q.tag]} size={18} />
            <span
              class="flex size-6 flex-none items-center justify-center rounded-full bg-[#3f8f3a] text-white motion-safe:animate-[reward-pop_420ms_cubic-bezier(0.2,0.9,0.3,1.2)_both]"
              style={{ animationDelay: `${TICK_FIRST_MS + i * TICK_STEP_MS}ms` }}
              data-quest-tick=""
            >
              <svg viewBox="0 0 12 12" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M2.5 6.5l2.3 2.3L9.5 3.5" />
              </svg>
            </span>
          </li>
        ))}
      </ul>
      <div id="rewardQuestBonus" class="mt-1 flex w-[380px] items-center phone:w-full gap-3 rounded-md border-2 border-[#c99a3a] bg-[linear-gradient(180deg,#fff6dc,#f6e2ad)] px-3 py-2.5 text-left shadow-[0_0_16px_rgb(255_200_90/0.45)]">
        <img class="size-12 flex-none object-contain" src={spriteUrl(QUEST_ICON.all)} alt="" draggable={false} />
        <b class="min-w-0 flex-1 font-title text-[24px] leading-tight phone:text-[21px]">{t.reward.questsBonus}</b>
        <span class="text-[24px]">
          <Coins n={COIN_TAG_COINS.questAll} size={26} />
        </span>
      </div>
      <p id="rewardQuestTotal" class="m-0 mt-1 text-[15px] text-muted">
        {t.reward.questsTotal(QUEST_DAY_COINS)}
      </p>
    </>
  );
}

function viewOf(r: Reward, t: Dict, owned: readonly string[], figure: (set: string) => ComponentChildren): View {
  switch (r.theme) {
    case 'level':
      return {
        art: <span class="font-title text-[92px] leading-none font-bold text-[#9a6a00] text-shadow-[0_3px_0_#f6dc94]">{t.reward.level(r.to)}</span>,
        headline: null,
        body: (
          <>
            {statLines(t, r.from, r.to)}
            {r.weapon ? <NewWeapon t={t} weapon={r.weapon} /> : <Goal t={t} level={r.to} owned={owned} />}
          </>
        ),
        main: t.reward.continue,
        share: r.weapon
          ? { code: 'share-weapon', sentence: t.share.weapon, image: [t.share.image.weapon, t.share.image.weaponSub] }
          : { code: 'share-level', sentence: t.share.level(r.to), image: [t.share.image.level(r.to), t.share.image.levelSub] },
      };
    case 'set': {
      const name = Object.hasOwn(t.reward.setName, r.set) ? t.reward.setName[r.set]! : itemText(t, setPieces(r.set)?.body ?? r.set).name;
      // docs/SPEC-share-menu.md §1.2: the picture names the set in English (as the share sentence, whatever the interface's language)
      const en = dictOf('en').reward.setName;
      const enName = Object.hasOwn(en, r.set) ? en[r.set]! : null;
      return {
        art: figure(r.set),
        headline: t.reward.setDone(name),
        body: <p class={LINE}>{t.reward.setBody}</p>,
        main: t.reward.continue,
        share: { code: 'share-set', sentence: t.share.set, image: [enName ? t.share.image.set(enName) : t.share.image.setAny, t.share.image.setSub] },
      };
    }
    case 'quests':
      return { art: null, headline: t.reward.questsDone, body: <QuestList t={t} />, main: t.reward.continue, share: null };
    case 'frame': {
      // docs/SPEC-pve-flawless.md §4: my avatar in the new frame, its name, how it was earned, the way to /me to wear it
      const name = t.profile.frame.name[r.frame] ?? r.frame;
      const source = AVATAR_FRAMES.find((f) => f.id === r.frame)?.source;
      const how = t.profile.frame.how[r.frame];
      return {
        art: <PlayerAvatar size={170} frame={r.frame} fit />,
        headline: t.reward.frameGot(name),
        body: source ? <p id="rewardFrameHow" class={cn(LINE, 'text-muted')}>{how ? t.profile.frame.sourceHow(t.profile.frame.source[source], how) : t.profile.frame.source[source]}</p> : null,
        main: t.reward.frameWear,
        share: null,
        go: '/me',
      };
    }
  }
}

/**
 * docs/SPEC-newcomer-path.md §1.3: the reward page — the first reward in the queue (rewards.ts) over whatever page is showing,
 * on the interface's stage (app.tsx), above the results and the shop. Closing it (the main button, Enter, Space, Esc) shows
 * the next; the wand's main button then goes to its `next`. It waits while a match or the tutorial is on screen.
 */
export function RewardOverlay() {
  const queue = useStore(rewards);
  const [location, navigate] = useLocation();
  const runOver = useStore(runGate.view).status === 'ended';
  const r = HOLD_PATH.test(location) && !(runOver && location === '/run') ? undefined : queue[0];
  return r ? <RewardPage key={keyOf(r)} reward={r} navigate={navigate} /> : null;
}

/** A key per queued reward (a new one remounts the page: its sound and pop again; one pushed behind it does not). */
const KEYS = new WeakMap<Reward, number>();
let lastKey = 0;
function keyOf(r: Reward): number {
  let k = KEYS.get(r);
  if (k === undefined) KEYS.set(r, (k = ++lastKey));
  return k;
}

function RewardPage({ reward: r, navigate }: { reward: Reward; navigate: (to: string) => void }) {
  const { sfx, account } = useServices();
  const { me } = useStore(account?.state ?? NO_ACCOUNT);
  const l = useLoadout();
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLButtonElement>(null);
  const close = () => {
    if (open?.root !== root.current) return;
    open = null;
    shiftReward();
  };
  useEffect(() => {
    sfx.play('levelUp');
    main.current?.focus();
    open = { root: root.current!, close, wakeAt: performance.now() + KEY_DELAY_MS };
    return () => {
      if (open?.root === root.current) open = null;
    };
  }, [r]);
  const owned = me?.inventory?.owned ?? [];
  const figure = (set: string) => {
    const p = setPieces(set);
    const outfit = outfitOf(p ? { ...l.equipped, hat: p.hat, body: p.body } : l.equipped);
    return <WizardFigure weapon={l.weapon} outfit={outfit} scale={8} />;
  };
  const v = viewOf(r, t, owned, figure);
  return (
    <div
      ref={root}
      id="rewardOverlay"
      data-theme={r.theme}
      class="absolute inset-0 z-40 flex animate-[reward-fade_260ms_ease-out_both] items-center justify-center bg-[rgb(10_4_20/0.72)] p-4 phone:items-center-safe phone:overflow-x-hidden phone:overflow-y-auto phone:overscroll-contain phone:px-3 phone:pt-[max(16px,env(safe-area-inset-top))] phone:pb-[max(16px,env(safe-area-inset-bottom))]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="rewardKicker"
    >
      <div class="theme-paper panel flex w-[min(540px,100%)] flex-col items-center gap-2.5 overflow-visible font-game text-fg phone:max-h-none phone:flex-none phone:p-[26px_22px_26px]! phone:[border-image-width:34px_40px_38px_45px]">
        <p id="rewardKicker" class="m-0 text-[15px] font-bold tracking-[3px] text-[#9a6a00] uppercase">
          {t.reward.kicker[r.theme]}
        </p>
        {/* the picture: a glow behind, one pop (only fading in when motion is reduced, like the whole layer) */}
        {v.art !== null ? (
          <div class="relative flex h-[196px] w-full items-center justify-center" aria-hidden="true">
            <span class="absolute top-1/2 left-1/2 size-[230px] -translate-1/2 rounded-full bg-[radial-gradient(circle_closest-side,rgb(255_226_140/0.95),rgb(255_200_90/0.45)_45%,rgb(255_200_90/0)_100%)] motion-safe:animate-[reward-glow_900ms_ease-out_both]" />
            <span class="relative flex items-center justify-center motion-safe:animate-[reward-pop_650ms_cubic-bezier(0.2,0.9,0.3,1.2)_both]">{v.art}</span>
          </div>
        ) : null}
        {v.headline ? <h2 class="m-0 font-title text-[34px] leading-tight font-bold phone:text-[28px]">{v.headline}</h2> : null}
        <div id="rewardBody" class="flex flex-col items-center gap-1">
          {v.body}
        </div>
        <div class="mt-3 flex items-center justify-center gap-4 phone:w-full phone:gap-3">
          <button
            ref={main}
            id="rewardMain"
            data-reward-main="1"
            type="button"
            class="btn-gold2 min-w-[180px] phone:min-w-0 phone:flex-1"
            onClick={() => {
              close();
              if (v.go) navigate(v.go);
            }}
          >
            {v.main}
          </button>
          {v.share ? <ShareButton id="rewardShare" code={v.share.code} sentence={v.share.sentence} image={v.share.image} class="btn-paint btn-paint-room" /> : null}
        </div>
      </div>
    </div>
  );
}
