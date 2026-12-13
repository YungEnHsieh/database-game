import { CanvasTextMetrics, Container, Graphics, Rectangle, Sprite, Text, TextStyle, Texture } from 'pixi.js';
import { WORLD_H, WORLD_W } from '@typewizard/shared';
import { COLORS, FONT_GAME, SIZES } from '../../theme.js';
import { FLAWLESS_SCROLL, PURIFY, SCROLL_OPEN_MS, lineWidth, scrollRoll, span, stampAt, wrapWords } from '../../dungeon/purify.js';
import { inscriptionMarks } from '../../dungeon/typing.js';
import { NamePlate } from './NamePlate.js';

/** The sentence's letters (the current word's plate is the same size, NamePlate 'scroll'). */
const FONT = 40;
const LINE_H = 56;
/** Words to come: faded ink. Words typed: gold, outlined in dark ink, a soft light behind them. */
const INK = 0x6b5236;
const INK_ALPHA = 0.72;
const GOLD = 0xffd45a;
const GOLD_EDGE = 0x4a3010;
const WORD_GLOW = 0xfff3b0;
const HINT_FONT = 22;
const HINT_OUTLINE = 0x0b1410;
/** The field's dimming while the sentence is typed. */
const DIM = 0.32;
const DIM_FADE_MS = 900;
const UNDERLINE_H = 4;
/**
 * The scroll (sprites/dungeon_scroll.webp, 1086 × 362: a rolled rod at each end, blank parchment between): its middle in the
 * frame, how wide it is drawn, its rods' width in the picture, and the part of it the sentence may fill (the parchment
 * inside its ruled lines).
 */
const SCROLL = { x: WORLD_W / 2, y: 300, w: 940, srcW: 1086, srcH: 362, rod: 84, textW: 0.76, textH: 0.62 } as const;
const K = SCROLL.w / SCROLL.srcW;
const MID_W = SCROLL.srcW - 2 * SCROLL.rod;
const PAPER = 0xf0dfb4;
const PAPER_EDGE = 0xc9ad78;
const ROD = 0xdcc48e;
const ROD_CAP = 0x7a4a2a;
const sentence = (fill: number, stroke?: number) =>
  new TextStyle({ fontFamily: FONT_GAME, fontSize: FONT, fontWeight: '700', letterSpacing: SIZES.typingLetterSpacing, fill, ...(stroke === undefined ? {} : { stroke: { color: stroke, width: 5, join: 'round' as const } }) });
const MEASURE = new TextStyle({ fontFamily: FONT_GAME, fontSize: FONT, fontWeight: '700', letterSpacing: SIZES.typingLetterSpacing });
/** docs/SPEC-pve-flawless.md §4: the parchment's tint once it has turned gold, and the stamp's place on it (scroll units) and size. */
const GOLD_PAPER = 0xffd77a;
// (low on the right, over the parchment’s bottom edge: the sentence stays readable under it)
const STAMP = { x: 340, y: 100, size: 140, turn: -0.14 } as const;
const lerpTint = (a: number, b: number, k: number) => {
  const ch = (sh: number) => Math.round(((a >> sh) & 255) + (((b >> sh) & 255) - ((a >> sh) & 255)) * k) << sh;
  return ch(16) | ch(8) | ch(0);
};
const easeOut = (k: number) => 1 - (1 - k) ** 3;
const easeIn = (k: number) => k ** 3;

/**
 * docs/SPEC-pve-m2-stage1.md §4.6, §5, docs/SPEC-pve-run-polish.md §3: the long inscription — the field dims a little and a
 * scroll unrolls from its middle in the middle of the view, the sentence written on its parchment (on as many lines as it
 * needs): the words to come in faded ink, the typed ones gold with a soft light, the current word underlined and showing my
 * letters (the plates' feedback: right letters light up, wrong ones red; a word sent wrong flashes red); the hint under the
 * scroll. Typed to its end (`finish`), the whole sentence is gold, the scroll glows and rolls shut.
 *
 * Stage rule (CLAUDE.md): the scroll is one picture cut in three (its two rods and the parchment between them — the
 * parchment stretched from nothing, the rods riding its ends), every word is drawn once (an ink and a gold copy, one of them
 * shown); only the current word's letters are drawn again, when they change. The rest is places, scales and alphas.
 */
export class InscriptionView extends Container {
  private readonly dim = new Sprite(Texture.WHITE);
  private readonly scroll = new Container();
  private readonly roll = new Container();
  private readonly midC = new Container();
  private readonly rodL = new Container();
  private readonly rodR = new Container();
  private readonly page = new Container();
  private readonly glow: Sprite;
  private readonly hint: Text;
  private readonly lit: Text[] = [];
  private readonly halo: Sprite[] = [];
  private readonly pale: Text[] = [];
  private readonly at: { x: number; y: number; w: number }[] = [];
  private readonly plate = new NamePlate('', 'scroll');
  private readonly underline = new Sprite(Texture.WHITE);
  private cut: Texture[] = [];
  private readonly glowX: number;
  private done = -1;
  /** The time (the scene's clock) it came up (the scroll unrolls from then) and `finish` was called; -1: not yet. */
  private openAt = -1;
  private closeAt = -1;
  private closing = false;
  private opened = false;
  /** docs/SPEC-pve-flawless.md §4: the flawless seal stamped on the scroll (its picture once in); null: not yet. */
  private stamp: Sprite | null = null;
  private stampTex: Texture | null = null;

  /** `soft`: a soft white round light (the scene's, drawn once) — the typed words' light and the scroll's glow. */
  constructor(
    private readonly words: readonly string[],
    hint: string,
    soft: Texture,
  ) {
    super();
    this.dim.tint = 0x000000;
    this.dim.alpha = DIM;
    this.dim.position.set(-WORLD_W, -WORLD_H);
    this.dim.width = WORLD_W * 3;
    this.dim.height = WORLD_H * 3;

    // the scroll until its picture is in (and if it never comes): a cream sheet between two plain rods, drawn once
    const h = SCROLL.srcH;
    this.midC.addChild(new Graphics().roundRect(-MID_W / 2, -h * 0.4, MID_W, h * 0.8, 14).fill(PAPER).stroke({ width: 4, color: PAPER_EDGE }));
    for (const r of [this.rodL, this.rodR]) {
      const g = new Graphics();
      g.roundRect(-16, -h / 2, 32, h, 10).fill(ROD_CAP);
      g.roundRect(-SCROLL.rod / 2 + 6, -h * 0.43, SCROLL.rod - 12, h * 0.86, 22).fill(ROD).stroke({ width: 4, color: PAPER_EDGE });
      r.addChild(g);
    }
    this.roll.scale.set(K);
    this.roll.addChild(this.midC, this.rodL, this.rodR);

    this.glow = new Sprite(soft);
    this.glow.anchor.set(0.5);
    this.glow.width = SCROLL.w * 1.3;
    this.glow.height = SCROLL.srcH * K * 1.9;
    this.glow.tint = GOLD;
    this.glow.blendMode = 'add';
    this.glow.alpha = 0;
    this.glowX = this.glow.scale.x;

    // the sentence, in lines centred on the parchment (smaller if it would not fit its height)
    const space = CanvasTextMetrics.measureText(' ', MEASURE).width;
    const ws = words.map((w) => CanvasTextMetrics.measureText(w, MEASURE).width);
    const lines = wrapWords(ws, space, SCROLL.w * SCROLL.textW);
    const widest = Math.max(1, ...lines.map((l) => lineWidth(l, ws, space)));
    this.page.scale.set(Math.min(1, (SCROLL.w * SCROLL.textW) / widest, (SCROLL.srcH * K * SCROLL.textH) / (lines.length * LINE_H)));
    const halos = new Container();
    const texts = new Container();
    for (const [li, line] of lines.entries()) {
      let x = -lineWidth(line, ws, space) / 2;
      const y = (li - (lines.length - 1) / 2) * LINE_H;
      for (const i of line) {
        const w = ws[i]!;
        const halo = new Sprite(soft);
        halo.anchor.set(0.5);
        halo.position.set(x + w / 2, y);
        halo.width = w + 44;
        halo.height = LINE_H * 1.25;
        halo.tint = WORD_GLOW;
        halo.alpha = 0.7;
        halos.addChild(halo);
        const lit = new Text({ text: words[i]!, style: sentence(GOLD, GOLD_EDGE) });
        const pale = new Text({ text: words[i]!, style: sentence(INK) });
        for (const t of [lit, pale]) {
          t.anchor.set(0.5);
          t.position.set(x + w / 2, y);
          texts.addChild(t);
        }
        pale.alpha = INK_ALPHA;
        this.lit[i] = lit;
        this.pale[i] = pale;
        this.halo[i] = halo;
        this.at[i] = { x: x + w / 2, y, w };
        x += w + space;
      }
    }
    this.underline.tint = GOLD_EDGE;
    this.underline.height = UNDERLINE_H;
    this.page.addChild(halos, texts, this.underline, this.plate);

    this.scroll.position.set(SCROLL.x, SCROLL.y);
    this.scroll.addChild(this.roll, this.page, this.glow);
    this.hint = new Text({ text: hint, style: new TextStyle({ fontFamily: FONT_GAME, fontSize: HINT_FONT, fontWeight: '700', fill: COLORS.gold, stroke: { color: HINT_OUTLINE, width: 6, join: 'round' } }) });
    this.hint.anchor.set(0.5);
    this.hint.position.set(SCROLL.x, SCROLL.y + (SCROLL.srcH * K) / 2 + 22);
    this.addChild(this.dim, this.scroll, this.hint);
    this.unroll(0);
  }

  /** The scroll's picture is in: its two rods and the parchment between them, cut from it (no new picture). */
  setScroll(tex: Texture): void {
    if (this.cut.length || this.destroyed) return;
    const { rod, srcW, srcH } = SCROLL;
    const part = (x: number, w: number) => new Texture({ source: tex.source, frame: new Rectangle(x, 0, w, srcH) });
    this.cut = [part(rod, MID_W), part(0, rod), part(srcW - rod, rod)];
    for (const [i, c] of [this.midC, this.rodL, this.rodR].entries()) {
      for (const old of c.removeChildren()) old.destroy();
      const s = new Sprite(this.cut[i]!);
      s.anchor.set(0.5);
      c.addChild(s);
    }
  }

  /** docs/SPEC-pve-flawless.md §4: the flawless seal's picture (the loader's: never destroyed here). */
  setStamp(tex: Texture): void {
    this.stampTex = tex;
  }

  override destroy(options?: Parameters<Container['destroy']>[0]): void {
    super.destroy(options);
    for (const t of this.cut) t.destroy(false); // the frames only: the picture is the loader's
    this.cut = [];
  }

  /** The scroll open by `k` (0: rolled up, its rods together; 1: open). */
  private unroll(k: number): void {
    this.midC.scale.x = k;
    // the rods ride the parchment's ends (a pixel over it: no seam)
    const x = (k * MID_W) / 2 + SCROLL.rod / 2 - 1;
    this.rodL.x = -x;
    this.rodR.x = x;
  }

  /** The current word was sent wrong. */
  wrong(): void {
    this.plate.flashBad();
  }

  /** The last word is typed: the sentence all gold, the scroll glows and rolls shut, the dimming lifts. */
  finish(): void {
    if (this.closing) return;
    this.closing = true;
    for (let i = 0; i < this.words.length; i++) {
      this.lit[i]!.visible = this.halo[i]!.visible = true;
      this.pale[i]!.visible = false;
    }
    this.plate.visible = this.underline.visible = false;
  }

  /** The gold parchment and the stamp, `t` ms after the last word (tints, a place, a scale and an alpha: nothing redrawn). */
  private flawless(t: number): void {
    const tint = lerpTint(0xffffff, GOLD_PAPER, span(t, 0, FLAWLESS_SCROLL.goldMs));
    for (const c of [this.midC, this.rodL, this.rodR]) c.tint = tint;
    this.glow.tint = GOLD;
    const st = stampAt(t);
    if (!st || !this.stampTex) return;
    if (!this.stamp) {
      this.stamp = new Sprite(this.stampTex);
      this.stamp.anchor.set(0.5);
      this.stamp.position.set(STAMP.x, STAMP.y);
      this.stamp.rotation = STAMP.turn;
      this.scroll.addChild(this.stamp);
    }
    const k = STAMP.size / Math.max(this.stampTex.width, this.stampTex.height);
    this.stamp.scale.set(k * st.scale);
    this.stamp.alpha = st.alpha;
  }

  /**
   * `flawless` (docs/SPEC-pve-flawless.md §4): the run is a flawless clear — once the sentence is typed the parchment turns
   * gold and the seal stamps down on it, and the scroll holds a moment longer before it rolls shut (`scrollRoll`).
   */
  update(done: number, buffer: string, now: number, dt: number, flawless = false): void {
    if (this.openAt < 0) this.openAt = now;
    const age = now - this.openAt;
    if (this.closing) {
      if (this.closeAt < 0) this.closeAt = now;
      const t = now - this.closeAt;
      const lit = span(t, 0, PURIFY.glowMs);
      const [rollAt, rollEnd] = scrollRoll(flawless);
      const shut = easeIn(span(t, rollAt, rollEnd - rollAt));
      if (flawless) this.flawless(t);
      this.unroll(1 - shut);
      this.page.scale.x = this.page.scale.y * (1 - shut);
      this.page.alpha = 1 - span(t, rollAt, 300);
      // the stamp rides the parchment as it rolls shut
      if (this.stamp) {
        this.stamp.x = STAMP.x * (1 - shut);
        this.stamp.scale.x *= 1 - shut;
      }
      this.glow.alpha = 0.6 * lit * (1 - shut ** 2);
      this.glow.scale.x = this.glowX * (0.3 + 0.7 * (1 - shut));
      this.scroll.alpha = 1 - span(t, rollEnd - 80, 80);
      this.scroll.visible = t < rollEnd;
      this.hint.alpha = 1 - span(t, 0, PURIFY.glowMs);
      this.dim.alpha = DIM * (1 - span(t, 0, DIM_FADE_MS));
      return;
    }
    if (!this.opened) {
      this.unroll(easeOut(span(age, 0, SCROLL_OPEN_MS)));
      // the writing comes as the parchment is nearly out
      this.page.alpha = this.hint.alpha = span(age, SCROLL_OPEN_MS * 0.6, SCROLL_OPEN_MS * 0.4);
      this.dim.alpha = DIM * span(age, 0, SCROLL_OPEN_MS * 0.6);
      this.opened = age >= SCROLL_OPEN_MS;
    }
    if (done !== this.done) {
      this.done = done;
      for (let i = 0; i < this.words.length; i++) {
        this.lit[i]!.visible = this.halo[i]!.visible = i < done;
        this.pale[i]!.visible = i > done;
      }
      const cur = this.words[done];
      this.plate.visible = this.underline.visible = cur !== undefined;
      if (cur !== undefined) {
        const p = this.at[done]!;
        this.plate.setName(cur);
        this.plate.home.x = p.x;
        this.plate.home.y = p.y;
        this.underline.width = p.w;
        this.underline.position.set(p.x - p.w / 2, p.y + FONT / 2 + 2);
      }
    }
    const cur = this.words[done];
    if (cur !== undefined) {
      const m = inscriptionMarks(cur, buffer);
      this.plate.update({ marks: m?.marks ?? null, over: m?.over ?? '', caps: false, dim: false, old: 0, now, dt });
      this.underline.alpha = 0.6 + 0.4 * Math.abs(Math.sin(now / 300));
    }
  }
}
