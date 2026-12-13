import { Container, Graphics, Text } from 'pixi.js';
import type { FeedbackKind } from '@typewizard/shared';
import { i18n } from '../i18n/index.js';
import { COLORS, FONT_GAME, SIZES } from '../theme.js';

export const FEEDBACK_TEXT: Record<Exclude<FeedbackKind, 'tutorialTarget'>, string> = {
  shieldCd: 'Shield on cooldown',
  frozen: 'Frozen!',
  rageNotFull: 'RESONANCE NOT FULL',
  ultOwnIsland: "Ultimate can't hit your island",
  rooted: 'Already rooted',
  // docs/SPEC-wind-staff.md: a teleport typed while the wind staff's ultimate pins me
  pinned: 'Pinned: no teleport',
};

/** Feedback that comes with a miss (v2.8): red hint instead of the yellow one. */
const FEEDBACK_RED: ReadonlySet<FeedbackKind> = new Set(['rageNotFull']);

export interface SelfInputFrame {
  /**
   * World position of the anchor: just above my wizard's hat, or (flip) just
   * under my status bars below my island. The hints stack away from it.
   */
  x: number;
  y: number;
  /** v2.9 avoidance: hints drawn below the anchor. */
  flip: boolean;
  /** My local buffer: its letters break apart on a typo. */
  text: string;
  /** Frost stacks on me (v2.7): 2 = a "MOVE!" warning (the next frost hit freezes me). */
  frostLevel: number;
  /** SPEC-caps-lock-hud: CapsLock is on (last keydown) / my rage is full — the CAPS LOCK tag shows while on and not full. */
  capsLock: boolean;
  /** SPEC-stale-client-ime §1.2: my last key went to an input method — the same tag reads SWITCH TO ENGLISH INPUT (any rage). */
  ime: boolean;
  rageFull: boolean;
  now: number;
  dt: number;
}

/** The empty slot the hints hang over (the v2.9 capsule's size, label units; the avoidance still uses it). */
const W = 96;
const H = 48;
const POINTER = 7;
const FEEDBACK_MS = 1000;
const SHARD_MS = 520;

interface Shard {
  t: Text;
  vx: number;
  vy: number;
  vr: number;
  life: number;
}

/**
 * Hints for the local player, anchored over (or under) their own wizard: a
 * yellow floating hint on a refused submit, letter shards on a typo and the
 * "MOVE!" frost warning. The buffer itself is the bubble in PlayerView (v2.24).
 */
export class SelfInput extends Container {
  private readonly fb = new Text({
    text: '',
    style: { fontFamily: FONT_GAME, fontWeight: '600', fontSize: 18, fill: 0x2a1a00 },
  });
  private readonly fbBg = new Graphics();
  private readonly fbBox = new Container();
  /** Two frost stacks: persistent warning above the slot. */
  private readonly warn = new Text({
    text: 'MOVE! next hit freezes',
    style: { fontFamily: FONT_GAME, fontWeight: '600', fontSize: 16, fill: 0xff8a5c, stroke: { color: COLORS.textStroke, width: 4, join: 'round' } },
  });
  /** SPEC-caps-lock-hud: CapsLock on with rage not full — every word would be a refused ultimate. */
  private readonly caps = new Text({
    text: 'CAPS LOCK',
    style: { fontFamily: FONT_GAME, fontWeight: '600', fontSize: 14, fill: COLORS.feedback, stroke: { color: COLORS.textStroke, width: 4, join: 'round' } },
  });
  private capsLock = false;
  private readonly shards: Shard[] = [];
  private shardLayer = new Container();
  private fbT = 0;
  private lastWord = '';
  private lastWordAt = 0;
  private flipped = false;
  private charW = 0;

  constructor() {
    super();
    this.fb.anchor.set(0.5, 0.5);
    this.fbBox.addChild(this.fbBg, this.fb);
    this.fbBox.visible = false;
    this.warn.anchor.set(0.5, 1);
    this.warn.visible = false;
    this.caps.visible = false;
    this.addChild(this.shardLayer, this.caps, this.warn, this.fbBox);
    for (let i = 0; i < 12; i++) {
      const t = new Text({ text: '', style: { fontFamily: FONT_GAME, fontWeight: '400', letterSpacing: SIZES.typingLetterSpacing, fontSize: SIZES.selfInputFont, fill: COLORS.enemy } });
      t.anchor.set(0.5);
      t.visible = false;
      this.shardLayer.addChild(t);
      this.shards.push({ t, vx: 0, vy: 0, vr: 0, life: 0 });
    }
  }

  /** Typo: the last word's letters break apart. */
  miss(now: number): void {
    const word = now - this.lastWordAt < 1500 ? this.lastWord : '';
    if (!word) return;
    if (!this.charW) {
      // Average letter advance (proportional font) for spreading the shards.
      const t = this.shards[0]!.t;
      t.text = 'abcdefghijklmnopqrstuvwxyz';
      this.charW = t.width / 26;
    }
    const cw = this.charW;
    const x0 = -(word.length * cw) / 2;
    const y = this.flipped ? POINTER + H / 2 : -POINTER - H / 2;
    [...word].slice(0, this.shards.length).forEach((ch, i) => {
      const s = this.shards[i]!;
      s.t.text = ch;
      s.t.visible = true;
      s.t.alpha = 1;
      s.t.rotation = 0;
      s.t.position.set(x0 + (i + 0.5) * cw, y);
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.4;
      const v = 140 + Math.random() * 140;
      s.vx = Math.cos(a) * v + (i - word.length / 2) * 18;
      s.vy = Math.sin(a) * v;
      s.vr = (Math.random() - 0.5) * 12;
      s.life = SHARD_MS;
    });
  }

  /**
   * Submit refused: a floating hint above the slot for 1 s. `rageNotFull` (CAPS
   * without full rage, v2.8) arrives with a miss: the hint is red (CAPS LOCK ON when CapsLock is on). v2.34.5 `tutorialTarget`: the tutorial's
   * "type `target` as shown" (translated; the others stay English).
   */
  feedback(kind: FeedbackKind, target?: string): void {
    const red = FEEDBACK_RED.has(kind);
    this.fbT = FEEDBACK_MS;
    this.fb.text = kind === 'tutorialTarget' ? i18n.t.tutorial.followTarget(target) : kind === 'rageNotFull' && this.capsLock ? 'CAPS LOCK ON' : FEEDBACK_TEXT[kind];
    this.fb.style.fill = red ? 0xffffff : 0x2a1a00;
    const w = Math.ceil(this.fb.width) + 20;
    const h = 26;
    this.fbBg.clear().roundRect(-w / 2, -h / 2, w, h, 2).fill(red ? COLORS.enemy : COLORS.feedback);
  }

  /** World-space width of the slot (for particles). */
  get worldWidth(): number {
    return W * this.scale.x;
  }

  /**
   * The slot's rectangle relative to its anchor, in world units at the current
   * scale — above the anchor, or below it when `flip` (v2.9 avoidance).
   */
  rectAt(x: number, y: number, flip: boolean): { x0: number; y0: number; x1: number; y1: number } {
    const k = this.scale.x;
    const hw = (W / 2) * k;
    const h = (H + POINTER) * k;
    return flip ? { x0: x - hw, y0: y, x1: x + hw, y1: y + h } : { x0: x - hw, y0: y - h, x1: x + hw, y1: y };
  }

  update(f: SelfInputFrame): void {
    const { dt, now } = f;
    const frostWarn = f.frostLevel >= 2;
    this.position.set(f.x, f.y);
    this.flipped = f.flip;
    if (f.text) {
      this.lastWord = f.text;
      this.lastWordAt = now;
    }
    this.fbT = Math.max(0, this.fbT - dt);
    this.capsLock = f.capsLock;

    // Floating hints stacked away from the wizard: above the slot normally, below it
    // when the slot is flipped under the island (v2.9). Refused-submit text first,
    // then MOVE! (v2.11: the CAPS = ULT hint is gone; full rage shows as a screen border).
    const dir = f.flip ? 1 : -1;
    let edge = f.flip ? POINTER + H + 8 : -POINTER - H - 8;
    this.warn.anchor.set(0.5, f.flip ? 0 : 1);
    // SPEC-caps-lock-hud: the CAPS LOCK tag sits on the slot's far edge, inside it (my letters are in the bubble beside
    // my head; the slot is kept on screen, the hints beyond it may not be).
    // SPEC-stale-client-ime §1.2: one tag, two texts — an input method swallowing my keys outranks CapsLock.
    const capsTag = f.ime || (f.capsLock && !f.rageFull);
    if (this.caps.visible !== capsTag) this.caps.visible = capsTag;
    const tagText = f.ime ? 'SWITCH TO ENGLISH INPUT' : 'CAPS LOCK';
    if (capsTag && this.caps.text !== tagText) this.caps.text = tagText;
    if (capsTag) {
      this.caps.anchor.set(0.5, f.flip ? 1 : 0);
      this.caps.y = f.flip ? POINTER + H : -POINTER - H;
    }
    this.fbBox.visible = this.fbT > 0;
    if (this.fbT > 0) {
      // The hint drifts away from the slot as it fades.
      const k = Math.min(1, (FEEDBACK_MS - this.fbT) / FEEDBACK_MS);
      this.fbBox.y = edge + dir * (13 + k * 14);
      this.fbBox.alpha = Math.min(1, (this.fbT / FEEDBACK_MS) * 3);
      edge += dir * 32;
    }
    this.warn.visible = frostWarn;
    if (frostWarn) {
      this.warn.y = edge;
      this.warn.alpha = 0.75 + 0.25 * Math.sin((now / 1000) * Math.PI * 2);
    }

    for (const s of this.shards) {
      if (s.life <= 0) continue;
      s.life -= dt;
      if (s.life <= 0) {
        s.t.visible = false;
        continue;
      }
      const t = dt / 1000;
      s.vy += 700 * t;
      s.t.x += s.vx * t;
      s.t.y += s.vy * t;
      s.t.rotation += s.vr * t;
      s.t.alpha = Math.min(1, (s.life / SHARD_MS) * 1.6);
    }
  }
}
