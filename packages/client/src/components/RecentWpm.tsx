import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Profile } from '../auth.js';
import { useT } from '../i18n/index.js';

type Match = Profile['recent'][number];

/** §24: taller on the bigger panel (phone: the same) */
const H = 120;
const PAD_TOP = 22;
const PAD_BOTTOM = 8;
/** left gutter for the WPM labels, right margin for the last dot's label */
const X0 = 28;
const X_END = 14;
const DOT = { win: 'var(--self)', loss: 'var(--enemy)', draw: 'var(--muted)' } as const;
/** §25: the moving average is always over 3 duels (and the comparison looks back as many). Fewer than LINE_MIN duels: no line. */
const ROLL = 3;
const LINE_MIN = 6;

/**
 * docs/SPEC-results-secondary-actions.md §15/§21/§25: on the results, my WPM over my latest public duels (up to 15; oldest left,
 * this one last): one small faint dot per duel coloured by its result, a bold line through the average of the last 3 duels at each
 * duel (growth is that line rising), this duel's dot bigger and gold with its WPM over it.
 * `recent` is the profile's (newest first); `matchId` is this duel (if the profile does not have it yet, `wpm` stands in for it).
 * Fewer than two duels with a WPM: nothing. Fewer than 6: no average line, the dots joined by a thin line instead (§22: the window).
 */
export function RecentWpm({ recent, matchId, wpm, result, max = 15 }: { recent: readonly Match[]; matchId: string; wpm: number; result: Match['result']; max?: number }) {
  const t = useT();
  const svg = useRef<SVGSVGElement>(null);
  const [w, setW] = useState(0);
  const before = recent.filter((m) => m.matchId !== matchId && typeof m.wpm === 'number').slice(0, max - 1);
  const pts = [...before.reverse().map((m) => ({ wpm: m.wpm as number, result: m.result })), { wpm, result }];
  const n = pts.length;

  useLayoutEffect(() => {
    const el = svg.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setW(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [n >= 2]);

  if (n < 2) return null;
  const wpms = pts.map((p) => p.wpm);
  const lo = Math.max(0, Math.floor((Math.min(...wpms) - 5) / 10) * 10);
  const hi = Math.ceil((Math.max(...wpms) + 5) / 10) * 10;
  const y = (v: number) => PAD_TOP + ((hi - v) / (hi - lo)) * (H - PAD_TOP - PAD_BOTTOM);
  const step = Math.max(0, w - X0 - X_END) / (n - 1);
  const x = (i: number) => X0 + i * step;
  const grid: number[] = [];
  for (let v = lo; v <= hi; v += 10) grid.push(v);
  const k = Math.max(1, Math.ceil(13 / (y(lo) - y(lo + 10))));
  // the moving average: at each duel from the roll-th, the mean of it and the roll-1 before
  const roll = ROLL;
  const line: { i: number; v: number }[] = [];
  if (n >= LINE_MIN) for (let i = roll - 1; i < n; i++) line.push({ i, v: wpms.slice(i - roll + 1, i + 1).reduce((a, b) => a + b, 0) / roll });
  // the comparison: this duel against the average of the (up to) roll just before it
  const prior = wpms.slice(Math.max(0, n - 1 - roll), n - 1);
  const avg = prior.reduce((a, b) => a + b, 0) / prior.length;
  const faster = Math.round(wpm - avg);
  const last = n - 1;
  return (
    <div id="recentWpm" class="flex w-full flex-col gap-1">
      {/* §23: the title, and under it the bold line's meaning (a label on the line would cover the dots) and how much faster this
          one was than the duels just before it; no personal best */}
      <span class="flex flex-col items-start gap-0.5 text-xs text-muted">
        <b class="tracking-[1px]">{t.results.trendTitle(n)}</b>
        {line.length || faster >= 1 ? (
          <span class="flex flex-wrap items-center gap-x-2">
            {line.length ? (
              <span class="flex items-center gap-1">
                <i class="inline-block h-[3px] w-3.5 rounded-full bg-[#7a5520]" aria-hidden="true" />
                {t.results.trendAvg(roll)}
              </span>
            ) : null}
            {faster >= 1 ? (
              <span id="trendFaster" class="font-bold text-self">
                {line.length ? `· ${t.results.wpmFaster(prior.length, faster)}` : t.results.wpmFaster(prior.length, faster)}
              </span>
            ) : null}
          </span>
        ) : null}
      </span>
      <svg ref={svg} width="100%" height={H} role="img" aria-label={t.results.trendTitle(n)} class="block">
        {w > 0 ? (
          <>
            {grid.map((v, i) => (
              <g key={v} class="text-muted">
                <line x1={X0} x2={w - X_END} y1={y(v)} y2={y(v)} stroke="currentColor" stroke-opacity="0.2" />
                {i % k === 0 ? (
                  <text x={X0 - 6} y={y(v)} text-anchor="end" dominant-baseline="middle" font-size="11" fill="currentColor">
                    {v}
                  </text>
                ) : null}
              </g>
            ))}
            {line.length ? null : <polyline points={wpms.map((v, i) => `${x(i)},${y(v)}`).join(' ')} fill="none" stroke="var(--muted)" stroke-opacity="0.5" stroke-width="1.2" />}
            {pts.slice(0, -1).map((p, i) => (
              <circle key={i} cx={x(i)} cy={y(p.wpm)} r={3.5} fill={DOT[p.result] ?? DOT.draw} fill-opacity={line.length ? 0.55 : 1} />
            ))}
            {line.length > 1 ? (
              <polyline id="recentWpmRoll" points={line.map((p) => `${x(p.i)},${y(p.v)}`).join(' ')} fill="none" stroke="#7a5520" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />
            ) : null}
            <circle id="recentWpmNow" cx={x(last)} cy={y(wpms[last]!)} r={6} fill="#e9b949" stroke="#6b4410" stroke-width="2" />
            <text x={x(last)} y={y(wpms[last]!) - 11} text-anchor="end" font-size="12" font-weight="700" fill="#9a6a00">
              {t.results.trendNow(Math.round(wpms[last]!))}
            </text>
          </>
        ) : null}
      </svg>
    </div>
  );
}
