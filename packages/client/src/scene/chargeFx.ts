import { CanvasSource, Container, Graphics, Sprite, Texture } from 'pixi.js';
import type { WeaponId } from '@typewizard/shared';
import { art } from '../assets/load.js';
import { starTexture, type SkinFxStyle } from './staffSkinFx.js';

/**
 * v2.30.3 the spell's charge at the staff tip, for every staff: magic gathering in. A star sits on the tip (the
 * spell-cast sheet's four-point star, `cast.webp` frame 3), growing and brightening with the charge; thin streaks of
 * light keep flying in to it from all round (STREAK_FROM figure px out to the middle, faster as they near it, each
 * STREAK_MS), more of them the further the word is typed (up to MAX_PER_S). Both in the staff's colour (the orb glow's):
 * the star tinted part of the way (STAR_TINT) with an added copy for its light, the streaks added. On the release the
 * streaks stop and the star swells and fades (RELEASE_MS) — the wand's painted release star (castFx.ts) takes over.
 * PlayerView places it on the tip every frame. Sizes in figure px, turned into the parent's units by `k`.
 */
const COLOR: Record<WeaponId, number> = { wand: 0xb58ae9, fire: 0xf4a365, frost: 0x8dd8e8, thunder: 0xf2dc7a, vine: 0x9ad97a, star: 0xffd96a, wind: 0xd8f3ee };
const STAR_FRAME = 2;
/** Width of the star's canvas (figure px, its glow included) at full charge, and at the start of the charge. */
const STAR_W = 110;
const STAR_MIN = 0.35;
const STAR_TINT = 0.35;
const STAR_GLOW_A = 0.5;
const TURN_PER_S = 0.6;
const STREAKS = 18;
const MAX_PER_S = 34;
const STREAK_MS = 380;
const STREAK_FROM = 72;
const STREAK_LEN = 28;
const STREAK_W = 5;
const RELEASE_MS = 200;
const RELEASE_GROW = 0.6;
/**
 * docs/SPEC-starry-staff.md §3 the starry charge: little stars (STAR_BIT figure px, turning) fly in instead of the streaks, and a
 * constellation round the tip lights up point by point as the word is typed (CONSTELLATION: angle, radius in figure px), each
 * point joined to the one before by a thin line; the whole figure turns slowly with the star.
 */
const STAR_BIT = 18;
const CONSTELLATION: readonly [number, number][] = [[-2.5, 58], [-1.6, 70], [-0.6, 54], [0.5, 66], [1.5, 57]];
const CONST_DOT = 16;
const CONST_LINE_W = 3;
const CONST_LINE_A = 0.7;
/**
 * docs/SPEC-starry-staff.md §2 the starry staff's idle glow: while no spell is charging, the tip's star stays lit, small
 * (IDLE_SIZE of the full star) and breathing (IDLE_BREATH_MS, opacity IDLE_A0–IDLE_A1), and ORBIT_N little stars circle it
 * (ORBIT_R figure px, flattened by ORBIT_FLAT, one turn in ORBIT_MS).
 */
const IDLE_SIZE = 0.3;
const IDLE_BREATH_MS = 1800;
const IDLE_A0 = 0.35;
const IDLE_A1 = 0.75;
const ORBIT_N = 3;
const ORBIT_R = 26;
const ORBIT_FLAT = 0.55;
const ORBIT_MS = 3200;
const ORBIT_STAR = 10;

let streakTex: Texture | null = null;
/** A soft streak 64 × 8 px: bright at its head (left), fading out along its tail. */
function streakTexture(): Texture {
  if (streakTex) return streakTex;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 8;
  const g = c.getContext('2d')!;
  const along = g.createLinearGradient(0, 0, 64, 0);
  along.addColorStop(0, 'rgba(255,255,255,1)');
  along.addColorStop(0.25, 'rgba(255,255,255,0.75)');
  along.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = along;
  g.beginPath();
  g.ellipse(32, 4, 32, 3, 0, 0, Math.PI * 2);
  g.fill();
  streakTex = new Texture({ source: new CanvasSource({ resource: c, scaleMode: 'linear' }) });
  return streakTex;
}

function mixColor(a: number, b: number, t: number): number {
  const ch = (s: number) => Math.round(((a >> s) & 255) + (((b >> s) & 255) - ((a >> s) & 255)) * t) << s;
  return ch(16) | ch(8) | ch(0);
}

interface Streak {
  s: Sprite;
  age: number;
  angle: number;
}

export class ChargeFx extends Container {
  private readonly streaks: Streak[] = [];
  private readonly star: Sprite;
  private readonly starGlow: Sprite;
  private power = 0;
  private spin = 0;
  private due = 0;
  /** ms into the release (-1 = not releasing). */
  private releaseT = -1;
  /** docs/SPEC-starry-staff.md: the staff skin's charge style (null: the streaks). */
  private style: SkinFxStyle | null = null;
  private readonly lines = new Graphics();
  private readonly dots: Sprite[] = [];
  private readonly orbit: Sprite[] = [];
  /** ms since start, for the idle glow. */
  private clock = 0;

  constructor() {
    super();
    const tex = streakTexture();
    for (let i = 0; i < STREAKS; i++) {
      const s = new Sprite(tex);
      s.anchor.set(0, 0.5);
      s.blendMode = 'add';
      s.visible = false;
      this.addChild(s);
      this.streaks.push({ s, age: -1, angle: 0 });
    }
    const f = art().cast.star[STAR_FRAME]!;
    const a = f.defaultAnchor ?? { x: 0.5, y: 0.5 };
    this.star = new Sprite(f);
    this.star.anchor.copyFrom(a);
    this.starGlow = new Sprite(f);
    this.starGlow.anchor.copyFrom(a);
    this.starGlow.blendMode = 'add';
    this.addChild(this.star, this.starGlow);
    // docs/SPEC-starry-staff.md: the constellation (hidden unless the starry charge)
    this.lines.blendMode = 'add';
    this.addChildAt(this.lines, 0);
    for (let i = 0; i < ORBIT_N; i++) {
      const o = new Sprite(starTexture());
      o.anchor.set(0.5);
      o.blendMode = 'add';
      o.visible = false;
      this.addChild(o);
      this.orbit.push(o);
    }
    for (let i = 0; i < CONSTELLATION.length; i++) {
      const d = new Sprite(starTexture());
      d.anchor.set(0.5);
      d.blendMode = 'add';
      d.visible = false;
      this.addChild(d);
      this.dots.push(d);
    }
    this.visible = false;
  }

  /** docs/SPEC-starry-staff.md: the staff skin's charge style (null: the staff's own streaks). */
  setStyle(style: SkinFxStyle | null): void {
    if (style === this.style) return;
    this.style = style;
    const tex = style === 'stars' ? starTexture() : streakTexture();
    for (const st of this.streaks) {
      st.s.texture = tex;
      st.s.anchor.set(style === 'stars' ? 0.5 : 0, 0.5);
    }
    if (style !== 'stars') {
      this.lines.clear();
      for (const d of this.dots) d.visible = false;
      for (const o of this.orbit) o.visible = false;
    }
  }

  /** Gone at once (death, a new match). */
  clear(): void {
    this.power = 0;
    this.releaseT = -1;
    for (const st of this.streaks) st.age = -1;
    this.visible = false;
  }

  /**
   * One frame: `power` 0–1 (how far the spell is charged: the staff up and the word typed), `release` (the spell just
   * left), the staff, the tip (x, y) in the parent's units, `k` parent units per figure px, the wizard's opacity.
   */
  update(dt: number, power: number, release: boolean, weapon: WeaponId, x: number, y: number, k: number, alpha: number): void {
    if (release && this.releaseT < 0 && this.power > 0.05) this.releaseT = 0;
    if (this.releaseT >= 0) {
      this.releaseT += dt;
      if (this.releaseT >= RELEASE_MS) {
        this.releaseT = -1;
        this.power = 0;
      }
    } else this.power = power;
    const busy = this.power > 0.01 || this.releaseT >= 0 || this.streaks.some((st) => st.age >= 0);
    // docs/SPEC-starry-staff.md: the starry staff's tip glows even when idle
    const idle = this.style === 'stars';
    this.clock += dt;
    this.visible = (busy || idle) && alpha > 0.02;
    if (!this.visible) {
      this.due = 0;
      return;
    }
    this.position.set(x, y);
    const color = COLOR[weapon];
    // The star: grows and brightens with the charge, turns slowly; on the release it swells and fades.
    const rel = this.releaseT >= 0 ? this.releaseT / RELEASE_MS : 0;
    const p = this.power;
    this.spin += (dt / 1000) * TURN_PER_S;
    const tex = this.star.texture;
    let size = ((STAR_W * (STAR_MIN + (1 - STAR_MIN) * p) * (1 + RELEASE_GROW * rel)) / tex.width) * k;
    let sa = alpha * Math.min(1, p * 1.6) * (1 - rel);
    if (idle) {
      // the idle glow under the charge: a small breathing star the charge grows out of
      const breath = 0.5 + 0.5 * Math.sin((this.clock / IDLE_BREATH_MS) * Math.PI * 2);
      const idleA = alpha * (IDLE_A0 + (IDLE_A1 - IDLE_A0) * breath);
      const idleSize = ((STAR_W * IDLE_SIZE * (0.92 + 0.16 * breath)) / tex.width) * k;
      if (idleA > sa) sa = idleA;
      if (idleSize > size) size = idleSize;
      this.orbitStars(color, k, alpha * (1 - Math.min(1, p * 1.5)));
    }
    this.star.tint = mixColor(0xffffff, color, STAR_TINT);
    this.starGlow.tint = color;
    for (const s of [this.star, this.starGlow]) {
      s.rotation = this.spin;
      s.scale.set(size);
    }
    this.star.alpha = sa;
    this.starGlow.alpha = sa * STAR_GLOW_A;
    // New streaks, more the further the charge (none while releasing).
    if (this.releaseT < 0 && p > 0.02) {
      this.due += (dt / 1000) * MAX_PER_S * (0.25 + 0.75 * p);
      while (this.due >= 1) {
        this.due -= 1;
        const free = this.streaks.find((st) => st.age < 0);
        if (!free) break;
        free.age = 0;
        free.angle = Math.random() * Math.PI * 2;
      }
    }
    // Each streak flies in to the middle, faster as it nears it, its tail shortening so it never passes the middle.
    for (const st of this.streaks) {
      if (st.age < 0) {
        st.s.visible = false;
        continue;
      }
      st.age += dt;
      const u = st.age / STREAK_MS;
      if (u >= 1) {
        st.age = -1;
        st.s.visible = false;
        continue;
      }
      const r = STREAK_FROM * (1 - u * u);
      if (this.style === 'stars') {
        // a little star flying in, turning, shrinking a little as it arrives
        st.s.visible = r > 1;
        st.s.tint = mixColor(0xffffff, color, 0.45);
        st.s.position.set(Math.cos(st.angle) * r * k, Math.sin(st.angle) * r * k);
        st.s.rotation = st.angle + u * 3;
        st.s.scale.set(((STAR_BIT * (1 - 0.4 * u)) / 64) * k);
        st.s.alpha = alpha * Math.min(1, u * 5) * (this.releaseT >= 0 ? 1 - rel : 1);
        continue;
      }
      const len = Math.min(STREAK_LEN, r);
      st.s.visible = len > 0.5;
      st.s.tint = color;
      st.s.position.set(Math.cos(st.angle) * r * k, Math.sin(st.angle) * r * k);
      st.s.rotation = st.angle;
      st.s.scale.set((len / 64) * k, (STREAK_W / 8) * k * 2);
      st.s.alpha = alpha * Math.min(1, u * 5) * (this.releaseT >= 0 ? 1 - rel : 1);
    }
    if (this.style === 'stars') this.constellation(color, k, alpha * (this.releaseT >= 0 ? 1 - rel : 1));
  }

  /** docs/SPEC-starry-staff.md: the idle glow's little stars circling the tip (fading out as a spell charges). */
  private orbitStars(color: number, k: number, alpha: number): void {
    for (let i = 0; i < ORBIT_N; i++) {
      const o = this.orbit[i]!;
      o.visible = alpha > 0.02;
      if (!o.visible) continue;
      const a = (this.clock / ORBIT_MS) * Math.PI * 2 + (i / ORBIT_N) * Math.PI * 2;
      o.position.set(Math.cos(a) * ORBIT_R * k, Math.sin(a) * ORBIT_R * ORBIT_FLAT * k);
      o.tint = mixColor(0xffffff, color, 0.35);
      o.rotation = this.clock / 500 + i;
      const tw = 0.6 + 0.4 * Math.sin(this.clock / 260 + i * 2.1);
      o.scale.set(((ORBIT_STAR * (0.8 + 0.2 * tw)) / 64) * k);
      o.alpha = alpha * tw;
    }
  }

  /** docs/SPEC-starry-staff.md: the points lit so far (by the charge), joined in order, turning with the star. */
  private constellation(color: number, k: number, alpha: number): void {
    const n = CONSTELLATION.length;
    const lit = this.power * n;
    this.lines.clear();
    let prev: [number, number] | null = null;
    for (let i = 0; i < n; i++) {
      const d = this.dots[i]!;
      const on = Math.max(0, Math.min(1, lit - i));
      const [a0, r] = CONSTELLATION[i]!;
      const a = a0 + this.spin * 0.5;
      const x = Math.cos(a) * r * k;
      const y = Math.sin(a) * r * k;
      d.visible = on > 0.01 && alpha > 0.02;
      if (!d.visible) {
        prev = null;
        continue;
      }
      d.position.set(x, y);
      d.tint = mixColor(0xffffff, color, 0.3);
      d.rotation = this.spin;
      d.scale.set(((CONST_DOT * (0.6 + 0.4 * on)) / 64) * k);
      d.alpha = alpha * on;
      if (prev) this.lines.moveTo(prev[0], prev[1]).lineTo(x, y).stroke({ width: CONST_LINE_W * k, color, alpha: CONST_LINE_A * alpha * on });
      prev = [x, y];
    }
  }
}
