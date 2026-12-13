import { cn } from 'cn';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { COIN_WIN, attackFor, hpMaxFor, xpIntoLevel, type PlayerAward } from '@typewizard/shared';
import { SoftCurrencyIcon } from '../currency.js';
import { mmss } from '../format.js';
import { useT } from '../i18n/index.js';

/** XP bar run time (spec v2.16 §5.4). */
const XP_ANIM_MS = 1200;
/** v2.33.3 the coin reward counts up from 0 in this long. */
const COUNT_MS = 900;

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** v2.33.3: `+n` in `ref` counts up from 0 in COUNT_MS (at once when motion is reduced). */
function useCountUp(ref: { current: HTMLElement | null }, total: number) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (reducedMotion()) {
      el.textContent = `+${total}`;
      return;
    }
    let t0 = 0;
    let raf = 0;
    const step = (now: number) => {
      if (!t0) t0 = now;
      const k = Math.min(1, (now - t0) / COUNT_MS);
      const e = 1 - (1 - k) ** 3;
      el.textContent = `+${Math.round(total * e)}`;
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [total]);
}

/** v2.33.3 the "new record!" tag beside a stat (and the fastest-win / streak lines). */
export function NewRecord() {
  const t = useT();
  return <span class="ml-1.5 inline-block rounded-sm bg-amber px-[5px] py-px align-middle text-[10px] font-bold tracking-[0.5px] whitespace-nowrap text-[#1b1300] phone:text-[11px]">{t.results.newRecord}</span>;
}

/** XP left to the next level (null at the cap). */
function xpToNext(xp: number): number | null {
  const p = xpIntoLevel(xp);
  return p.need === null ? null : p.need - p.into;
}

const frac = (xp: number): number => {
  const p = xpIntoLevel(xp);
  return p.need === null ? 1 : p.into / p.need;
};

/**
 * The results XP bar (v2.16; v2.33.3 two tones): the XP I had (gold) and this match's gain (pale gold) after it, filled
 * in 1.2 s. Crossing a level (at most one per match): the gain runs to the end, the bar clears, the rest runs on, and
 * 「升級！Lv a → b」 pops with the max-HP line (only while the HP cap still grows). (spec results-radar §6.1: the 本場 XP
 * tiles are gone.)
 */
/**
 * What the bar reads: XP and levels around a gain (a match's `PlayerAward`; docs/SPEC-pve-entrance.md §1.5: a dungeon run's
 * `DungeonAward`, which has no records).
 */
export type XpAward = Pick<PlayerAward, 'xpBefore' | 'xpGain' | 'xpAfter' | 'levelBefore' | 'levelAfter'> & { newRecords?: PlayerAward['newRecords'] };

export function XpBar({
  award: a,
  durationMs,
  onLevelUp,
  onDone,
  inHarvest,
}: {
  award: XpAward;
  durationMs: number;
  /** docs/SPEC-results-secondary-actions.md §6: inside the results' 本場收穫 box — the gain is shown big there, so the bar's end reads the XP to the next level instead */
  inHarvest?: boolean;
  onLevelUp: () => void;
  /** docs/SPEC-newcomer-path.md §1.3: the bar has finished its run (at once when motion is reduced). Not called if it is unmounted first. */
  onDone?: () => void;
}) {
  const baseRef = useRef<HTMLElement>(null);
  const gainRef = useRef<HTMLElement>(null);
  const [level, setLevel] = useState(a.levelBefore);
  const [leveled, setLeveled] = useState(false);
  const up = a.levelAfter > a.levelBefore;
  const t = useT();

  useEffect(() => {
    const base = baseRef.current;
    const gain = gainRef.current;
    if (!base || !gain) return;
    setLevel(a.levelBefore);
    setLeveled(false);
    const start = frac(a.xpBefore);
    const endK = frac(a.xpAfter);
    const total = Math.max(1, a.xpGain);
    // the 1.2 s split in proportion to the XP before / after the level
    const firstShare = up ? Math.min(1, (xpToNext(a.xpBefore) ?? total) / total) : 1;
    const set = (b: number, g: number) => {
      base.style.width = `${(b * 100).toFixed(2)}%`;
      gain.style.width = `${(Math.max(0, g) * 100).toFixed(2)}%`;
    };
    const levelUp = () => {
      setLevel(a.levelAfter);
      setLeveled(true);
      onLevelUp();
    };
    if (reducedMotion()) {
      if (up) {
        set(0, endK);
        levelUp();
      } else set(start, endK - start);
      onDone?.();
      return;
    }
    set(start, 0);
    let t0 = 0;
    let flashed = false;
    let raf = 0;
    const step = (now: number) => {
      if (!t0) t0 = now;
      const k = Math.min(1, (now - t0) / XP_ANIM_MS);
      if (!up || k < firstShare) {
        const kk = up ? k / firstShare : k;
        set(start, ((up ? 1 : endK) - start) * kk);
      } else {
        if (!flashed) {
          flashed = true;
          levelUp();
        }
        // the new level: everything on the bar was earned this match
        const kk = firstShare >= 1 ? 1 : (k - firstShare) / (1 - firstShare);
        set(0, endK * kk);
      }
      if (k < 1) raf = requestAnimationFrame(step);
      else onDone?.();
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [a]);

  const fastest = !!a.newRecords?.includes('fastestWin');
  const streak = !!a.newRecords?.includes('winStreak');
  return (
    <div id="xpBox" class="relative flex flex-col gap-2">
      <div class="flex items-center gap-2.5">
        <span id="xpLevel" class="font-bold whitespace-nowrap text-amber">{`Lv ${level}`}</span>
        <div class="flex h-3.5 flex-1 overflow-hidden rounded-full border border-rim bg-arcane-deep shadow-[inset_0_1px_2px_rgb(0_0_0/0.5)]">
          <i class="block h-full w-0 bg-[linear-gradient(90deg,#c98a1e,#f6b73c)]" ref={baseRef} />
          <i class="block h-full w-0 bg-[linear-gradient(90deg,#ffe9a6,#fff8dc)] shadow-[0_0_8px_rgb(255_233_166/0.8)]" ref={gainRef} />
        </div>
        {inHarvest ? null : <span class="font-bold whitespace-nowrap text-fg">{t.results.xpGain(a.xpGain)}</span>}
      </div>
      {inHarvest ? (
        <span id="xpToNext" class="-mt-1 text-right text-xs text-muted">
          {(() => {
            const n = xpToNext(a.xpAfter);
            return n === null ? t.results.maxLevel : t.results.toNext(n, a.levelAfter + 1);
          })()}
        </span>
      ) : null}
      {up ? (
        // Its room is kept from the start (invisible, not hidden): the line showing must not push the chart and the rewards down.
        <div id="levelUpLine" class={cn('text-center text-sm font-bold text-amber', !leveled && 'invisible')}>
          {[
            t.results.levelUp(a.levelBefore, a.levelAfter),
            hpMaxFor(a.levelBefore) !== hpMaxFor(a.levelAfter) ? t.match.hpMax(hpMaxFor(a.levelBefore), hpMaxFor(a.levelAfter)) : null,
            attackFor(a.levelBefore) !== attackFor(a.levelAfter) ? t.match.attack(attackFor(a.levelBefore), attackFor(a.levelAfter)) : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </div>
      ) : null}
      {/* docs/SPEC-results-secondary-actions.md §18: in the 本場收穫 box these move under the big WPM / ACC (with the honour titles) */}
      {!inHarvest && (fastest || streak) ? (
        <div class="flex justify-center gap-3 text-[13px]">
          {fastest ? (
            <span>
              <NewRecord /> {t.match.fastestWin(mmss(durationMs))}
            </span>
          ) : null}
          {streak ? (
            <span>
              <NewRecord /> {t.match.longestStreak}
            </span>
          ) : null}
        </div>
      ) : null}
      <div class="pointer-events-none absolute top-[-14px] left-1/2 -translate-x-1/2 animate-[levelUp_1s_ease-out_forwards] text-[34px] font-bold whitespace-nowrap text-amber text-shadow-[0_0_12px_rgb(255_209_102/0.8),3px_3px_0_#4a3400]" hidden={!leveled}>
        {t.results.levelUp(a.levelBefore, a.levelAfter)}
      </div>
    </div>
  );
}

/**
 * v2.33.3 this match's soft-currency reward (v2.18 §5.5 CoinLine): the total big, counting up from 0, with the
 * breakdown under it (docs/SPEC-shop-wizard-redo.md §5: no ad button). Older servers: no `coins` → no coin column.
 * docs/SPEC-results-secondary-actions.md §6: the 本場收穫 box — the XP gain big beside the coins, the level bar (`xp`) under
 * both, the match's highlight tags last.
 */
export function RewardBlock({
  award: a,
  side,
  games,
  xp,
}: {
  award: PlayerAward;
  side?: ComponentChildren;
  /** docs/SPEC-ranked-bo3.md: a whole series' award, over this many games */
  games?: number;
  /** the level bar (an `XpBar inHarvest`) */
  xp?: ComponentChildren;
}) {
  const c = a.coins as PlayerAward['coins'] | undefined;
  const t = useT();
  const numRef = useRef<HTMLElement>(null);
  const xpRef = useRef<HTMLElement>(null);
  const total = c?.total ?? 0;
  useCountUp(numRef, total);
  useCountUp(xpRef, a.xpGain);

  // docs/SPEC-results-secondary-actions.md §18: under the coins, chips — the outcome's share and this match's highlights ([勝利 +10] [神準 +4]);
  // the base for finishing has no chip. A series: its wins and sweep; left early: that alone.
  const chips: { key: string; text: string }[] = !c
    ? []
    : c.total === 0
      ? [{ key: 'left', text: t.match.coinsLeft }]
      : [
          ...(c.outcome ? [{ key: 'outcome', text: games ? t.match.coinsWins(c.outcome) : c.outcome === COIN_WIN ? t.match.coinsWin(c.outcome) : t.match.coinsDraw(c.outcome) }] : []),
          ...(games && c.sweep ? [{ key: 'sweep', text: t.match.coinsSweep(c.sweep) }] : []),
          ...c.tags.map((g) => ({ key: g.tag, text: t.match.coinTag[g.tag](g.coins) })),
        ];
  const rule = <span class="mx-4 w-px self-stretch bg-edge phone:mx-3" aria-hidden="true" />;
  return (
    <div id="reward" class="flex flex-col gap-2.5 rounded-xl border border-edge bg-sunk px-4 pt-2.5 pb-3">
      <span class="self-center text-xs font-bold tracking-[1px] text-muted">{t.results.harvest}</span>
      <div class="flex w-full items-stretch justify-center">
        <div id="harvestXp" class="flex flex-1 flex-col items-center justify-center">
          <b ref={xpRef} class="font-title text-[40px] leading-none text-amber tabular-nums">{`+${a.xpGain}`}</b>
          <span class="text-xs text-muted">{t.results.xpLabel}</span>
        </div>
        {c ? (
          <>
            {rule}
            <div class="flex flex-1 flex-col items-center justify-center">
              <span class="flex items-center gap-1.5" title={t.currency.soft}>
                <SoftCurrencyIcon size={30} />
                <b id="rewardTotal" ref={numRef} class="font-title text-[40px] leading-none text-amber tabular-nums">
                  {`+${total}`}
                </b>
              </span>
              {chips.length ? (
                <div id="coinTags" class="mt-1 flex flex-wrap justify-center gap-1">
                  {chips.map((g) => (
                    <span key={g.key} class="rounded-full border border-gold-deep bg-[rgb(233_185_73/0.18)] px-2 py-px text-xs font-bold whitespace-nowrap">
                      {g.text}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          </>
        ) : null}
        {/* docs/SPEC-trophies.md §4: the rank's gain in its own column (`side`) */}
        {side ? (
          <>
            {rule}
            <div class="flex flex-1 flex-col items-center">{side}</div>
          </>
        ) : null}
      </div>
      {xp ? <div class="border-t border-edge pt-2.5">{xp}</div> : null}
    </div>
  );
}
