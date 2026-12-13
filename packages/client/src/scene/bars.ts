import type { Graphics } from 'pixi.js';
import { COLORS, mix } from '../theme.js';

/** The health just lost shows in this yellow and drains away (typing-game's bar). */
const TRAIL = 0xF5D477;
const EMPTY = 0x504A55;
const FRAME = 0x62534A;
/** The HP bar's empty track: darker than EMPTY so the HP colour (and its yellow trail) stands out. */
const HP_EMPTY = 0x231E29;
/** v2.22.6: the dark frame around each bar, and the clear gap between the HP and the rage bar. */
const PAD = 2;
const GAP = 2;

export interface BarsSpec {
  /** Width of the bars (the dark frame is `PAD` wider on each side). */
  w: number;
  hpH: number;
  rageH: number;
  hp: number;
  /** HP including the yellow trail (≥ hp). */
  trail: number;
  hpMax: number;
  rage: number;
  rageMax: number;
  /** The player's colour. */
  color: number;
  now: number;
  /** v2.30.3: ms since the rage bar filled (RageClock), or undefined while it is not full. */
  fullFor?: number;
}

/**
 * v2.30.3 the rage bar's look when full (an ultimate is ready): while filling it stays COLORS.rage; the moment it
 * fills it flares (READY_IN_MS: nearly white, easing down) with one bright sheen sweeping along it (SWEEP_MS) and a
 * light at each end; then it stays ready — orange-yellow (RAGE_READY), a thin light-yellow streak along its top
 * (RAGE_SHINE) and a small light at each end, all twinkling a little (TWINKLE_MS: a small, steady flicker, not a flash)
 * — until the rage is spent.
 */
const RAGE_READY = 0xffa82e;
const RAGE_SHINE = 0xffe39a;
const RAGE_HOT = 0xfff4d6;
export const READY_IN_MS = 600;
const SWEEP_MS = 450;
const TWINKLE_MS = 800;

/**
 * v2.30.3: when a rage bar filled. `update(full, now)` gives the ms since then (undefined while not full); a bar
 * already full the first time it is seen (a view made mid-match) skips the flare.
 */
export class RageClock {
  private at = -1;
  private seen = false;

  update(full: boolean, now: number): number | undefined {
    if (!full) this.at = -1;
    else if (this.at < 0) this.at = this.seen ? now : now - READY_IN_MS;
    this.seen = true;
    return full ? now - this.at : undefined;
  }

}

/** Total height of both bars with their frames and the gap (world units). */
/** v2.34.5: where the rage bar's top is under an HP bar `hpH` tall (drawBars' frame). */
export function rageBarY(hpH: number): number {
  return hpH + PAD * 2 + GAP;
}

export function barsHeight(hpH: number, rageH: number): number {
  return hpH + rageH + PAD * 4 + GAP;
}

/**
 * typing-game's bars, v2.22.6 style: two separate rounded bars, each in its own dark frame — HP in the
 * player's colour with the lost HP trailing in yellow, and a thinner rage bar (COLORS.rage) under it that looks ready
 * when it is full (v2.30.3: a flare, then steady and brighter — see RAGE_READY). No cell dividers. Drawn with the HP bar's top-left at (-w/2, 0).
 */
export function drawBars(g: Graphics, s: BarsSpec): void {
  const { w, hpH, rageH } = s;
  const x0 = -w / 2;
  g.clear();
  const tk = Math.max(0, Math.min(1, s.trail / s.hpMax));
  const hk = Math.max(0, Math.min(1, s.hp / s.hpMax));
  bar(g, x0, 0, w, hpH, hk, s.color, tk, true);
  const rk = Math.max(0, Math.min(1, s.rage / s.rageMax));
  const ry = rageBarY(hpH);
  if (s.rage < s.rageMax || s.fullFor === undefined) {
    bar(g, x0, ry, w, rageH, rk, COLORS.rage, 0);
    return;
  }
  // Full: the flare eases into the ready look, which then only breathes a little.
  const t = s.fullFor;
  const flare = 1 - Math.min(1, t / READY_IN_MS);
  const breath = 0.5 + 0.5 * Math.sin((s.now / TWINKLE_MS) * Math.PI * 2);
  bar(g, x0, ry, w, rageH, 1, mix(RAGE_READY, RAGE_HOT, Math.max(0.85 * flare * flare, 0.22 * breath)), 0);
  // The streak along the top.
  const sh = Math.max(1, rageH * 0.32);
  const sw = w - rageH;
  if (sw > 0.5) g.roundRect(x0 + rageH / 2, ry + rageH * 0.14, sw, sh, Math.min(sh, sw) / 2).fill({ color: RAGE_SHINE, alpha: 0.4 + 0.35 * breath + 0.25 * flare });
  // The sheen sweeping once along the bar as it fills.
  if (t < SWEEP_MS) {
    const u = t / SWEEP_MS;
    const bw = w * 0.22;
    const cx = x0 - bw / 2 + (w + bw) * u;
    const a = Math.max(x0, cx - bw / 2);
    const b = Math.min(x0 + w, cx + bw / 2);
    if (b - a > 0.5) g.roundRect(a, ry, b - a, rageH, Math.min(rageH / 2, (b - a) / 2)).fill({ color: 0xffffff, alpha: 0.85 * Math.sin(u * Math.PI) });
  }
  // A small light at each end (larger in the flare).
  const r = rageH * (0.42 + 0.14 * breath + 0.7 * flare);
  for (const x of [x0 + rageH * 0.35, x0 + w - rageH * 0.35]) {
    g.circle(x, ry + rageH / 2, r * 1.9).fill({ color: RAGE_SHINE, alpha: 0.16 + 0.16 * breath + 0.3 * flare });
    g.circle(x, ry + rageH / 2, r).fill({ color: RAGE_HOT, alpha: 0.55 + 0.35 * breath + 0.1 * flare });
  }
}

/** One rounded bar in its frame, filled to `k` (0..1); `trail` (≥ k) shows the lost part in yellow. `hp`: on the darker HP track. */
function bar(g: Graphics, x0: number, y: number, w: number, h: number, k: number, color: number, trail: number, hp = false): void {
  g.roundRect(x0 - PAD, y - PAD, w + PAD * 2, h + PAD * 2, h / 2 + PAD).fill(FRAME);
  g.roundRect(x0, y, w, h, h / 2).fill(hp ? HP_EMPTY : EMPTY);
  // A fill shorter than the bar is tall keeps a smaller radius, so it never bulges past its own length.
  const fill = (fw: number, c: number) => {
    if (fw > 0.5) g.roundRect(x0, y, fw, h, Math.min(h / 2, fw / 2)).fill(c);
  };
  fill(w * Math.max(trail, k), TRAIL);
  fill(w * k, color);
}
