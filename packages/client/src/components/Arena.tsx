import { cn } from 'cn';
import { useEffect, useRef, useState } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { ARENA_DIVISIONS, ARENA_FLOORED, ARENA_GATES, ARENA_IDS, DIVISION_WIDTH, arenaOfTrophies, divisionOf, roman, type Division, type PlayerAward } from '@typewizard/shared';
import { spriteUrl } from '../assets/load.js';
import { useT } from '../i18n/index.js';

/**
 * docs/SPEC-trophies.md §4: the wizard ranks' look — a badge per rank (the owner's paintings, sprites/rank_<id>.webp;
 * scripts/build-rank-badges.py: one scale, so the higher ranks are larger; up to 48 px the 96 px copy `_s`),
 * the lobby's rank chip, the results' rank column (points counting, promotion, the shield), the profile's rank card and the ranks dialog.
 * docs/SPEC-rank-divisions.md §5: a rank is shown with its division (資深法師 II) and the 0–99 points inside the division.
 */

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const clampArena = (a: number) => Math.min(ARENA_GATES.length, Math.max(1, Math.floor(a || 1)));

export function ArenaBadge({ arena, size = 28, class: cls }: { arena: number; size?: number; class?: string }) {
  return (
    <img
      class={cn('inline-block flex-none object-contain drop-shadow-[0_2px_1px_rgb(0_0_0/0.35)]', cls)}
      style={{ width: `${size}px`, height: `${size}px` }}
      src={spriteUrl(`rank_${ARENA_IDS[clampArena(arena) - 1]!}${size <= 48 ? '_s' : ''}.webp`)}
      alt=""
      draggable={false}
      aria-hidden="true"
    />
  );
}

/** A rank's name (`t.arena.name`). */
export function useArenaName(): (arena: number) => string {
  const t = useT();
  return (arena) => t.arena.name[ARENA_IDS[clampArena(arena) - 1]!];
}

/** A rank and division's name from the trophies: 資深法師 II. */
export function useRankName(): (trophies: number) => string {
  const name = useArenaName();
  return (trophies) => {
    const d = divisionOf(trophies);
    return d.division === null ? name(d.arena) : `${name(d.arena)} ${roman(d.division)}`;
  };
}

/** "65 / 100": the points inside the division. */
const pointsText = (trophies: number) => {
  const d = divisionOf(trophies);
  return d.division === null ? `${d.points}` : `${d.points} / ${DIVISION_WIDTH}`;
};

/** How far into the division `d` the trophies are, 0–1 (under it 0, past it 1). */
const fracIn = (trophies: number, d: Division) => (d.division === null ? 1 : Math.min(1, Math.max(0, (trophies - d.gate) / DIVISION_WIDTH)));

/** The lobby card's line: badge and rank (the points only in the tooltip). */
export function TrophyChip({ trophies, arena }: { trophies: number; arena: number }) {
  const rankName = useRankName();
  const t = useT();
  return (
    <span
      id="playerTrophies"
      class="flex h-[22px] items-center gap-1 text-sm leading-none font-bold whitespace-nowrap text-[#4a2f00]"
      title={`${t.arena.points} ${pointsText(trophies)}`}
    >
      <ArenaBadge arena={arena} size={20} />
      <span>{rankName(trophies)}</span>
    </span>
  );
}

/** A division's progress: a bar 0–100. */
function PointsBar({ trophies }: { trophies: number }) {
  const k = fracIn(trophies, divisionOf(trophies));
  return (
    <span class="relative block h-2 min-w-16 flex-1 overflow-hidden rounded-full bg-[rgb(0_0_0/0.12)]">
      <span class="absolute inset-y-0 left-0 rounded-full bg-[#d4a017]" style={{ width: `${(k * 100).toFixed(1)}%` }} />
    </span>
  );
}

const COUNT_MS = 900;

/** docs/SPEC-ranked-arena.md §4: how long the rank card waits before it counts, and how long the count takes. */
const HERO_WAIT_MS = 500;
const HERO_COUNT_MS = 1300;

/**
 * docs/SPEC-ranked-arena.md §4: the ranked results' rank card, above the XP — a big badge, the rank, its points and a thick bar.
 * The gain pops first; then the points count from before to after while the bar fills (ease-out). A promotion swaps the badge
 * as the bar fills, pops it with a ring of light and says 升段！; a demotion shakes it greyed into the rank below; a shield used
 * flashes its line. Reduced motion: the end state at once. docs/SPEC-rank-divisions.md §5: the bar is the division's; it wraps into
 * the next division (or back into the one below) as the points count, and a new division pops its name (晉級！).
 */
export function RankHero({ award }: { award: PlayerAward }) {
  const tr = award.trophies!;
  const t = useT();
  const name = useArenaName();
  const [shown, setShown] = useState(tr.before);
  const [done, setDone] = useState(false);
  const rankName = useRankName();
  const up = tr.arenaAfter > tr.arenaBefore;
  const down = tr.arenaAfter < tr.arenaBefore;
  const shieldUsed = !up && !down && tr.shieldsAfter < tr.shieldsBefore;
  const divBefore = divisionOf(tr.before);
  const divAfter = divisionOf(tr.after);
  const divUp = !up && divAfter.gate > divBefore.gate;
  const divDown = !down && divAfter.gate < divBefore.gate;
  useEffect(() => {
    if (reducedMotion() || tr.gain === 0) {
      setShown(tr.after);
      setDone(true);
      return;
    }
    let raf = 0;
    let t0 = 0;
    const step = (now: number) => {
      if (!t0) t0 = now;
      const k = Math.min(1, Math.max(0, (now - t0 - HERO_WAIT_MS) / HERO_COUNT_MS));
      const e = 1 - (1 - k) ** 3;
      setShown(Math.round(tr.before + (tr.after - tr.before) * e));
      if (k < 1) raf = requestAnimationFrame(step);
      else setDone(true);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [tr.before, tr.after]);
  // the division the shown trophies are in (the demotion shield keeps you at the gate: the shown count never goes under after)
  const now = divisionOf(shown);
  const arenaNow = up || down ? now.arena : tr.arenaBefore;
  const changed = arenaNow !== tr.arenaBefore;
  const divChanged = now.gate !== divBefore.gate;
  // the bar as the XP's and the HP's: a gain fills a pale segment on from where you were; a loss drops the bar to where you end
  // at once and leaves a red trail that shrinks after it (in the division being drawn: one you leave or enter counts from its gate)
  const base = fracIn(tr.gain < 0 ? tr.after : tr.before, now);
  const seg = Math.max(0, fracIn(shown, now) - base);
  const gain = tr.gain > 0 ? `+${tr.gain}` : tr.gain < 0 ? `−${-tr.gain}` : '±0';
  return (
    <section
      id="rankHero"
      class={cn(
        'relative flex items-center gap-4 border-b border-[rgb(120_90_40/0.3)] pb-3 phone:gap-3',
        up && done && 'bg-[radial-gradient(ellipse_at_8%_50%,rgb(255_200_80/0.35),transparent_55%)]',
      )}
    >
      <span class="relative flex size-[60px] flex-none items-center justify-center phone:size-[48px]">
        {up && changed ? <i key={`ring${arenaNow}`} class="absolute inset-0 rounded-full border-4 border-gold-deep motion-safe:animate-[rank-ring_0.9s_ease-out_both]" aria-hidden="true" /> : null}
        <span
          key={`badge${arenaNow}`}
          class={cn(up && changed && 'motion-safe:animate-[rank-pop_0.6s_cubic-bezier(0.2,0.8,0.2,1)]', down && changed && 'grayscale-[0.4] motion-safe:animate-[rank-shake_0.5s_ease-in-out]')}
        >
          <ArenaBadge arena={arenaNow} size={52} />
        </span>
      </span>
      <div class="flex w-full min-w-0 flex-1 flex-col gap-1.5">
        <div class="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <b
            key={`name${now.gate}`}
            class={cn('font-title text-[22px] leading-none phone:text-[19px]', divChanged && tr.gain > 0 && 'motion-safe:animate-[rank-pop_0.5s_cubic-bezier(0.2,0.8,0.2,1)]')}
          >
            {rankName(shown)}
          </b>
          <span class="text-[17px] leading-none text-muted tabular-nums phone:text-[15px]">{pointsText(shown)}</span>
          <b
            class={cn(
              'ml-auto font-title text-[34px] leading-none tabular-nums motion-safe:animate-[reward-pop_0.5s_cubic-bezier(0.2,0.8,0.2,1)_both] phone:text-[28px]',
              tr.gain > 0 ? 'text-[#2b8a3e]' : tr.gain < 0 ? 'text-[#c92a2a]' : 'text-muted',
            )}
          >
            {gain}
          </b>
        </div>
        {/* the same bar as the XP's below it: gold where you were (or end, on a loss), the change pale (gain) or red (loss) */}
        <span class="flex h-3.5 overflow-hidden rounded-full border border-rim bg-arcane-deep shadow-[inset_0_1px_2px_rgb(0_0_0/0.5)]">
          <i class="block h-full bg-[linear-gradient(90deg,#c98a1e,#f6b73c)]" style={{ width: `${(base * 100).toFixed(2)}%` }} />
          <i
            class={cn('block h-full', tr.gain < 0 ? 'bg-[linear-gradient(90deg,#d9483b,#ff9b8a)]' : 'bg-[linear-gradient(90deg,#ffe9a6,#fff8dc)] shadow-[0_0_8px_rgb(255_233_166/0.8)]')}
            style={{ width: `${(seg * 100).toFixed(2)}%` }}
          />
        </span>
        {up && done ? (
          <b id="arenaUp" class="text-[15px] text-amber motion-safe:animate-[arena-up_0.5s_ease-out]">{t.arena.promoted(rankName(tr.after))}</b>
        ) : divUp && done ? (
          <b id="divisionUp" class="text-[15px] text-amber motion-safe:animate-[arena-up_0.5s_ease-out]">{t.arena.divisionUp(rankName(tr.after))}</b>
        ) : (down || divDown) && done ? (
          <span id="arenaDown" class="text-[14px] font-bold text-[#c92a2a]">{t.arena.demoted(rankName(tr.after))}</span>
        ) : shieldUsed && done ? (
          <span id="shieldUsed" class="text-[13px] text-muted motion-safe:animate-[arena-up_0.5s_ease-out]">{t.arena.guarded}</span>
        ) : (
          <span class="text-[12px] text-muted">{t.arena.points}</span>
        )}
      </div>
    </section>
  );
}

/** The results' rank column (beside the coins in the reward box): badge and gain, the points counting before → after, the bar; a promotion, a demotion, the shield used. */
export function TrophyResult({ award }: { award: PlayerAward }) {
  const tr = award.trophies!;
  const [shown, setShown] = useState(tr.before);
  const name = useRankName();
  const t = useT();
  const up = tr.arenaAfter > tr.arenaBefore;
  const down = tr.arenaAfter < tr.arenaBefore;
  const shieldUsed = !up && !down && tr.shieldsAfter < tr.shieldsBefore;
  useEffect(() => {
    if (reducedMotion() || tr.gain === 0) return setShown(tr.after);
    let raf = 0;
    let t0 = 0;
    const step = (now: number) => {
      if (!t0) t0 = now;
      const k = Math.min(1, (now - t0) / COUNT_MS);
      setShown(Math.round(tr.before + (tr.after - tr.before) * k));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [tr.before, tr.after]);
  // while counting, the rank the shown trophies are in (a promotion moves on to the new rank at its gate)
  const arenaNow = up || down ? arenaOfTrophies(shown) : tr.arenaBefore;
  return (
    <div id="trophyResult" class="flex flex-col items-center">
      <span class="flex items-center gap-1.5" title={t.arena.points}>
        <ArenaBadge arena={arenaNow} size={30} />
        <b class={cn('font-title text-[40px] leading-none tabular-nums', tr.gain > 0 ? 'text-[#2b8a3e]' : tr.gain < 0 ? 'text-[#c92a2a]' : 'text-muted')}>
          {tr.gain > 0 ? `+${tr.gain}` : tr.gain < 0 ? `−${-tr.gain}` : '±0'}
        </b>
      </span>
      <span class="text-xs whitespace-nowrap text-muted tabular-nums">
        {name(shown)} · {pointsText(shown)}
      </span>
      <span class="mt-1 flex w-[150px]">
        <PointsBar trophies={shown} />
      </span>
      {up ? (
        <span
          id="arenaUp"
          class="mt-1.5 rounded-full border border-gold-deep bg-[rgb(233_185_73/0.25)] px-2.5 py-px text-xs font-bold motion-safe:animate-[arena-up_0.6s_ease-out]"
        >
          {t.arena.promoted(name(tr.after))}
        </span>
      ) : down ? (
        <span id="arenaDown" class="mt-1.5 text-xs font-bold text-[#c92a2a]">
          {t.arena.demoted(name(tr.after))}
        </span>
      ) : shieldUsed ? (
        <span id="shieldUsed" class="mt-1.5 text-center text-xs text-muted">
          {t.arena.guarded}
        </span>
      ) : null}
    </div>
  );
}

/** The profile's rank card: the current rank (badge, name, points and bar) and what the next one needs; the badge opens the ranks dialog. */
export function ArenaLadder({ trophies, arena, season }: { trophies: number; arena: number; /** docs/SPEC-ranked-season.md §5 */ season?: number | null }) {
  const rankName = useRankName();
  const t = useT();
  const a = clampArena(arena);
  const d = divisionOf(trophies);
  const left = DIVISION_WIDTH - d.points;
  const [open, setOpen] = useState(false);
  const badge = useRef<HTMLButtonElement>(null);
  return (
    <section id="arenaLadder" class="flex flex-col gap-2">
      <h3 class="m-0 text-[15px] font-bold">
        {t.arena.ladder}
        {season ? <span class="ml-2 font-normal text-muted">{t.arena.season.label(season)}</span> : null}
      </h3>
      <div class="flex items-center gap-3">
        <button
          ref={badge}
          id="arenaBadgeBtn"
          type="button"
          title={t.arena.dialog.open}
          aria-label={t.arena.dialog.open}
          class="focus-ring cursor-pointer rounded-sm border-0 bg-transparent p-0 transition-transform hover:scale-110"
          onClick={() => setOpen(true)}
        >
          <ArenaBadge arena={a} size={44} />
        </button>
        <div class="flex min-w-0 flex-1 flex-col gap-1.5">
          {/* docs/SPEC-mobile-playable.md §1.7: on a phone the line wraps (what the next rank needs under the name and points) */}
          <div class="flex items-baseline gap-2 phone:flex-wrap phone:gap-y-0.5">
            <b class="text-lg">{rankName(trophies)}</b>
            <span class="tabular-nums text-muted phone:whitespace-nowrap">
              {t.arena.points} {pointsText(trophies)}
            </span>
            <small class="ml-auto text-[13px] text-muted phone:whitespace-nowrap">{d.division === null ? t.arena.top : t.arena.toNext(Math.max(0, left), rankName(d.gate + DIVISION_WIDTH))}</small>
          </div>
          <div class="flex">
            <PointsBar trophies={trophies} />
          </div>
        </div>
      </div>
      {open ? <RankDialog trophies={trophies} arena={a} returnTo={badge.current} onClose={() => setOpen(false)} /> : null}
    </section>
  );
}

/**
 * The ranks dialog (docs/SPEC-trophies.md §4): one rank at a time, opening on yours; ‹ › (or ← →) step through them. Each shows
 * its badge (dimmed above yours), name, its divisions and trophies (docs/SPEC-rank-divisions.md §5) and whether it keeps you or
 * has the demotion shield. Closes on ✕, a click outside, Esc.
 */
function RankDialog({ trophies, arena, returnTo, onClose }: { trophies: number; arena: number; returnTo: HTMLElement | null; onClose: () => void }) {
  const name = useArenaName();
  const t = useT();
  const [n, setN] = useState(arena);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const last = ARENA_GATES.length;
  const step = (d: number) => setN((v) => Math.min(last, Math.max(1, v + d)));
  useEffect(() => {
    closeBtn.current?.focus();
    // capture: before the page's own Esc (which leaves the profile)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft') step(-1);
      else if (e.key === 'ArrowRight') step(1);
      else return;
      e.stopPropagation();
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      returnTo?.focus();
    };
  }, []);
  const arrow =
    'tap-bare rounded-full border-0 bg-transparent px-2 text-[32px] leading-none font-bold text-fg phone:min-h-11 phone:min-w-11';
  return createPortal(
    <div
      id="rankDialog"
      data-rank={n}
      class="theme-paper fixed inset-0 z-50 flex items-center justify-center bg-[rgb(10_4_20/0.5)] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="rankDialogTitle"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div class="panel relative flex w-[min(420px,100%)] flex-col items-center gap-2 font-game text-fg">
        <button
          ref={closeBtn}
          type="button"
          title={t.arena.dialog.close}
          aria-label={t.arena.dialog.close}
          class="tap-bare absolute top-3 right-4 rounded-xs border-0 bg-transparent px-1.5 py-0.5 text-[24px] leading-none font-bold text-fg phone:top-1.5 phone:right-2.5 phone:min-h-11 phone:min-w-11"
          onClick={onClose}
        >
          ✕
        </button>
        <div class="mt-2 flex w-full items-center justify-between">
          <button type="button" class={arrow} aria-label={t.arena.dialog.prev} disabled={n === 1} onClick={() => step(-1)}>
            ‹
          </button>
          <span class={cn('my-2', n > arena && 'opacity-50 grayscale-[0.6]')}>
            <ArenaBadge arena={n} size={112} />
          </span>
          <button type="button" class={arrow} aria-label={t.arena.dialog.next} disabled={n === last} onClick={() => step(1)}>
            ›
          </button>
        </div>
        {/* docs/SPEC-rank-division-countdown.md: the rank and its divisions on one line, in the same type, counting down (見習法師 ( III / II / I )); the top rank: its name alone */}
        <h2 id="rankDialogTitle" class="m-0 text-[24px] leading-tight font-bold">
          {name(n)}
          {n < last ? ` ( ${Array.from({ length: ARENA_DIVISIONS[n - 1]! }, (_, i) => roman(ARENA_DIVISIONS[n - 1]! - i)).join(' / ')} )` : ''}
        </h2>
        <p class="m-0 text-center text-[13px] text-muted">{n <= ARENA_FLOORED ? t.arena.kept : t.arena.guard}</p>
        <div class="mt-1 flex gap-1.5" aria-hidden="true">
          {ARENA_GATES.map((_, i) => (
            <span key={i} class={cn('size-2 rounded-full', i + 1 === n ? 'bg-[#d4a017]' : i + 1 === arena ? 'bg-[#d4a017]/45' : 'bg-[rgb(0_0_0/0.15)]')} />
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * docs/SPEC-ranked-season.md §5: the season dialog, once per account and season in the lobby — what ranked is, and either the
 * rank the account would start at (its trophies are set by its first ranked match) with 去打排位, or how far it is from ranked.
 * Closes on 知道了, ✕, a click outside, Esc.
 */
export function SeasonDialog(o: { season: number; ready: boolean; seed: number; weapons: number; need: number; onRanked: () => void; onClose: () => void }) {
  const rankName = useRankName();
  const t = useT();
  const okBtn = useRef<HTMLButtonElement>(null);
  const a = arenaOfTrophies(o.seed);
  useEffect(() => {
    okBtn.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      o.onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  return createPortal(
    <div
      id="seasonDialog"
      class="theme-paper fixed inset-0 z-50 flex items-center justify-center bg-[rgb(10_4_20/0.5)] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="seasonDialogTitle"
      onClick={(e) => e.target === e.currentTarget && o.onClose()}
    >
      <div class="panel relative flex w-[min(420px,100%)] flex-col items-center gap-2 text-center font-game text-fg">
        <button
          type="button"
          title={t.arena.dialog.close}
          aria-label={t.arena.dialog.close}
          class="tap-bare absolute top-3 right-4 rounded-xs border-0 bg-transparent px-1.5 py-0.5 text-[24px] leading-none font-bold text-fg phone:min-h-11 phone:min-w-11"
          onClick={o.onClose}
        >
          ✕
        </button>
        <h2 id="seasonDialogTitle" class="m-0 mt-2 text-[24px] leading-tight font-bold">
          {t.arena.season.title(o.season)}
        </h2>
        <p class="m-0 text-[14px] text-muted">{t.arena.season.body}</p>
        {o.ready ? (
          <>
            <span class="my-2">
              <ArenaBadge arena={a} size={96} />
            </span>
            <b class="text-[20px]">{rankName(o.seed)}</b>
            <span class="text-[14px] text-muted tabular-nums">{t.arena.season.start(pointsText(o.seed))}</span>
          </>
        ) : (
          <p class="m-0 my-3 text-[15px] font-bold text-[#7a5a26]">{t.lobby.rankedLocked(o.weapons, o.need)}</p>
        )}
        <div class="mt-2 flex gap-2">
          {o.ready ? (
            <button id="seasonRanked" type="button" class="btn-gold2 min-w-[140px]" onClick={o.onRanked}>
              {t.arena.season.goRanked}
            </button>
          ) : null}
          <button ref={okBtn} id="seasonOk" type="button" class="btn-paint btn-paint-room min-w-[120px]" onClick={o.onClose}>
            {t.arena.season.ok}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
