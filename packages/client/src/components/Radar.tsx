import { NewRecord } from './XpBar.js';

/** One axis: both values already squeezed to 0..1 (a = me, b = the opponent) and the text shown beside the label. */
export interface RadarAxis {
  label: string;
  a: number;
  b: number;
  aText: string;
  bText: string;
  aRecord?: boolean;
}

const W = 340;
const H = 262;
const CX = W / 2;
const CY = 136;
const R = 88;
/** How far past the outer ring the labels sit. */
const LABEL_R = R + 30;

/** The point `r` px out on axis i of n, clockwise from straight up. */
function at(i: number, n: number, r: number): [number, number] {
  const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
  return [CX + r * Math.cos(a), CY + r * Math.sin(a)];
}

const poly = (n: number, r: (i: number) => number) =>
  Array.from({ length: n }, (_, i) => at(i, n, r(i)).map((v) => v.toFixed(1)).join(',')).join(' ');

/**
 * spec results-radar §2: a radar of any number of axes with two overlaid polygons (me `--self` on top, the opponent
 * `--enemy`), grid rings at 1/3, 2/3 and 1, and each axis's label with both values. Knows nothing of match records.
 */
export function Radar({ axes }: { axes: RadarAxis[] }) {
  const n = axes.length;
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  return (
    // docs/SPEC-mobile-playable.md §1.7: on a phone the chart shrinks to the column's width (the labels keep their size; they
    // sit at the same fractions of the box)
    <div id="radar" class="relative mx-auto phone:aspect-[340/262] phone:h-auto! phone:w-full! phone:max-w-[340px]" style={{ width: `${W}px`, height: `${H}px` }}>
      <svg class="absolute inset-0 phone:size-full" viewBox={`0 0 ${W} ${H}`} width={W} height={H} aria-hidden="true">
        <g fill="none" stroke="var(--rule)" stroke-width={1.5}>
          {[1 / 3, 2 / 3, 1].map((k) => (
            <polygon key={k} points={poly(n, () => k * R)} />
          ))}
          {axes.map((_, i) => {
            const [x, y] = at(i, n, R);
            return <line key={i} x1={CX} y1={CY} x2={x} y2={y} />;
          })}
        </g>
        <polygon points={poly(n, (i) => clamp(axes[i]!.b) * R)} fill="var(--enemy)" fill-opacity={0.25} stroke="var(--enemy)" stroke-width={2} stroke-linejoin="round" />
        <polygon points={poly(n, (i) => clamp(axes[i]!.a) * R)} fill="var(--self)" fill-opacity={0.25} stroke="var(--self)" stroke-width={2} stroke-linejoin="round" />
      </svg>
      {axes.map((ax, i) => {
        const [x, y] = at(i, n, LABEL_R);
        return (
          <div key={ax.label} class="absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center text-center whitespace-nowrap" style={{ left: `${(100 * x) / W}%`, top: `${(100 * y) / H}%` }}>
            <span class="text-[13px] font-bold text-muted">
              {ax.label}
              {ax.aRecord ? <NewRecord /> : null}
            </span>
            <span class="flex gap-2 text-sm font-bold tabular-nums">
              <span class="text-self">{ax.aText}</span>
              <span class="text-enemy">{ax.bText}</span>
            </span>
          </div>
        );
      })}
    </div>
  );
}
