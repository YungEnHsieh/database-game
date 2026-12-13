/**
 * docs/SPEC-pve-m1-slice.md §4.5, docs/SPEC-pve-m2-stage1.md §2.2 / §3.4 / §4.3 / §4.5: the ground map's geometry — where
 * a monster enters (on the stage's spawn line, docs/SPEC-pve-vision.md §3), the places round a circle, where summoned
 * monsters come out, and the route a monster walks without its body ever entering a circle. docs/SPEC-pve-avoid.md: spawn points clear of the monsters out (§1.1), routes round
 * monsters standing in the open (§1.2). Pure functions (no clock, no randomness of their own).
 */
import { DUNGEON, moveAt, type MonsterMove } from '@typewizard/shared';

export interface Pt {
  x: number;
  y: number;
}

/** The stage's field (`StageDef.field`): world coordinates run 0..w × 0..h. */
export interface Field {
  w: number;
  h: number;
}

/** A circle as an obstacle for a body of some radius: its centre is kept at least `r` from (x, y). */
export interface Disc extends Pt {
  id: number;
  r: number;
}

/** A point this close to a disc's rim (or inside it, by rounding) counts as on the rim. */
const RIM_EPS = 1e-6;
const TAU = Math.PI * 2;
/** An arc is drawn as a polygon whose sides each turn at most this much (15°: the polygon sticks out ≤ 0.9 % of the radius). */
const ARC_STEP = Math.PI / 12;
/**
 * docs/SPEC-pve-avoid.md §1.2: how many times a route may be recomputed with more soft obstacles — each time only the
 * ones its path still crosses are added (most routes cross none and are computed once).
 */
const SOFT_ROUNDS = 4;
/** The farthest a route goes from a disc's centre, as a share of its radius: the arc's polygon corners (r ÷ cos(ARC_STEP ÷ 2)). */
const ARC_REACH = 1 / Math.cos(ARC_STEP / 2) + 1e-9;

/** The obstacles for a body of `radius`: every circle, grown by it. */
export function discsFor(circles: readonly Pt[], radius: number): Disc[] {
  return circles.map((c, id) => ({ id, x: c.x, y: c.y, r: DUNGEON.CIRCLE_R + radius }));
}

/** Distance from `d` to the segment a→b. */
export function segDist(a: Pt, b: Pt, d: Pt): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const l2 = vx * vx + vy * vy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((d.x - a.x) * vx + (d.y - a.y) * vy) / l2)) : 0;
  return Math.hypot(a.x + t * vx - d.x, a.y + t * vy - d.y);
}

/** The segment a→b keeps out of every disc (touching a rim is fine). */
function clear(a: Pt, b: Pt, discs: readonly Disc[]): boolean {
  return discs.every((d) => segDist(a, b, d) >= d.r - RIM_EPS);
}

/** Angle in [0, 2π). */
function norm(a: number): number {
  const r = a % TAU;
  return r < 0 ? r + TAU : r;
}

/** A node of the route graph: a point, and — when it lies on a disc's rim — that disc and its angle there. */
interface Node extends Pt {
  disc: number;
  ang: number;
}

/**
 * §3.4: the shortest way from `from` to `to` for a body whose obstacles are `discs` (the circles grown by its radius;
 * they must not overlap), as a polyline. The way is made of straight tangent segments and arcs round the discs' rims; an
 * arc is written as the points of a polygon drawn round it from outside, so that no segment cuts into a disc. Either end
 * may lie on a rim (a place at a circle's edge, or a monster leaving one). The first point is `from`, the last `to`.
 */
export function route(from: Pt, to: Pt, discs: readonly Disc[]): [number, number][] {
  return shortest(from, to, discs) ?? [
    [from.x, from.y],
    [to.x, to.y],
  ];
}

/** `route`, or null when the graph has no way through (then `route` falls back on the straight line). */
function shortest(from: Pt, to: Pt, discs: readonly Disc[]): [number, number][] | null {
  if (Math.hypot(to.x - from.x, to.y - from.y) < 1e-9) return [[from.x, from.y]];
  if (clear(from, to, discs)) return [
    [from.x, from.y],
    [to.x, to.y],
  ];
  const nodes: Node[] = [];
  /** Straight edges to test, between node indices. */
  const pairs: [number, number][] = [];
  const add = (p: Pt, disc = -1, ang = 0) => nodes.push({ x: p.x, y: p.y, disc, ang }) - 1;
  const onRim = (p: Pt, d: Disc) => Math.hypot(p.x - d.x, p.y - d.y) <= d.r + RIM_EPS;
  const rimPt = (d: Disc, a: number): Pt => ({ x: d.x + d.r * Math.cos(a), y: d.y + d.r * Math.sin(a) });
  const ends = [from, to].map((p) => {
    const rim = discs.find((d) => onRim(p, d));
    return rim ? add(p, rim.id, norm(Math.atan2(p.y - rim.y, p.x - rim.x))) : add(p);
  });
  const [S, G] = ends as [number, number];
  pairs.push([S, G]);
  // tangents from each end to every disc it is not on
  for (const e of ends) {
    const p = nodes[e]!;
    for (const d of discs) {
      if (p.disc === d.id) continue;
      const dist = Math.hypot(p.x - d.x, p.y - d.y);
      const base = Math.atan2(p.y - d.y, p.x - d.x);
      const off = Math.acos(Math.min(1, d.r / dist));
      for (const s of [1, -1]) {
        const a = norm(base + s * off);
        pairs.push([e, add(rimPt(d, a), d.id, a)]);
      }
    }
  }
  // the four common tangents of every two discs
  for (let i = 0; i < discs.length; i++) {
    for (let j = i + 1; j < discs.length; j++) {
      const a = discs[i]!;
      const b = discs[j]!;
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      const psi = Math.atan2(b.y - a.y, b.x - a.x);
      // outer: the same normal on both; inner (crossing): opposite normals
      const outer = Math.acos(Math.max(-1, Math.min(1, (a.r - b.r) / dist)));
      for (const s of [1, -1]) {
        const n = norm(psi + s * outer);
        pairs.push([add(rimPt(a, n), a.id, n), add(rimPt(b, n), b.id, n)]);
      }
      if (dist > a.r + b.r) {
        const inner = Math.acos((a.r + b.r) / dist);
        for (const s of [1, -1]) {
          const n = norm(psi + s * inner);
          const m = norm(n + Math.PI);
          pairs.push([add(rimPt(a, n), a.id, n), add(rimPt(b, m), b.id, m)]);
        }
      }
    }
  }
  // edges: straight ones that keep clear, and arcs between neighbouring nodes on each rim (either way round)
  type Edge = { to: number; len: number; arc: null | { disc: Disc; a0: number; delta: number } };
  const edges: Edge[][] = nodes.map(() => []);
  for (const [i, j] of pairs) {
    const a = nodes[i]!;
    const b = nodes[j]!;
    if (!clear(a, b, discs)) continue;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    edges[i]!.push({ to: j, len, arc: null });
    edges[j]!.push({ to: i, len, arc: null });
  }
  for (const d of discs) {
    const on = nodes.map((n, i) => ({ n, i })).filter(({ n }) => n.disc === d.id);
    on.sort((p, q) => p.n.ang - q.n.ang);
    if (on.length < 2) continue;
    for (let k = 0; k < on.length; k++) {
      const p = on[k]!;
      const q = on[(k + 1) % on.length]!;
      // counter-clockwise (increasing angle) from p to q; with two nodes the other way round is the second pair's edge
      const delta = norm(q.n.ang - p.n.ang);
      if (on.length === 2 && k === 1 && delta === 0) continue;
      const len = d.r * delta;
      edges[p.i]!.push({ to: q.i, len, arc: { disc: d, a0: p.n.ang, delta } });
      edges[q.i]!.push({ to: p.i, len, arc: { disc: d, a0: q.n.ang, delta: -delta } });
    }
  }
  // Dijkstra (a few dozen nodes)
  const dist = nodes.map(() => Infinity);
  const prev: { from: number; edge: Edge }[] = [];
  const done = nodes.map(() => false);
  dist[S] = 0;
  for (;;) {
    let u = -1;
    for (let i = 0; i < nodes.length; i++) if (!done[i] && dist[i]! < Infinity && (u < 0 || dist[i]! < dist[u]!)) u = i;
    if (u < 0 || u === G) break;
    done[u] = true;
    for (const e of edges[u]!) {
      const nd = dist[u]! + e.len;
      if (nd < dist[e.to]!) {
        dist[e.to] = nd;
        prev[e.to] = { from: u, edge: e };
      }
    }
  }
  if (dist[G] === Infinity) return null;
  const steps: Edge[] = [];
  for (let v = G; v !== S; v = prev[v]!.from) steps.push(prev[v]!.edge);
  steps.reverse();
  const out: [number, number][] = [[from.x, from.y]];
  for (const e of steps) {
    if (e.arc) out.push(...arcPoints(e.arc.disc, e.arc.a0, e.arc.delta));
    const n = nodes[e.to]!;
    out.push([n.x, n.y]);
  }
  return out;
}

/**
 * docs/SPEC-pve-avoid.md §1.2: `route` round the circles (`hard`, as for `route`) and, where it can, round the monsters
 * standing in the open (`soft`: each a disc of the two bodies' radii round one). A soft disc is left out — the route may
 * cross it — when either end lies inside it, when it touches a hard disc, when its arcs could leave the field, or when it
 * touches a soft disc already taken; and all that are still left out when no way is found. Only the soft discs the path
 * actually crosses are added, round by round (SOFT_ROUNDS), nearest `from` first, so a route with none in its way costs
 * one `route`. The result never cuts into a hard disc.
 */
export function routeAround(from: Pt, to: Pt, hard: readonly Disc[], soft: readonly Disc[], field: Field): [number, number][] {
  let path = route(from, to, hard);
  if (!soft.length) return path;
  const usable = soft.filter((s) => {
    const reach = s.r * ARC_REACH;
    return (
      Math.hypot(from.x - s.x, from.y - s.y) >= s.r &&
      Math.hypot(to.x - s.x, to.y - s.y) >= s.r &&
      hard.every((h) => Math.hypot(h.x - s.x, h.y - s.y) > h.r + s.r) &&
      s.x - reach >= 0 &&
      s.x + reach <= field.w &&
      s.y - reach >= 0 &&
      s.y + reach <= field.h
    );
  });
  const kept: Disc[] = [];
  for (let round = 0; round < SOFT_ROUNDS && usable.length; round++) {
    const crossed = usable.filter((s) => !kept.includes(s) && crosses(path, s));
    if (!crossed.length) break;
    crossed.sort((a, b) => Math.hypot(a.x - from.x, a.y - from.y) - Math.hypot(b.x - from.x, b.y - from.y) || a.id - b.id);
    const before = kept.length;
    for (const s of crossed) if (kept.every((k) => Math.hypot(k.x - s.x, k.y - s.y) > k.r + s.r)) kept.push(s);
    if (kept.length === before) break;
    const next = shortest(from, to, [...hard, ...kept]);
    // no way with them: the last route found (it keeps clear of the circles)
    if (!next) break;
    path = next;
  }
  return path;
}

/** Some segment of `path` cuts into disc `d` (touching its rim is fine); a box test first, since most are nowhere near. */
function crosses(path: readonly [number, number][], d: Disc): boolean {
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1]!;
    const [bx, by] = path[i]!;
    if (Math.min(ax, bx) - d.r > d.x || Math.max(ax, bx) + d.r < d.x || Math.min(ay, by) - d.r > d.y || Math.max(ay, by) + d.r < d.y) continue;
    if (segDist({ x: ax, y: ay }, { x: bx, y: by }, d) < d.r - RIM_EPS) return true;
  }
  return false;
}

/**
 * docs/SPEC-pve-staffs.md §1.3: the rest of route `move` from server time `at` — where it is then (`moveAt`), then every
 * point of the path still ahead. Past the end: that one point.
 */
export function restOf(move: MonsterMove, at: number): [number, number][] {
  const p = moveAt(move, at);
  const out: [number, number][] = [[p.x, p.y]];
  const { path } = move;
  // the segment moveAt stopped on (the same walk along the path)
  let left = at > move.at && move.speed > 0 ? (move.speed * (at - move.at)) / 1000 : 0;
  let i = 1;
  for (; i < path.length; i++) {
    const [ax, ay] = path[i - 1]!;
    const [bx, by] = path[i]!;
    const len = Math.hypot(bx - ax, by - ay);
    if (left < len) break;
    left -= len;
  }
  for (; i < path.length; i++) out.push([path[i]![0], path[i]![1]]);
  return out;
}

/**
 * The polygon round an arc of `d`'s rim from angle `a0`, turning `delta` (signed): the corners strictly between the two
 * ends. Every side lies on a tangent of the rim (corners at radius r ÷ cos(step ÷ 2), half a step apart from the ends),
 * so the polyline end → corners → end touches the rim but never cuts into it.
 */
function arcPoints(d: Disc, a0: number, delta: number): [number, number][] {
  const n = Math.ceil(Math.abs(delta) / ARC_STEP - 1e-9);
  if (n <= 0 || Math.abs(delta) < 1e-9) return [];
  const step = delta / n;
  const R = d.r / Math.cos(step / 2);
  const out: [number, number][] = [];
  for (let k = 0; k < n; k++) {
    const a = a0 + (k + 0.5) * step;
    out.push([d.x + R * Math.cos(a), d.y + R * Math.sin(a)]);
  }
  return out;
}

/** M2 §4.5: the distance of ring `ring` (1 = the circle's edge) from a circle's centre, for bodies of `radius`. */
export function ringRadius(ring: number, radius: number): number {
  return DUNGEON.CIRCLE_R + radius + (ring - 1) * (2 * radius + DUNGEON.MONSTER_SPACE);
}

/**
 * The places of ring `ring` round circle `c` for bodies of `radius`: as many as fit on ringRadius(ring, radius) with
 * neighbours 2 × radius + MONSTER_SPACE apart (rings of one size are that far apart too). Places off the field or nearer
 * another circle than its edge plus MONSTER_SPACE are left out. Places of other sizes, and of other monsters, are not
 * looked at here (the room checks every taken place against every other: `apart`).
 */
export function ringPlaces(c: Pt, ring: number, radius: number, circles: readonly Pt[], field: Field): Pt[] {
  const R = ringRadius(ring, radius);
  const gap = 2 * radius + DUNGEON.MONSTER_SPACE;
  const n = Math.max(1, Math.floor(Math.PI / Math.asin(Math.min(1, gap / (2 * R))) + 1e-9));
  // every other ring is turned half a step, so the rings interleave
  const offset = Math.PI / 2 + (ring % 2 === 0 ? Math.PI / n : 0);
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = offset + (i * TAU) / n;
    const p = { x: c.x + R * Math.cos(a), y: c.y + R * Math.sin(a) };
    if (p.x < 0 || p.x > field.w || p.y < 0 || p.y > field.h) continue;
    if (circles.some((o) => o !== c && Math.hypot(o.x - p.x, o.y - p.y) < DUNGEON.CIRCLE_R + radius + DUNGEON.MONSTER_SPACE)) continue;
    out.push(p);
  }
  return out;
}

/** M2 §4.5: two bodies standing at these places keep their centres at least rA + rB + MONSTER_SPACE apart. */
export function apart(a: Pt & { r: number }, b: Pt & { r: number }): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) >= a.r + b.r + DUNGEON.MONSTER_SPACE - 1e-9;
}

/** Parts of an edge, as [lo, hi] stretches along it. */
type Stretches = [number, number][];

/** `parts` without the open stretch (lo, hi). */
function cut(parts: Stretches, lo: number, hi: number): Stretches {
  const out: Stretches = [];
  for (const [a, b] of parts) {
    if (hi <= a || lo >= b) out.push([a, b]);
    else {
      if (lo > a) out.push([a, lo]);
      if (hi < b) out.push([hi, b]);
    }
  }
  return out;
}

/**
 * M2 §2.2, docs/SPEC-pve-vision.md §3: where a monster enters — a random point of the spawn line from `a` to `b` (the
 * stage's `spawnEdge` on that side), at least SPAWN_MIN_DIST from the wizard's circle and clear of every disc;
 * docs/SPEC-pve-avoid.md §1.1: and at least rA + rB + MONSTER_SPACE from every body out (`bodies`, where they are now,
 * each with its radius `r`; `radius` is the one entering). The draw is uniform over the part of the line that qualifies
 * (one rng call). None qualifies for the bodies: of the points meeting M2's conditions, the one whose nearest body is
 * farthest away (by the room left between the two: distance − rA − rB; never stuck, never late). None meets M2's either:
 * the end of the line farthest from the wizard (no rng call).
 */
export function spawnPoint(rng: () => number, [a, b]: readonly [Pt, Pt], wizard: Pt, discs: readonly Disc[], bodies: readonly (Pt & { r: number })[] = [], radius = 0): Pt {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const ux = (b.x - a.x) / len;
  const uy = (b.y - a.y) / len;
  const at = (s: number): Pt => ({ x: a.x + ux * s, y: a.y + uy * s });
  /** `parts` without the stretch nearer `q` than `dist`. */
  const away = (parts: Stretches, q: Pt, dist: number): Stretches => {
    const along = (q.x - a.x) * ux + (q.y - a.y) * uy;
    const off = Math.abs((q.x - a.x) * uy - (q.y - a.y) * ux);
    const reach = dist * dist - off * off;
    if (reach <= 0) return parts;
    const s = Math.sqrt(reach);
    return cut(parts, along - s, along + s);
  };
  let legal: Stretches = away([[0, len]], wizard, DUNGEON.SPAWN_MIN_DIST);
  for (const d of discs) legal = away(legal, d, d.r);
  let spaced = legal;
  for (const o of bodies) spaced = away(spaced, o, o.r + radius + DUNGEON.MONSTER_SPACE);
  const total = spaced.reduce((n, [lo, hi]) => n + hi - lo, 0);
  if (total > 0) {
    let s = rng() * total;
    for (const [lo, hi] of spaced) {
      if (s <= hi - lo) return at(Math.max(0, Math.min(len, lo + s)));
      s -= hi - lo;
    }
    return at(spaced[spaced.length - 1]![1]);
  }
  if (legal.length) {
    // every legal point is too near some body: the one with the most room to its nearest body (each stretch's ends,
    // and every unit in between)
    const room = (s: number) => {
      const p = at(s);
      let min = Infinity;
      for (const o of bodies) min = Math.min(min, Math.hypot(p.x - o.x, p.y - o.y) - o.r - radius);
      return min;
    };
    let best = legal[0]![0];
    let br = -Infinity;
    for (const [lo, hi] of legal) {
      for (let s = lo; ; s = Math.min(hi, s + 1)) {
        const r = room(s);
        if (r > br) {
          br = r;
          best = s;
        }
        if (s >= hi) break;
      }
    }
    return at(best);
  }
  return Math.hypot(a.x - wizard.x, a.y - wizard.y) >= Math.hypot(b.x - wizard.x, b.y - wizard.y) ? a : b;
}

/**
 * M2 §4.3: where `count` summoned bodies come out — evenly round `centre` at distance `R`, the first at angle `start`.
 * A point that is not `legal` (in a circle, off the field) slides along that circle to the nearest legal angle, keeping
 * clear of the summoned ones already placed (`spread` apart) when it can.
 */
export function summonPoints(centre: Pt, R: number, count: number, start: number, spread: number, legal: (p: Pt) => boolean): Pt[] {
  const out: Pt[] = [];
  const at = (a: number): Pt => ({ x: centre.x + R * Math.cos(a), y: centre.y + R * Math.sin(a) });
  const spaced = (p: Pt) => out.every((q) => Math.hypot(p.x - q.x, p.y - q.y) >= spread - 1e-9);
  // half a degree at a time, both ways
  const STEPS = 720;
  for (let k = 0; k < count; k++) {
    const a0 = start + (k * TAU) / count;
    let pick: Pt | null = null;
    let fallback: Pt | null = null;
    for (let s = 0; s <= STEPS / 2 && !pick; s++) {
      for (const sign of s === 0 ? [1] : [1, -1]) {
        const p = at(a0 + (sign * s * TAU) / STEPS);
        if (!legal(p)) continue;
        if (spaced(p)) {
          pick = p;
          break;
        }
        fallback ??= p;
      }
    }
    out.push(pick ?? fallback ?? centre);
  }
  return out;
}
