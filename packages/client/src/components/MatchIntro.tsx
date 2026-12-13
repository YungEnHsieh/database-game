import { cn } from 'cn';
import { COUNTDOWN_GO_MS, arenaOfTrophies, guideWordList, parseWordListId, type Cosmetics, type GameMode, type SeriesView, type WeaponId } from '@typewizard/shared';
import { i18n, useT, wordListLabel, wordListLetters } from '../i18n/index.js';
import { useFrame, useServices } from '../services.js';
import type { ClientState } from '../state.js';
import { WEAPON_COLOR, hex } from '../theme.js';
import { WizardFigure, feetStyle } from './WizardFigure.js';
import { ArenaBadge, useRankName } from './Arena.js';
import { outfitOf } from '../scene/outfits/index.js';
import { useVeil } from '../ui/CloudVeil.js';
import { usePhone } from '../phone/mode.js';
import { useStore } from '../ui/store.js';

/** How long the intro fades out (spec v2.29 §1.2; v2.35.1: when the countdown shows its 1, no longer when it starts). */
export const INTRO_FADE_MS = 300;
/** v2.35.1 the intro fades when this much of the countdown's numbers is left (the 1 = its last second before GO) */
const INTRO_GONE_AT_MS = 1000;
/** v2.35.1 when the countdown starts the intro docks at the top of the screen over this long: moved up by INTRO_DOCK_VH
 *  and shrunk to INTRO_DOCK_SCALE, so the 3-2-1 shows under it. The move is a share of its own height (it fills the
 *  window, so % = vh; docs/SPEC-small-window-fit.md: on a scaled stage vh would be the window's, not the stage's) */
export const INTRO_DOCK_MS = 450;
const INTRO_DOCK_VH = 31;
const INTRO_DOCK_SCALE = 0.62;

interface IntroCard {
  id: string;
  me: boolean;
  nick: string;
  weapon: WeaponId;
  level: number | null;
  /** docs/SPEC-trophies.md §4 (a fill bot: near its player's). */
  trophies: number | null;
  cosmetics: Cosmetics | null;
}

interface IntroView {
  mode: GameMode;
  cards: IntroCard[];
  /** 'Tier 4 · 4–7 letters' / 'Custom word list' (current language); null = the server sent no wordList. */
  words: string | null;
  opacity: number;
  /** v2.35.1 0 = centred (before the countdown) … 1 = docked at the top (during it) */
  dock: number;
}

/** The match's word list for people (v2.29): label · letters, custom lists by name only. */
export function introWords(id: string | undefined): string | null {
  if (!id) return null;
  const t = i18n.t;
  // docs/SPEC-game-guide.md §1.6: the game guide's lists (no picks) — 1: Tier 0 + common two-letter words, 2: + three-letter
  // ones ("Starter"); 3: Tier 1, said as a room on Tier 1 says it
  if (id === guideWordList(1)) return t.words.labelLetters(t.words.guide, t.words.letters(1, 2));
  if (id === guideWordList(2)) return t.words.labelLetters(t.words.guide, t.words.letters(1, 3));
  const pick = id === guideWordList(3) ? ({ kind: 'tier', from: 1, to: 1 } as const) : parseWordListId(id);
  if (!pick) return null;
  if (pick.kind === 'custom') return t.words.customList;
  const letters = wordListLetters(t, pick);
  return letters ? t.words.labelLetters(wordListLabel(t, pick), letters) : wordListLabel(t, pick);
}

/**
 * Shown from `welcome`; v2.35.1: when the countdown starts it docks at the top (INTRO_DOCK_MS) and stays through the
 * 3 and 2, then fades out over INTRO_FADE_MS as the 1 shows. Null when there is nothing to show. Pure: room state in, plain
 * data out.
 */
export function introView(state: ClientState, now: number): IntroView | null {
  const room = state.room;
  if (!room || room.phase !== 'countdown') return null;
  const since = room.countdownStartedAt ? now - room.countdownStartedAt : -1;
  // the countdown's 1 starts INTRO_GONE_AT_MS before its GO, which starts COUNTDOWN_GO_MS before it ends (phaseEndsAt,
  // once the countdown has started)
  const intoGo = since >= 0 ? now - (room.phaseEndsAt - COUNTDOWN_GO_MS - INTRO_GONE_AT_MS) : -1;
  if (intoGo >= INTRO_FADE_MS) return null;
  const d = since < 0 ? 0 : Math.min(1, since / INTRO_DOCK_MS);
  return {
    mode: room.mode,
    cards: room.players.map((p) => ({
      id: p.id,
      me: p.id === state.selfId,
      nick: p.nick,
      weapon: p.weapon,
      level: typeof p.level === 'number' ? p.level : null,
      trophies: typeof p.trophies === 'number' ? p.trophies : null,
      cosmetics: p.cosmetics ?? null,
    })),
    words: introWords(room.wordList),
    opacity: intoGo < 0 ? 1 : Number(Math.max(0, 1 - intoGo / INTRO_FADE_MS).toFixed(2)),
    dock: Number((d * d * (3 - 2 * d)).toFixed(3)),
  };
}

/** docs/SPEC-mobile-playable.md §1.4: on a phone the two duel cards and VS fit 390 px across (smaller cards, the figure at 3×). */
function Card({ c, big }: { c: IntroCard; big: boolean }) {
  const t = useT();
  const phone = usePhone();
  const rankName = useRankName();
  return (
    <li
      class={cn(
        'flex min-w-0 flex-col items-center gap-1.5 border-2 bg-[rgb(5_13_26/0.82)] px-4 py-3 shadow-[4px_4px_0_rgb(2_7_15/0.7)]',
        big ? 'w-56 phone:w-[9.5rem]' : 'w-40 phone:w-[7.5rem]',
        'phone:px-2 phone:py-2.5',
        c.me ? 'border-[rgb(94_224_160/0.6)]' : 'border-edge',
      )}
      style={`--wc:${hex(WEAPON_COLOR[c.weapon])}`}
      data-intro-player={c.id}
    >
      <span class="flex flex-none justify-center">
        <WizardFigure weapon={c.weapon} outfit={outfitOf(c.cosmetics)} scale={big && !phone ? 4 : 3} />
      </span>
      <span class="flex min-w-0 max-w-full flex-col items-center gap-1">
        <span class="max-w-full overflow-hidden text-lg font-bold text-ellipsis whitespace-nowrap text-[#f2f5fb] text-shadow-[2px_2px_0_#02070f] phone:text-base">{c.nick}</span>
        <span class="flex items-center gap-2 text-sm whitespace-nowrap phone:flex-wrap phone:justify-center phone:gap-x-1.5 phone:gap-y-0 phone:text-[13px] phone:whitespace-normal">
          {c.level !== null ? <span class="font-bold text-amber">Lv {c.level}</span> : null}
          {c.trophies !== null ? (
            <span class="flex items-center gap-1 font-bold text-[#ffd76a]">
              <ArenaBadge arena={arenaOfTrophies(c.trophies)} size={16} />
              {rankName(c.trophies)}
            </span>
          ) : null}
          {/* phone: the weapon's square and name wrap as one (on the desktop this span has no box) */}
          <span class="contents phone:flex phone:items-center phone:gap-1.5 phone:whitespace-nowrap">
            <i class="inline-block size-2.5 flex-none bg-(--wc)" />
            <b class="text-(color:--wc)">{t.weapon[c.weapon].name}</b>
          </span>
        </span>
      </span>
    </li>
  );
}

/**
 * v2.29 §1.2 配對成功: every player's card (duel: two cards and VS; FFA: a grid), then the match's
 * word list. Over the scene, which keeps loading behind it; never blocks input or `ready`.
 * Shows no hidden skill number (spec v2.28 §1.5) and does not mark bots.
 */
export function MatchIntro() {
  const { client } = useServices();
  const t = useT();
  const v = useFrame(() => introView(client.state, client.net.serverNow()));
  // v2.32.10: drawn above the cloud veil (z-[110] > its z-[100]); over the clouds the dark backdrop is dropped; v2.35.1:
  // and once it docks (the countdown has started, the battlefield shows under it)
  const veiled = useVeil() !== 'off';
  const series = useStore(client.series)?.view ?? null;
  if (!v) return null;
  const duel = v.mode === 'duel' && v.cards.length === 2;
  const style = [
    v.opacity < 1 ? `opacity:${v.opacity}` : '',
    v.dock > 0 ? `translate:0 ${(-INTRO_DOCK_VH * v.dock).toFixed(2)}%;scale:${(1 - (1 - INTRO_DOCK_SCALE) * v.dock).toFixed(3)}` : '',
  ].join(';');
  // docs/SPEC-ranked-arena.md §3: a ranked series' game opens with the duel's VS screen instead of the two cards
  // docs/SPEC-ranked-arena-feet.md §2: it does not dock (its big wizards would stand over the two on the field): it fades
  // where it is as the countdown starts
  if (duel && series?.phase === 'game') {
    const fade = Math.min(v.opacity, 1 - v.dock);
    return fade <= 0 ? null : <RankedVs v={v} series={series} style={fade < 1 ? `opacity:${fade.toFixed(2)}` : ''} />;
  }
  return (
    <div
      id="matchIntro"
      class={cn('pointer-events-none fixed inset-0 z-[110] flex flex-col items-center justify-center gap-5 px-4 font-game text-fg', !veiled && v.dock === 0 && 'bg-[rgb(2_7_15/0.6)]')}
      style={style || undefined}
      aria-live="polite"
    >
      <h2 class="text-2xl font-bold tracking-wider text-gold text-shadow-[3px_3px_0_#02070f]">{t.match.introTitle}</h2>
      {duel ? (
        <ul class="m-0 flex list-none items-center gap-6 p-0 phone:gap-2">
          <Card c={v.cards[0]!} big />
          <li class="text-4xl font-bold text-enemy text-shadow-[4px_4px_0_#02070f] phone:text-3xl" aria-hidden="true">
            VS
          </li>
          <Card c={v.cards[1]!} big />
        </ul>
      ) : (
        <ul class="m-0 grid max-w-3xl list-none grid-cols-4 justify-items-center gap-3 p-0 phone:grid-cols-2 phone:gap-2">
          {v.cards.map((c) => (
            <Card key={c.id} c={c} big={false} />
          ))}
        </ul>
      )}
      {v.words ? (
        <p id="introWords" class="m-0 text-lg font-bold text-muted text-shadow-[2px_2px_0_#02070f] phone:text-center phone:text-base">
          {v.words}
        </p>
      ) : null}
    </div>
  );
}

/**
 * docs/SPEC-ranked-arena.md §3: the ranked VS — the screen cut in two along a slant, each half in its player's weapon colour; both
 * wizards large and facing each other, sliding in from their side; a big VS that lands with a shake; names, ranks and this
 * game's weapons below them; the series' game and score above. It fades out as the countdown starts (never docks).
 */
function RankedVs({ v, series, style }: { v: IntroView; series: SeriesView; style: string }) {
  const t = useT();
  const phone = usePhone();
  const rankName = useRankName();
  const me = v.cards.find((c) => c.me) ?? v.cards[0]!;
  const opp = v.cards.find((c) => c !== me) ?? v.cards[1]!;
  const side = (c: IntroCard, right: boolean) => (
    <div
      class={cn('flex min-w-0 flex-col items-center gap-2', right ? 'motion-safe:animate-[arena-vs-right_0.55s_cubic-bezier(0.2,0.8,0.2,1)_both]' : 'motion-safe:animate-[arena-vs-left_0.55s_cubic-bezier(0.2,0.8,0.2,1)_both]')}
      data-intro-player={c.id}
    >
      {/* the player's colour comes off the wizard: an aura behind it and a lit floor under its feet */}
      <span class="relative flex items-end justify-center" style={`--wc:${hex(WEAPON_COLOR[c.weapon])}`}>
        <i class="absolute top-1/2 left-1/2 size-[150%] -translate-1/2 rounded-full bg-[radial-gradient(circle,color-mix(in_srgb,var(--wc)_55%,transparent)_0%,color-mix(in_srgb,var(--wc)_18%,transparent)_45%,transparent_70%)]" aria-hidden="true" />
        <i class="absolute h-[10%] w-[100%] -translate-x-1/2 translate-y-1/2 rounded-[50%] bg-[radial-gradient(ellipse,color-mix(in_srgb,var(--wc)_75%,transparent)_0%,transparent_70%)]" style={feetStyle(phone ? 4 : 8, right)} aria-hidden="true" />
        <span class={cn('relative drop-shadow-[0_0_18px_var(--wc)]', right && '-scale-x-100')}>
          <WizardFigure weapon={c.weapon} outfit={outfitOf(c.cosmetics)} scale={phone ? 4 : 8} />
        </span>
      </span>
      <b class="max-w-full truncate text-[26px] text-[#fff8e8] text-shadow-[0_3px_0_#02070f] phone:text-[18px]">{c.nick}</b>
      <span class="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-[16px] font-bold phone:text-[13px]">
        {c.level !== null ? <span class="text-[#ffd76a]">Lv {c.level}</span> : null}
        {c.trophies !== null ? (
          <span class="flex items-center gap-1 text-[#f2ecff]">
            <ArenaBadge arena={arenaOfTrophies(c.trophies)} size={20} />
            {rankName(c.trophies)}
          </span>
        ) : null}
        <span style={`color:${hex(WEAPON_COLOR[c.weapon])}`}>{t.weapon[c.weapon].name}</span>
      </span>
    </div>
  );
  return (
    <div id="matchIntro" data-ranked="1" class="pointer-events-none fixed inset-0 z-[110] flex flex-col items-center justify-center gap-4 overflow-hidden px-4 font-game" style={style || undefined} aria-live="polite">
      {/* each side's weapon colour spreads from where its wizard stands, darkening toward the middle; a soft slanted band of
          light (no hard edge) where the two meet */}
      <div class="absolute inset-0" aria-hidden="true">
        <div class="absolute inset-0 bg-[#07040f]" />
        <div class="absolute inset-0" style={`background:radial-gradient(ellipse 55% 75% at 26% 58%, color-mix(in srgb, ${hex(WEAPON_COLOR[me.weapon])} 50%, transparent) 0%, transparent 70%)`} />
        <div class="absolute inset-0" style={`background:radial-gradient(ellipse 55% 75% at 74% 58%, color-mix(in srgb, ${hex(WEAPON_COLOR[opp.weapon])} 50%, transparent) 0%, transparent 70%)`} />
        <div class="absolute inset-0 bg-[linear-gradient(108deg,transparent_42%,rgb(255_236_190/0.07)_47%,rgb(255_236_190/0.22)_50%,rgb(255_236_190/0.07)_53%,transparent_58%)]" />
      </div>
      <div class="relative flex flex-col items-center gap-1">
        <h2 class="m-0 font-title text-[28px] tracking-[2px] text-[#ffd76a] text-shadow-[0_0_14px_rgb(255_200_80/0.6),0_3px_0_#3a2208] phone:text-[22px]">{t.series.title(series.game)}</h2>
        {series.players.length === 2 ? (
          <b class="font-title text-[34px] text-[#f2ecff] tabular-nums text-shadow-[0_3px_0_#02070f]">
            {series.players[0]!.wins} : {series.players[1]!.wins}
          </b>
        ) : null}
      </div>
      <div class="relative grid w-full max-w-[1100px] grid-cols-[1fr_auto_1fr] items-center gap-4 phone:gap-1">
        {side(me, false)}
        <b
          class="bg-gradient-to-b from-[#fff6c8] via-[#ffd76a] to-[#e07b1a] bg-clip-text font-title text-[128px] leading-none text-transparent drop-shadow-[0_6px_0_#3a1206] motion-safe:animate-[arena-vs-land_0.7s_0.3s_cubic-bezier(0.2,0.8,0.2,1)_both] phone:text-[64px]"
          aria-hidden="true"
        >
          VS
        </b>
        {side(opp, true)}
      </div>
      {v.words ? <p class="relative m-0 text-lg font-bold text-[#c8bfe0] text-shadow-[2px_2px_0_#02070f] phone:text-base">{v.words}</p> : null}
    </div>
  );
}

