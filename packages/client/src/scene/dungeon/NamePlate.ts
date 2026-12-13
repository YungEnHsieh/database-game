import { CanvasTextMetrics, Container, Sprite, Text, TextStyle, Texture } from 'pixi.js';
import { COLORS, FONT_GAME, SIZES } from '../../theme.js';
import type { Mark } from '../../dungeon/typing.js';

/**
 * docs/SPEC-pve-m1-slice.md §2.2: a circle's or a monster's name as bare text (no stone plate: with a crowd the plates were too
 * big) — the islands' font, bold, with a dark outline so it reads over the ground and the bodies. The typing feedback is the
 * island plate's: the letters typed light up in place (green, gold for an ultimate), a wrong one turns red and shakes the name,
 * one letter typed past the name hangs red after it, a renamed name flashes gold, and it fades back when my buffer names only
 * another target. docs/SPEC-pve-vision.md §5: a circle shows no next name; docs/SPEC-pve-full-view.md §5: a monster's name shows
 * whenever it has one (it comes in with its body as the monster enters, `setShown`).
 *
 * Stage rule (CLAUDE.md): the texts are drawn again only when the name or the letters' states change, never per frame.
 */

/**
 * `rune`: the inscription's current word (docs/SPEC-pve-m2-stage1.md §5), the same feedback at the sentence's size;
 * `scroll`: that word written on the scroll's parchment (docs/SPEC-pve-run-polish.md §3) — pale letters outlined in ink.
 */
export type NameKind = 'monster' | 'circle' | 'rune' | 'scroll';

const FONT: Record<NameKind, number> = { monster: 20, circle: 26, rune: 44, scroll: 40 };
/** A circle's name is carved in the ground by it (DungeonScene lays it flat): the headings' serif, Alegreya Medium (Latin;
 *  styles.css loads it, the scene waits for it before the first name is drawn). */
const FAMILY: Record<NameKind, string> = { monster: FONT_GAME, circle: `'Alegreya', ${FONT_GAME}`, rune: FONT_GAME, scroll: FONT_GAME };
const WEIGHT: Record<NameKind, '500' | '700'> = { monster: '700', circle: '500', rune: '700', scroll: '700' };
const INK: Record<NameKind, number> = { monster: 0xf2e6c8, circle: 0xcfeaff, rune: 0xcfeaff, scroll: 0xfff6dc };
const OUTLINE: Record<NameKind, number> = { monster: 0x0b1410, circle: 0x0b1410, rune: 0x0b1410, scroll: 0x33200e };
const OUTLINE_W: Record<NameKind, number> = { monster: 4, circle: 5, rune: 6, scroll: 5 };
const styleOf = (kind: NameKind, fill: number) =>
  ({
    fontFamily: FAMILY[kind],
    fontSize: FONT[kind],
    fontWeight: WEIGHT[kind],
    letterSpacing: SIZES.typingLetterSpacing,
    fill,
    stroke: { color: OUTLINE[kind], width: OUTLINE_W[kind], join: 'round' },
  }) as const;
/** Letter positions are measured without the outline (every run is offset by the same half outline). */
const MEASURE: Record<NameKind, TextStyle> = {
  monster: new TextStyle({ ...styleOf('monster', 0), stroke: undefined }),
  circle: new TextStyle({ ...styleOf('circle', 0), stroke: undefined }),
  rune: new TextStyle({ ...styleOf('rune', 0), stroke: undefined }),
  scroll: new TextStyle({ ...styleOf('scroll', 0), stroke: undefined }),
};
/** A word sent wrong (the inscription): a red copy over it, fading. */
const BAD_FLASH_MS = 380;
const OVER_GAP = 3;
const DIM_FADE = 0.45;
const TYPO_SHAKE_MS = 120;
const TYPO_SHAKE_PX = 3;
const RENAME_FLASH_MS = 150;
const RENAME_FADE_MS = 150;
/** The progress line under a name while an old name in grace is typed. */
const OLD_H = 3;

export interface PlateFrame {
  /** My letters on this name (null: it is not what my buffer is closest to). */
  marks: readonly Mark[] | null;
  /** The first letter typed past the name ('' = none). */
  over: string;
  caps: boolean;
  /** Another target is my unique one: this name fades back. */
  dim: boolean;
  /** 0..1 of an old name in grace typed (a line under the name). */
  old: number;
  now: number;
  dt: number;
}

export class NamePlate extends Container {
  private readonly runsC = new Container();
  private readonly rest: Text;
  private readonly flashT: Text;
  private readonly badT: Text;
  private readonly oldBar = new Sprite(Texture.WHITE);
  private word = '';
  private nameW = 0;
  private boxWv = 0;
  private boxHv = 0;
  private marksKey = '';
  private typoShake = 0;
  private renameT = Infinity;
  private badMs = 0;
  private dimK = 0;
  /** The scene lets it show (docs/SPEC-pve-full-view.md §5: a monster with a name), and how much (0..1). */
  private shown = true;
  private shownK = 1;
  /** Where the scene wants the middle of the name (the shake is added on top). */
  readonly home = { x: 0, y: 0 };

  constructor(
    name: string,
    private readonly kind: NameKind,
  ) {
    super();
    this.rest = new Text({ text: '', style: styleOf(kind, INK[kind]) });
    this.rest.anchor.set(0, 0.5);
    this.flashT = new Text({ text: '', style: styleOf(kind, COLORS.gold) });
    this.flashT.anchor.set(0, 0.5);
    this.flashT.visible = false;
    this.badT = new Text({ text: '', style: styleOf(kind, COLORS.enemy) });
    this.badT.anchor.set(0, 0.5);
    this.badT.visible = false;
    this.oldBar.tint = COLORS.self;
    this.oldBar.visible = false;
    this.addChild(this.rest, this.runsC, this.flashT, this.badT, this.oldBar);
    this.layout(name);
    this.renameT = Infinity;
  }

  /** Height (label units) of the name's text box. */
  get boxH(): number {
    return this.boxHv;
  }

  /**
   * docs/SPEC-pve-full-view.md §5: whether the name may show (a monster that has one) and how much (`k`: an entering
   * monster's name comes in with its body). Hidden, it is not drawn nor kept up; a rename while hidden does not flash when
   * it shows again (that new name is simply there).
   */
  setShown(on: boolean, k = 1): void {
    if (!on) this.renameT = Infinity;
    this.shown = on;
    this.shownK = Math.max(0, Math.min(1, k));
    this.visible = on && this.word !== '';
  }

  /** A new name: drawn at once, flashing gold. An empty name hides it (a doomed monster, §4.3). */
  setName(name: string): void {
    if (name === this.word) return;
    this.layout(name);
    this.renameT = 0;
  }

  /** Width (label units) of the name's text box. */
  get boxW(): number {
    return this.boxWv;
  }

  /** The word was sent wrong: it flashes red and shakes (the inscription, M2 §4.6). */
  flashBad(): void {
    this.badMs = BAD_FLASH_MS;
    this.typoShake = TYPO_SHAKE_MS;
  }

  private x0(): number {
    return -this.boxWv / 2;
  }

  private layout(name: string): void {
    this.word = name;
    this.visible = name !== '' && this.shown;
    this.rest.text = name;
    this.flashT.text = name;
    this.badT.text = name;
    this.boxWv = Math.ceil(this.rest.width);
    this.boxHv = Math.ceil(this.rest.height);
    this.nameW = this.measure(name);
    this.rest.x = this.flashT.x = this.badT.x = this.x0();
    this.oldBar.position.set(this.x0() + OUTLINE_W[this.kind] / 2, this.boxHv / 2 - 4);
    this.marksKey = '';
    this.clearRuns();
  }

  private clearRuns(): void {
    for (const c of this.runsC.removeChildren()) c.destroy();
    this.rest.visible = true;
  }

  private measure(s: string): number {
    return s ? CanvasTextMetrics.measureText(s, MEASURE[this.kind]).width : 0;
  }

  private drawMarks(marks: readonly Mark[] | null, over: string, caps: boolean): void {
    over = marks && marks.length > this.word.length ? over : '';
    const key = `${marks ? marks.join('') : ''}|${caps}|${over}`;
    if (key === this.marksKey) return;
    const hadBad = this.marksKey.includes('2');
    this.marksKey = key;
    if (marks?.includes(2) && !hadBad) this.typoShake = TYPO_SHAKE_MS;
    this.clearRuns();
    if (!marks) return;
    this.rest.visible = false;
    const n = this.word;
    const x0 = this.x0();
    for (let i = 0; i < n.length; ) {
      const m = marks[i] ?? 0;
      let j = i;
      while (j < n.length && (marks[j] ?? 0) === m) j++;
      const fill = m === 1 ? (caps ? COLORS.gold : COLORS.self) : m === 2 ? COLORS.enemy : INK[this.kind];
      const t = new Text({ text: n.slice(i, j), style: styleOf(this.kind, fill) });
      t.anchor.set(0, 0.5);
      t.x = x0 + this.measure(n.slice(0, i));
      this.runsC.addChild(t);
      i = j;
    }
    if (over) {
      const t = new Text({ text: over, style: styleOf(this.kind, COLORS.enemy) });
      t.anchor.set(0, 0.5);
      t.x = x0 + this.nameW + OVER_GAP;
      this.runsC.addChild(t);
    }
  }

  update(f: PlateFrame): void {
    if (!this.visible) return;
    const { now, dt } = f;
    this.drawMarks(f.marks, f.over, f.caps);
    const bad = !!f.marks && f.marks.includes(2);
    this.runsC.alpha = bad ? 0.7 + 0.3 * Math.abs(Math.sin(now / 60)) : 1;
    // a renamed name: the gold copy over it, fading out
    if (this.renameT < RENAME_FLASH_MS + RENAME_FADE_MS) {
      this.renameT += dt;
      this.flashT.visible = true;
      this.flashT.alpha = Math.max(0, Math.min(1, 1 - (this.renameT - RENAME_FLASH_MS) / RENAME_FADE_MS));
    } else this.flashT.visible = false;
    this.badT.visible = this.badMs > 0;
    if (this.badMs > 0) {
      this.badMs = Math.max(0, this.badMs - dt);
      this.badT.alpha = Math.min(1, (2 * this.badMs) / BAD_FLASH_MS);
    }
    // an old name in grace being typed (the old name is never shown): a line under the name fills up
    this.oldBar.visible = !bad && f.old > 0;
    if (this.oldBar.visible) {
      this.oldBar.width = Math.max(1, this.nameW * Math.min(1, f.old));
      this.oldBar.height = OLD_H;
    }
    const dimTo = f.dim ? 1 : 0;
    if (this.dimK !== dimTo) {
      const step = dt / 90;
      this.dimK = dimTo > this.dimK ? Math.min(dimTo, this.dimK + step) : Math.max(dimTo, this.dimK - step);
    }
    this.alpha = this.shownK * (1 - DIM_FADE * this.dimK);
    this.position.set(this.home.x, this.home.y);
    if (this.typoShake > 0) {
      this.typoShake = Math.max(0, this.typoShake - dt);
      const k = this.typoShake / TYPO_SHAKE_MS;
      this.x += Math.sin((1 - k) * Math.PI * 6) * TYPO_SHAKE_PX * k * this.scale.x;
    }
  }
}
