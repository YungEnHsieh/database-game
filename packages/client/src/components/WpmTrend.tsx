import { cn } from 'cn';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { WEAPON_IDS, type WeaponId } from '@typewizard/shared';
import type { Profile } from '../auth.js';
import { fmtDay, mmss } from '../format.js';
import { useT } from '../i18n/index.js';
import { WeaponIcon } from './WeaponIcon.js';

type Match = Profile['recent'][number];

const H = 120;
const PAD_Y = 8;
/** left gutter for the WPM labels, right margin so the last dot's outline is not cut */
const X0 = 28;
const X_END = 8;
const RESULT_CLASS = { win: 'text-self', loss: 'text-enemy', draw: 'text-muted' } as const;

const Icon = ({ w }: { w: string }) => ((WEAPON_IDS as readonly string[]).includes(w) ? <WeaponIcon weapon={w as WeaponId} size={16} /> : null);

function Detail({ m }: { m: Match }) {
  const t = useT();
  return (
    <div id="trendDetail" class="mt-1 flex flex-wrap items-center gap-x-1.5 text-[13px]">
      <span>{fmtDay(m.at)}</span>·
      <Icon w={m.weapon} />→
      {m.opponents.length
        ? m.opponents.map((o, i) => (
            <span key={i} class="inline-flex items-center gap-1">
              {i > 0 ? t.common.listSep : null}
              <Icon w={o.weapon} />
              {o.nick}
              <small class="text-muted">{`Lv ${o.level}`}</small>
            </span>
          ))
        : '—'}
      ·<span class={RESULT_CLASS[m.result]}>{t.profile.result[m.result] ?? m.result}</span>·
      <span>{m.wpm === null ? '—' : `${Math.round(m.wpm)} WPM`}</span>·
      <span title={t.profile.accuracy}>{m.accuracy === null ? '—' : `${Math.round(m.accuracy * 100)}%`}</span>·
      <span>{mmss(m.durationMs)}</span>
    </div>
  );
}

/**
 * v2.39.3 §1.7: the WPM of the recent matches (those with a WPM), oldest left, one dot per match coloured by the
 * result, and under it the selected match's detail row. Hover previews a match, a click pins it (default: the
 * newest); with focus, ←/→ move one and Home/End jump to the ends. Fewer than two matches: the detail row only.
 */
export function WpmTrend({ recent }: { recent: Match[] }) {
  const t = useT();
  const pts = recent.filter((m) => m.wpm !== null).reverse();
  const n = pts.length;
  const svg = useRef<SVGSVGElement>(null);
  const [w, setW] = useState(0);
  /** pinned index, null = the newest */
  const [pinned, setPinned] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);

  // the x scale needs the drawn width (the y scale is fixed at H px); the layout width, not the screen one
  // (docs/SPEC-small-window-fit.md: on a scaled stage they differ)
  useLayoutEffect(() => {
    const el = svg.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setW(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [n >= 2]);

  if (n === 0) return null;
  const pin = Math.min(pinned ?? n - 1, n - 1);
  const sel = Math.min(hover ?? pin, n - 1);
  if (n < 2) return <Detail m={pts[0]!} />;

  const wpms = pts.map((m) => m.wpm!);
  // spec: [floor((min-5)/10)*10, ceil((max+5)/10)*10]; floored at 0 so a slow match never labels a negative WPM
  const lo = Math.max(0, Math.floor((Math.min(...wpms) - 5) / 10) * 10);
  const hi = Math.ceil((Math.max(...wpms) + 5) / 10) * 10;
  const y = (v: number) => PAD_Y + ((hi - v) / (hi - lo)) * (H - 2 * PAD_Y);
  const step = Math.max(0, w - X0 - X_END) / (n - 1);
  const x = (i: number) => X0 + i * step;
  const grid: number[] = [];
  for (let v = lo; v <= hi; v += 10) grid.push(v);
  /** label every k-th gridline so the 11 px labels never overlap on a wide range */
  const k = Math.max(1, Math.ceil(13 / (y(lo) - y(lo + 10))));
  /** a pointer's x (window px) → the nearest point; window px → the svg's own px by its drawn / laid-out width */
  const at = (clientX: number) => {
    const r = svg.current!.getBoundingClientRect();
    const sx = r.width > 0 && w > 0 ? w / r.width : 1;
    return Math.max(0, Math.min(n - 1, Math.round(((clientX - r.left) * sx - X0) / (step || 1))));
  };

  return (
    <>
      <svg
        ref={svg}
        width="100%"
        height={H}
        tabIndex={0}
        role="group"
        aria-label={t.profile.trend(n)}
        class="focus-ring block cursor-pointer rounded-xs"
        onMouseMove={(e) => setHover(at(e.clientX))}
        onMouseLeave={() => setHover(null)}
        onClick={(e) => setPinned(at(e.clientX))}
        onKeyDown={(e) => {
          const to = { ArrowLeft: pin - 1, ArrowRight: pin + 1, Home: 0, End: n - 1 }[e.key];
          if (to === undefined) return; // Esc and the rest pass through (Esc closes the page)
          e.preventDefault();
          e.stopPropagation();
          setHover(null);
          setPinned(Math.max(0, Math.min(n - 1, to)));
        }}
      >
        {w > 0 ? (
          <>
            {grid.map((v, i) => (
              <g key={v} class="text-muted">
                <line x1={X0} x2={w - X_END} y1={y(v)} y2={y(v)} stroke="currentColor" stroke-opacity="0.25" />
                {i % k === 0 ? (
                  <text x={X0 - 6} y={y(v)} text-anchor="end" dominant-baseline="middle" font-size="11" fill="currentColor">
                    {v}
                  </text>
                ) : null}
              </g>
            ))}
            <polyline points={wpms.map((v, i) => `${x(i)},${y(v)}`).join(' ')} fill="none" stroke="currentColor" stroke-opacity="0.55" stroke-width="1.5" />
            {pts.map((m, i) => (
              <circle
                key={m.matchId}
                class={cn(RESULT_CLASS[m.result], i === sel && 'stroke-fg')}
                cx={x(i)}
                cy={y(m.wpm!)}
                r={i === sel ? 5 : 3.5}
                fill="currentColor"
                stroke-width={i === sel ? 2 : 0}
              />
            ))}
          </>
        ) : null}
      </svg>
      <Detail m={pts[sel]!} />
    </>
  );
}
