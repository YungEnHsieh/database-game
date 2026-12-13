import { CanvasTextMetrics, Container, Graphics, NineSliceSprite, Sprite, Text, TextStyle } from 'pixi.js';
import { art } from '../assets/load.js';
import { ISLAND_FOOT, ISLAND_TEX, ISLAND_VARIANTS, NAME_PLATE } from '../assets/manifest.js';
import { COLORS, FONT_GAME, SIZES, mix } from '../theme.js';
import { px, still } from './art.js';
import { burntIsland, frozenIsland } from './burntIslands.js';
import { FIRE_FX } from './fireFx.js';
import { FROST_FX } from './frostFx.js';
import { FROST_REF } from '../assets/frostArt.js';
import { FrameLoop } from './frameLoop.js';
import { FIRE_REF } from '../assets/fireArt.js';
import { WATERFALL_VARIANT, WaterfallFx } from './waterfallFx.js';
import { BODY, ENEMY_FEET_RING, FEET_RING_W, GROUND_S, ISLAND_PX, groundBand } from './feetRing.js';

type Pt = { x: number; y: number };

/** Ellipse polygon (the walkable top surface of an island sprite). */
function ellipsePoly(cx: number, rx: number, ry: number, n = 40): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    out.push(cx + Math.cos(a) * rx, Math.sin(a) * ry);
  }
  return out;
}

function scalePoly(pts: number[], k: number): number[] {
  return pts.map((v) => v * k);
}

export interface IslandFrame {
  /** Letters of the name matched by my buffer (v2.11: enemy buffers no longer colour plates). */
  selfLen: number;
  /** Who stands here: 'self' | 'enemy' | null (capsule edge tint). */
  occupant: 'self' | 'enemy' | null;
  /** 0..1 scorch overlay strength (0 = none). */
  scorch: number;
  /** v2.25.1: share of the intent lock left (1 → 0) on an island someone else just left; 0 = none. */
  ghost: number;
  /** 0..1 progress of the nearest enemy shot flying at this island, -1 = none (v2.11: every island). */
  incoming: number;
  /** My buffer matches only this island: colour of what the submit would do (null = not focused). */
  focus: number | null;
  /** Another island is my unique target: this plate fades back so the aimed one stands out. */
  dim: boolean;
  /** An enemy's buffer is a prefix of MY island's name (0 = no). Value = letters matched. */
  threat: number;
  /**
   * The (enemy) occupant's frost stacks (0 = no frame): 1 = ice-blue frame
   * (they should move), 2 = pulsing frame (the next frost hit freezes them).
   */
  iced: number;
  /** The island's owner is frozen solid (0..): the whole island turns to ice. */
  frozen: boolean;
  /** v2.18.4: while frozen, ms until the owner thaws (the crystals flash white just before they break). */
  thawInMs?: number;
  /** The incoming ring is for my own island (full strength) — others draw it at 70 %. */
  incomingMine: boolean;
  /**
   * 0..1 share of the island's OLD name (rename grace, v2.7) typed by me when
   * my buffer only matches the old name. The old name is never shown; the
   * capsule edge + a bottom progress bar light up instead.
   */
  selfOld: number;
  /**
   * v2.17 Monkeytype-style letters: one state per letter of the name for the letters I have
   * typed (0 = not typed yet, 1 = right, 2 = wrong). Only the island(s) my buffer is closest to
   * get it (a tie shows on all of them); null = this plate is not a target of my typing.
   */
  marks: ReadonlyArray<0 | 1 | 2> | null;
  /** docs/SPEC-typing-overflow.md: the first letter typed past the name ('' = not past it); drawn red outside the plate. */
  over: string;
  /** Letters in my buffer (the caret sits after them, capped at the name length + the one overflow letter). */
  typed: number;
  /** v2.17: my buffer is all CAPS (an ultimate): the typed letters light in gold (not red: red is a typo). */
  caps: boolean;
  /**
   * docs/SPEC-tutorial-split.md §1.7: the tutorial asks for this plate's name — the letter to type next (0-based; the
   * name's length = all typed, send it) blinks with an underline. Absent: no cue.
   */
  cueAt?: number;
  /** docs/SPEC-tutorial-split.md §1.9: the tutorial asks for this name in capitals — the plate shows it in capitals (display only). */
  upper?: boolean;
  /** docs/SPEC-first-match-teaches.md §1.7: a game-guide match's danger mark — my island, while the opponent's word or bolt is aimed at me. */
  danger?: boolean;
}

/** v2.23.4: one patch of ground fire: its loop, spot on the surface ellipse and its own start. */
interface BurnPatch {
  s: FrameLoop;
  fx: number;
  fy: number;
  /** ms late to catch, and the loop frame it starts on. */
  delay: number;
  start: number;
}

export interface LetterPt {
  x: number;
  y: number;
  ch: string;
}

/**
 * Island names: regular Nunito with a little extra letter spacing (v2.22.2; bold monospace v2.17–v2.21.3).
 * Every segment uses the same weight, so widths never jump. v2.22.6: black ink on the stone plate.
 */
const NAME_STYLE = {
  fontFamily: FONT_GAME,
  fontSize: SIZES.islandNameFont,
  fontWeight: '700',
  letterSpacing: SIZES.typingLetterSpacing,
  fill: 0x594F49,
} as const;
const HIT_STYLE = NAME_STYLE;
const MEASURE_STYLE = new TextStyle(NAME_STYLE);
/** Advance width of `s` in the name font (label units). */
function nameWidth(s: string): number {
  return s ? CanvasTextMetrics.measureText(s, MEASURE_STYLE).width : 0;
}
/** Name capsule height (label units), sized for the 26 px name font. v2.22.6: 40 → 44 for the stone plate. */
export const CAP_H = 44;
/** docs/SPEC-rage-ready-cue.md §1.2: how long a plate's gold glint lasts (ms) */
const GLINT_MS = 500;
/**
 * v2.24: the next name, one small line under the stone plate (60 % of the name font, dim, no frame).
 * NEXT_GAP = plate box bottom → text box top, NEXT_H = the text box height (label units; Pixi measures 21 for
 * bold Nunito 17 px). The server's PLATE_BOTTOM leaves (NEXT_GAP + NEXT_H) × label scale 1.19 ≈ 28 units for it.
 */
const NEXT_FONT = Math.round(SIZES.islandNameFont * 0.6);
const NEXT_GAP = 2;
const NEXT_H = 21;
/** v2.32.10: the next name hangs on a small stone tag (label units). Plate body is ~0xf8ebd2; the tag is that darkened ~15 %. */
const TAG_H = 20;
const TAG_PAD = 8;
const TAG_R = 6;
const TAG_FILL = 0xd3c8b3;
const TAG_EDGE = 0xb3a597;
/** v2.32.10: next-name ink = the plate's name ink, fully opaque. */
const NEXT_INK = 0x594f49;
/** v2.22.6: typed letters and the caret of an ultimate (CAPS): a deep gold that reads on the light stone (COLORS.gold is too pale). */
const ULT_INK = 0xa86e00;
/** v2.23.3: how far in the plate's pointed ends reach (label units); the old-name progress bar stays clear of them. */
const PLATE_TIP = NAME_PLATE.tip / NAME_PLATE.res;
/** Corner radius of the state outline around the stone plate. */
const PLATE_R = 8;
/** How long the island takes to fade back from violet. */
const VIOLET_MS = 1300;
/** docs/SPEC-tutorial-split.md §1.7: the tutorial's next-letter underline — amber (the cues' colour), one blink this long. */
const CUE_INK = 0xe0a100;
const CUE_BLINK_MS = 700;
/** v2.23.3: 26 → 44 so the letters clear the stones of the plate's pointed ends. */
const CAP_PAD = 44;
/** docs/SPEC-typing-overflow.md: gap between the plate's right edge and the overflow letter (label units). */
const OVER_GAP = 4;
/** How much of its opacity a plate loses while another island is my target. */
const DIM_FADE = 0.35;
/** v2.11 typo: the plate shakes this long / this far (label units) when it turns red. */
const TYPO_SHAKE_MS = 120;
const TYPO_SHAKE_PX = 3;
/** Rename (v2.7, v2.17.2): the new name shows at once; yellow flash, then it fades out. */
const RENAME_FLASH_MS = 150;
const RENAME_FADE_MS = 150;
/** v2.32.12: on rename the tag's word slides up into the plate (ease-out cubic; ghost fades 1 → 0, tag text 0 → 1). */
const SLIDE_MS = 160;
/** The scene's pixel target (scene/feetRing.ts, so the page previews have it without the scene's code). */
export { ISLAND_PX };
/** v2.22.2: the painted islands are drawn this much larger than the rest of the scene. */
export const ISLAND_SCALE = 1.8;

/**
 * docs/SPEC-mobile-playable.md §1.4: world units from an island's centre down to the bottom of its plate (and its
 * next-name tag when shown) at label scale `k` — what the phone's stage keeps free under the lowest island.
 */
export function plateDrop(k: number, next: boolean): number {
  const top = Math.max(...ISLAND_FOOT.map((f) => f.bottom)) * px(ISLAND_PX * ISLAND_SCALE) + 1;
  return top + (next ? CAP_H + NEXT_GAP + NEXT_H : CAP_H + 2) * k;
}
/** v2.22.6 idle float: each island drifts up and down by this many world units, on its own period and phase. */
const BOB_PX = 4;
/**
 * v2.25.1 intent-lock countdown (world units): exactly an enemy wizard's feet ring (scene/feetRing.ts, drawn by
 * PlayerView inside its BODY-scaled body, standing SIZES.wizardFeetY below the island's centre), so it lies on the
 * ground right where the enemy stood.
 */
const LOCK_RING_RX = ENEMY_FEET_RING.rx * BODY;
const LOCK_RING_RY = ENEMY_FEET_RING.ry * BODY;
/** v2.28.3: the ground frost / crystals sit this many world units lower (3 body units, like the wizard). */
const FX_DROP = 3 * BODY;
/** v2.28.3: the ground fire sits lower still (5 body units). */
const BURN_DROP = 5 * BODY;
const LOCK_RING_W = FEET_RING_W.arc * BODY; // v2.28.3: as thick as the feet ring's cooldown arc it lies over
const LOCK_RING_Y = SIZES.wizardFeetY + ENEMY_FEET_RING.y * BODY;
const BOB_MS = 3400;

/**
 * World-unit y offset of an island's idle float at `now` (server time, so every client sees the
 * same). The wizard standing on the island uses the same value; labels and bars do not move.
 */
export function islandBob(islandId: number, now: number): number {
  const period = BOB_MS + ((islandId * 337) % 900);
  return BOB_PX * Math.sin((now / period) * Math.PI * 2 + islandId * 2.1);
}

/**
 * One island: a pixel-art sprite (variant = id % 3) centred on the server
 * position, scaled to whole screen pixels. Overlays (scorch glow + hot rim,
 * ghost, rings) follow the sprite's footprint from ISLAND_FOOT and are
 * rebuilt only when the pixel scale or their inputs change.
 */
export class IslandView extends Container {
  /** Top-surface outline in local world units (rebuilt when the pixel scale changes). */
  outline: number[] = [];
  readonly variant: number;
  /** v2.22.6: the island art and what sits on it (fire, smoke, ice, slashes, outline flash) float together. */
  private readonly floating = new Container();
  private readonly sprite: Sprite;
  /** v2.18.2 burning: the same island with its greens recoloured (fades in over the normal one) plus tiny pixel flames. */
  private readonly burntSprite: Sprite;
  /** v2.23.4 ground fire (FIRE_FX.burn): painted burn_ground loops standing on the surface; the rising sparks come from the scene. */
  private readonly burnC = new Container();
  private readonly patches: BurnPatch[] = [];
  /** When this island started burning (ms, scene time), for the ignite phase. */
  private burnAt = 0;
  /** The violet flash on the island: it comes on at once and fades back slowly. */
  private violetT = 0;
  /** Burning fades in and out over 150 ms (the freeze does not: it is instant). */
  private burnK = 0;
  private wasBurning = false;
  /**
   * v2.18.2 frozen owner: the island recoloured as ice (burntIslands.frozenIsland). v2.23.6: it fades in and out
   * (FROST_FX.freeze) with the painted ground frost spreading from under the wizard; the pixel crystals are gone.
   */
  private readonly frozenSprite: Sprite;
  /** v2.23.10: flowing water and splash drops over the waterfall island's painted fall (variant 2 only). */
  private readonly water: WaterfallFx | null;
  private readonly frostGround = new FrameLoop(art().frost.ground, FROST_REF.ground, 1);
  /** 0..1 how frozen the island looks; ms since the freeze started (for the spread). */
  private freezeK = 0;
  private freezeAge = 0;
  /** Surface width (world units) the ground frost spreads to. */
  private frostW = 1;
  /** v2.23.6 ice crystals (the frost sheet's chips) standing on the frozen island (FROST_FX.freeze.crystals), back ones first. */
  private readonly iceC = new Container();
  private readonly crystals: { s: Sprite; fx: number; fy: number; h: number }[] = [];
  private readonly ghostG = new Graphics();
  /** Last drawn intent-lock ring (its time left in 1/120 steps), so it is only redrawn when it changes. */
  private lockKey = -1;
  private readonly warnG = new Graphics();
  private readonly flashG = new Graphics();
  readonly nameTag = new Container();
  /** v2.22.6: the painted stone plate (ends fixed, middle stretched to the name) and the state outline over it. */
  private readonly plate = new NineSliceSprite({
    texture: art().stills.name_plate,
    leftWidth: NAME_PLATE.end,
    rightWidth: NAME_PLATE.end,
    topHeight: NAME_PLATE.top,
    bottomHeight: NAME_PLATE.bottom,
  });
  /**
   * v2.23.3: the plate's only frame — one rounded outline round the stone, one colour at a time (see `edgeFor`).
   * It replaces the separate square focus / alert / ice / rename frames and the capsule glows.
   */
  private readonly edgeG = new Graphics();
  /** docs/SPEC-rage-ready-cue.md §1.2: a one-off gold glint over the plate when my rage fills (drawn per glint) */
  private readonly glintG = new Graphics();
  /** when the glint starts (wall clock, performance.now(): it plays out while the tutorial's clock is stopped; -1 = none) */
  private glintAt = -1;
  /** Backing behind the matched prefix letters (bold + tinted plate). */
  private readonly prefixBg = new Graphics();
  /** Monkeytype-style letters: the typed letters recoloured in place (right = green, ultimate = gold, wrong = red), the rest stay plain. */
  private readonly runsC = new Container();
  /** v2.17: blinking caret after the letters I have typed (the typing lives on the plate, no separate box). */
  private readonly caretG = new Graphics();
  /** docs/SPEC-tutorial-split.md §1.7: the tutorial's next-letter underline (redrawn only when the letter moves; it blinks by alpha). */
  private readonly cueG = new Graphics();
  private cueKey = '';
  /** §1.9: the plate shows the name in capitals (`disp`); the name itself (what is matched) never changes. */
  private upper = false;
  /** The name as drawn on the plate: `name`, or in capitals while `upper`. */
  private get disp(): string {
    return this.upper ? this.name.toUpperCase() : this.name;
  }
  /** Red warning ring around my island while an enemy types it. */
  private readonly threatG = new Graphics();
  /**
   * docs/SPEC-first-match-teaches.md §1.7: a game-guide match's danger mark — a red crosshair lying on my island's ground. Drawn once
   * with the island's size (layoutArt); it pulses by alpha and scale only (still under reduced motion).
   */
  private readonly dangerG = new Graphics();
  private readonly segSelf = new Text({ text: '', style: { ...HIT_STYLE, fill: COLORS.self } });
  private readonly segRest = new Text({ text: '', style: NAME_STYLE });
  /**
   * The next name on the tag. v2.32.12 決定不上色: it never goes through `marks`/`setSegments` — no letter
   * colouring, caret or underline by the player's input (a quiet preview, not a second target).
   */
  private readonly nextT = new Text({ text: '', style: { fontFamily: FONT_GAME, fontSize: NEXT_FONT, fontWeight: '700', letterSpacing: SIZES.typingLetterSpacing, fill: NEXT_INK } });
  /** v2.32.12: the old next word flying from the tag into the plate on rename (reused; hidden at rest). */
  private readonly ghostT = new Text({ text: '', style: { fontFamily: FONT_GAME, fontSize: NEXT_FONT, fontWeight: '700', letterSpacing: SIZES.typingLetterSpacing, fill: NEXT_INK } });
  /** v2.32.12: ms since the slide started (Infinity = not running). */
  private slideT = Infinity;
  /** v2.32.12: prefers-reduced-motion, read once (as SkyFx). */
  private readonly calm = typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  /** v2.32.10: the hanging tag behind nextT. */
  private readonly nextBg = new Graphics();
  /** v2.32.11: the next-name tag is shown (the /settings switch; off by default). */
  private nextOn = false;
  /** Ring radius around the island (world units). */
  private ringR = 70;
  private artK = 0;
  private capW = 0;
  /** Local y of the top of the name capsule (just below the cliff). */
  labelTop = 0;
  private capKey = '';
  private segKey = '';
  private warnKey = -2;
  /** 0..1 how far this plate has faded back because another island is my target. */
  private dimK = 0;
  private labelScale = 1;
  /** docs/SPEC-mobile-playable.md §1.4: the plate's sideways shift (world units; phone only, 0 on the desktop). */
  private tagDx = 0;
  /** ms since the last rename (Infinity = no animation running). */
  private renameT = Infinity;
  /** Typo state of the last frame (key) and the shake timer. */
  private marksKey = '';
  private typoShake = 0;
  flash = 0;

  constructor(
    readonly islandId: number,
    public name: string,
    nextName: string,
    showName = true,
  ) {
    super();
    this.variant = ((islandId % ISLAND_VARIANTS) + ISLAND_VARIANTS) % ISLAND_VARIANTS;
    this.sprite = still(`island_${this.variant}` as 'island_0');
    this.burntSprite = new Sprite(burntIsland(this.variant));
    this.burntSprite.anchor.copyFrom(this.sprite.anchor);
    this.burntSprite.visible = false;
    this.buildPatches();
    this.burnC.visible = false;
    this.frozenSprite = new Sprite(frozenIsland(this.variant));
    this.frozenSprite.anchor.copyFrom(this.sprite.anchor);
    this.frozenSprite.visible = false;
    this.water = this.variant === WATERFALL_VARIANT ? new WaterfallFx() : null;
    this.frostGround.visible = false;
    const chips = art().frost.chip;
    for (const [i, [fx, fy, h]] of [...FROST_FX.freeze.crystals].sort((p, q) => p[1] - q[1]).entries()) {
      const s = new Sprite(chips[(i * 5 + Math.abs(islandId)) % chips.length]!);
      s.anchor.set(0.5, 0.92);
      this.crystals.push({ s, fx, fy, h });
      this.iceC.addChild(s);
    }
    this.iceC.visible = false;
    this.iceC.y = FX_DROP;
    this.burnC.y = BURN_DROP;
    this.ghostG.visible = false;
    this.flashG.visible = false;
    this.threatG.visible = false;
    this.dangerG.visible = false;

    // v2.25.1: the intent-lock countdown (ghostG) lies on the ground where the enemy stood, over their feet ring, so it
    // bobs with the island like the wizards do.
    this.floating.addChild(this.sprite, this.burntSprite, this.frozenSprite, ...(this.water ? [this.water] : []), this.ghostG, this.frostGround, this.iceC, this.burnC, this.flashG);
    // The rings are markers, not part of the island: they stay put.
    this.addChild(this.floating, this.threatG, this.dangerG, this.warnG);

    if (showName) {
      this.plate.scale.set(1 / NAME_PLATE.res);
      // v2.32.12: the ghost sits above the tag text but below the plate's name texts.
      this.nameTag.addChild(this.plate, this.edgeG, this.glintG, this.prefixBg, this.nextBg, this.nextT, this.ghostT, this.caretG, this.cueG, this.segSelf, this.segRest, this.runsC);
      this.nextT.anchor.set(0.5, 0.5);
      this.ghostT.anchor.set(0.5, 0.5);
      this.ghostT.visible = false;
      this.nextT.visible = this.nextBg.visible = this.nextOn;
      this.nextT.y = CAP_H / 2 + NEXT_GAP + TAG_H / 2;
      this.setNext(nextName);
      for (const t of [this.segSelf, this.segRest]) t.anchor.set(0, 0.55);
      this.addChild(this.nameTag);
      this.layoutName();
    }
    this.layoutArt();
  }

  /** Capsule width and the frames that depend on it (built once per name). */
  private layoutName(): void {
    this.segRest.text = this.disp;
    this.segSelf.text = '';
    this.capW = Math.ceil(this.segRest.width) + CAP_PAD;
    // The stone body is exactly the capsule box (v2.23.3: bodyH = 2 × CAP_H, so nothing stretches vertically).
    this.plate.setSize(this.capW * NAME_PLATE.res, NAME_PLATE.h + CAP_H * NAME_PLATE.res - NAME_PLATE.bodyH);
    this.plate.position.set(-this.capW / 2, -CAP_H / 2 - NAME_PLATE.bodyTop / NAME_PLATE.res);
    this.segKey = '';
    this.capKey = '';
    this.marksKey = '';
    this.clearRuns();
    this.setSegments(0);
    this.drawEdge(null, false, 0);
  }

  /** World positions of the letters currently shown (for the rename shatter). */
  letterPoints(): LetterPt[] {
    const k = this.tagScale;
    const n = this.disp;
    const x0 = -(this.capW - CAP_PAD) / 2;
    return [...n].map((ch, i) => {
      const a = nameWidth(n.slice(0, i));
      const b = nameWidth(n.slice(0, i + 1));
      return { x: this.nameTag.x + (x0 + (a + b) / 2) * k, y: this.nameTag.y, ch };
    });
  }

  /**
   * World rectangle of the name capsule at its resting size (focus growth
   * ignored so avoidance does not flicker while typing). v2.9 capsule avoidance.
   */
  plateRect(): { x0: number; y0: number; x1: number; y1: number } {
    const r = this.restPlateRect();
    r.x0 += this.tagDx;
    r.x1 += this.tagDx;
    return r;
  }

  /** docs/SPEC-mobile-playable.md §1.4: `plateRect` without the sideways shift (where the plate would be under its island). */
  restPlateRect(): { x0: number; y0: number; x1: number; y1: number } {
    const k = this.labelScale;
    const top = this.y + this.labelTop;
    return { x0: this.x - (this.capW / 2) * k, y0: top, x1: this.x + (this.capW / 2) * k, y1: top + this.labelH * k };
  }

  /** §1.4 (phone): move the plate (and its tag) sideways by `dx` world units — inside the stage, clear of another plate. */
  setTagShift(dx: number): void {
    if (dx === this.tagDx) return;
    this.tagDx = dx;
    this.placeLabel();
  }

  /** v2.32.11: label units from the plate box top to the bottom of what hangs under it (the tag only when shown). */
  private get labelH(): number {
    return this.nextOn ? CAP_H + NEXT_GAP + NEXT_H : CAP_H + 2;
  }

  /** v2.32.11: show or hide the next-name tag (the /settings switch). */
  setNextVisible(on: boolean): void {
    this.nextOn = on;
    this.nextT.visible = this.nextBg.visible = on;
    if (!on) this.stopSlide();
  }

  /** v2.32.12: end the slide at its rest state (no ghost, tag text opaque). */
  private stopSlide(): void {
    this.slideT = Infinity;
    this.ghostT.visible = false;
    this.nextT.alpha = 1;
  }

  /** v2.32.12: place the ghost and the tag text for slideT. */
  private drawSlide(): void {
    const u = Math.min(1, this.slideT / SLIDE_MS);
    if (u >= 1) { this.stopSlide(); return; }
    const e = 1 - (1 - u) ** 3;
    const y0 = CAP_H / 2 + NEXT_GAP + TAG_H / 2;
    this.ghostT.y = y0 * (1 - e);
    this.ghostT.scale.set(1 + (SIZES.islandNameFont / NEXT_FONT - 1) * e);
    this.ghostT.alpha = 1 - u;
    this.ghostT.visible = true;
    this.nextT.alpha = u;
  }

  /** v2.32.10: set the next-name text and redraw its tag to fit (no tag for an empty next name). */
  private setNext(nextName: string): void {
    this.nextT.text = nextName;
    this.nextBg.clear();
    if (!nextName) return;
    const w = Math.ceil(this.nextT.width) + 2 * TAG_PAD;
    this.nextBg.roundRect(-w / 2, CAP_H / 2 + NEXT_GAP, w, TAG_H, TAG_R).fill(TAG_FILL).stroke({ width: 1, color: TAG_EDGE, alignment: 1 });
  }

  /**
   * v2.7 rename: swap the label and flash it yellow (v2.17.2: the new name is
   * fully shown at once, no type-in). Returns the old letters (world positions)
   * so the scene can shatter them.
   */
  setName(name: string, nextName: string): LetterPt[] {
    const oldNext = this.nextT.text;
    this.setNext(nextName);
    if (name === this.name) return [];
    const old = this.nameTag.parent ? this.letterPoints() : [];
    this.name = name;
    if (this.nameTag.parent) {
      this.layoutName();
      this.renameT = 0;
      // v2.32.12: the old next word slides up into the plate (restarts on a quick second rename).
      if (this.nextOn && !this.calm && oldNext) {
        this.ghostT.text = oldNext;
        this.slideT = 0;
        this.drawSlide();
      } else this.stopSlide();
      // Start in the flash state right away (the scene may hold updates for a hit-stop).
      this.drawEdge(COLORS.gold, true, 0);
      this.edgeG.alpha = 1;
      this.placeLabel();
    }
    return old;
  }

  /**
   * Scale the sprite to the current pixel scale and rebuild everything that
   * depends on the island footprint (outline, rings, label position).
   */
  layoutArt(): void {
    // px() snaps to whole screen pixels.
    const k = px(ISLAND_PX * ISLAND_SCALE);
    if (k === this.artK) return;
    this.artK = k;
    // The island textures are painted at ISLAND_TEX texture pixels per art pixel.
    this.sprite.scale.set(k / ISLAND_TEX);
    this.burntSprite.scale.set(k / ISLAND_TEX);
    this.frozenSprite.scale.set(k / ISLAND_TEX);
    const foot = ISLAND_FOOT[this.variant]!;
    const rx = foot.rx * k;
    const ry = foot.ry * k;
    const cx = foot.cx * k;
    const pts = (this.outline = ellipsePoly(cx, rx, ry));
    this.ringR = rx * 1.22;
    // Ground fire: each patch's base (its scorched floor) on its spot of the surface.
    for (const p of this.patches) p.s.position.set(cx + p.fx * rx, p.fy * ry);
    // Ground frost: centred under the wizard's feet.
    this.frostGround.position.set(cx, SIZES.wizardFeetY + FX_DROP);
    this.frostW = rx * 2 * FROST_FX.freeze.width;
    for (const c of this.crystals) c.s.position.set(cx + c.fx * rx, c.fy * ry);
    this.labelTop = foot.bottom * k + 1;
    this.nameTag.y = this.labelTop + CAP_H / 2;

    this.flashG.clear().poly(scalePoly(pts, 1.1)).stroke({ width: 5, color: COLORS.white, alpha: 1 });
    this.threatG.clear();
    // v2.38.1: three bands lying flat on the island's surface plane (thinner at the front and back), not upright ellipses.
    for (let i = 0; i < 3; i++) {
      const r = this.ringR * (1.08 + i * 0.08);
      groundBand(this.threatG, r, r * GROUND_S, 0, 4.5 - 1.5 * i, { color: COLORS.enemy, alpha: 0.75 - i * 0.22 });
    }
    // docs/SPEC-first-match-teaches.md §1.7: a crosshair on the ground — a ring, a dot and four ticks across the ring
    const dr = this.ringR * 0.62;
    const dry = dr * GROUND_S;
    const dg = this.dangerG.clear();
    groundBand(dg, dr, dry, 0, 6, { color: COLORS.enemy, alpha: 0.95 });
    dg.ellipse(0, 0, 7, 7 * GROUND_S).fill({ color: COLORS.enemy, alpha: 0.95 });
    for (const [x0, y0, x1, y1] of [[-dr - 22, 0, -dr + 16, 0], [dr - 16, 0, dr + 22, 0], [0, -dry - 12, 0, -dry + 9], [0, dry - 9, 0, dry + 12]] as const)
      dg.moveTo(x0, y0).lineTo(x1, y1).stroke({ width: 6, color: COLORS.enemy, alpha: 0.95, cap: 'round' });
    this.warnKey = -2;
    this.placeLabel();
  }

  /** Counter-scale for the name capsule (keeps it readable when the world is scaled down). */
  setLabelScale(k: number): void {
    this.labelScale = k;
    this.layoutArt();
    this.placeLabel();
  }

  /** Current on-screen scale of the name capsule (the aimed plate no longer grows). */
  private get tagScale(): number {
    return this.labelScale;
  }

  /** Name capsule lives in the scene's label layer: place it under the island in world space. */
  private placeLabel(): void {
    const k = this.tagScale;
    this.nameTag.scale.set(k);
    this.nameTag.position.set(this.x + this.tagDx, this.y + this.labelTop + (CAP_H / 2) * k);
  }

  /** World y just below the name capsule and its next-name line (self status bars hang here). */
  get labelBottom(): number {
    return this.y + this.labelTop + this.labelH * this.tagScale;
  }

  private setSegments(selfLen: number, caps = false): void {
    const key = `${selfLen}|${caps}`;
    if (key === this.segKey) return;
    this.segKey = key;
    const n = this.disp;
    const a = Math.min(selfLen, n.length);
    this.segSelf.text = n.slice(0, a);
    this.segRest.text = n.slice(a);
    // Proportional font (v2.9): place each segment at the measured width of the text before it.
    const x0 = -(this.capW - CAP_PAD) / 2;
    const wa = nameWidth(n.slice(0, a));
    this.segSelf.x = x0;
    this.segRest.x = x0 + wa;
    // Matched letters sit on a tinted plate so the prefix reads at a glance.
    const g = this.prefixBg.clear();
    const ph = CAP_H - 8;
    if (a > 0) g.rect(x0 - 4, -ph / 2, wa + 6, ph).fill({ color: caps ? COLORS.gold : COLORS.self, alpha: 0.28 });
  }

  /**
   * v2.17 Monkeytype-style typing on the plate: each typed letter's cell is green (right) or red
   * (wrong; the letter the name expects stays visible), untyped letters are plain, and a caret
   * blinks after the last typed letter. CAPS (an ultimate) lights the right ones in the rage colour.
   */
  private drawMarks(marks: IslandFrame['marks'], over: string, typed: number, caps: boolean, now: number): void {
    over = marks && marks.length > this.name.length ? over : '';
    const key = `${marks ? marks.join('') : ''}|${caps}|${over}`;
    if (key !== this.marksKey) {
      const hadBad = this.marksKey.includes('2');
      this.marksKey = key;
      // The first wrong letter shakes the plate once.
      if (marks?.includes(2) && !hadBad) this.typoShake = TYPO_SHAKE_MS;
      this.clearRuns();
      // The plain name shows only while nothing is typed on this plate; otherwise it is redrawn run by run in colour.
      this.segRest.visible = !marks;
      if (marks) {
        const n = this.disp;
        const x0 = -(this.capW - CAP_PAD) / 2;
        // One Text per run of letters in the same state (right / wrong / not typed yet).
        for (let i = 0; i < n.length; ) {
          const m = marks[i] ?? 0;
          let j = i;
          while (j < n.length && (marks[j] ?? 0) === m) j++;
          const fill = m === 1 ? (caps ? ULT_INK : COLORS.self) : m === 2 ? COLORS.enemy : NAME_STYLE.fill;
          const t = new Text({ text: n.slice(i, j), style: { ...NAME_STYLE, fill } });
          t.anchor.set(0, 0.55);
          t.x = x0 + nameWidth(n.slice(0, i));
          this.runsC.addChild(t);
          i = j;
        }
        // docs/SPEC-typing-overflow.md: the plate does not stretch; only the first extra letter hangs outside its right edge.
        if (over) {
          const t = new Text({ text: over, style: { ...NAME_STYLE, fill: COLORS.enemy } });
          t.anchor.set(0, 0.55);
          t.x = this.capW / 2 + OVER_GAP;
          this.runsC.addChild(t);
        }
      }
    }
    const show = !!marks && typed > 0 && Math.floor(now / 500) % 2 === 0;
    this.caretG.visible = show;
    if (!show) return;
    const x = over ? this.capW / 2 + OVER_GAP + nameWidth(over) + 1 : -(this.capW - CAP_PAD) / 2 + nameWidth(this.disp.slice(0, Math.min(typed, this.name.length))) + 1;
    const ph = CAP_H - 14;
    const bad = marks!.includes(2);
    this.caretG.clear().rect(x, -ph / 2, 3, ph).fill(bad ? COLORS.enemy : caps ? ULT_INK : COLORS.self);
  }

  /**
   * docs/SPEC-tutorial-split.md §1.7: the letter to type next sits on a soft amber cell with a thick amber underline, the
   * pair blinking (the whole name once every letter is typed: send it). Drawn when the letter changes; the blink is its
   * alpha only.
   */
  private drawCue(at: number | undefined, now: number): void {
    const n = this.disp;
    const key = at === undefined ? '' : `${n}|${at}`;
    if (key !== this.cueKey) {
      this.cueKey = key;
      const g = this.cueG.clear();
      if (at !== undefined) {
        const x0 = -(this.capW - CAP_PAD) / 2;
        const i = Math.max(0, Math.min(at, n.length));
        const x = i >= n.length ? x0 : x0 + nameWidth(n.slice(0, i));
        const w = i >= n.length ? nameWidth(n) : nameWidth(n.charAt(i));
        const ph = CAP_H - 10;
        // a soft amber cell behind the letter (under the letters, so they stay readable) and a thick underline
        g.roundRect(x - 3, -ph / 2, w + 6, ph, 3).fill({ color: CUE_INK, alpha: 0.32 });
        g.roundRect(x - 2, ph / 2 - 5, w + 4, 5, 2).fill(CUE_INK);
      }
    }
    this.cueG.visible = at !== undefined;
    // the page's own clock, not the match's (the tutorial stops the match clock while it asks for a name)
    if (at !== undefined) this.cueG.alpha = 0.5 + 0.5 * (0.5 + 0.5 * Math.cos((2 * Math.PI * performance.now()) / CUE_BLINK_MS));
  }

  /** v2.23.4: the ground fire patches (FIRE_FX.burn.patches), each starting its loop elsewhere (set by the island id), back ones first. */
  private buildPatches(): void {
    const fb = FIRE_FX.burn;
    const id = Math.abs(this.islandId);
    const list = fb.patches.map(([fx, fy, w], i): BurnPatch => {
      const s = new FrameLoop(art().fire.burn, FIRE_REF.burn, w);
      s.visible = false;
      // Mirror every other patch so neighbours do not look alike.
      if ((i + id) % 2) s.scale.x *= -1;
      return { s, fx, fy, delay: ((i * 53 + id * 37) % 100) / 100 * fb.stagger, start: (i * 3 + id) % 4 };
    });
    list.sort((p, q) => p.fy - q.fy);
    for (const p of list) {
      this.patches.push(p);
      this.burnC.addChild(p.s);
    }
  }

  /**
   * v2.23.4 ground fire, timed off the scorch window: each patch shows burn_ground_01 while it catches (its own
   * delay, then FIRE_FX.burn.igniteMs), loops 02–05 from its own frame while it burns, and as the scene's scorch value
   * fades over its last 400 ms shows 06 then 07, fading with it. A new scorch while burning goes straight back to the loop.
   */
  private drawBurn(now: number, scorch: number): void {
    const fb = FIRE_FX.burn;
    const age = now - this.burnAt;
    for (const p of this.patches) {
      const t = age - p.delay;
      p.s.visible = t >= 0 && scorch > 0;
      if (!p.s.visible) continue;
      if (t < fb.igniteMs) p.s.show(0);
      else if (scorch < 1) p.s.show(scorch > 0.5 ? 5 : 6);
      else p.s.show(1 + ((Math.floor((t - fb.igniteMs) / fb.frameMs) + p.start) % 4));
      p.s.alpha = this.burnK * (scorch < 1 ? 0.35 + 0.65 * scorch : 1);
    }
  }

  /**
   * The wand's ultimate landed here: the island goes violet and fades back. v2.23.5: the pixel star dust is gone — the
   * landing is the painted impact loop and a ring of arcane pieces along the ground (GameScene).
   */
  arcane(): void {
    this.violetT = VIOLET_MS;
  }

  /**
   * v2.23.6 a frozen owner's island: the ice recolour fades in over FROST_FX.freeze.formMs while the ground frost
   * spreads out from under the wizard (frames 1–3); it holds frame 4 with a faint breathing; on thaw frame 5 shows and
   * both fade out over thawMs. Nothing is spawned while it stays frozen.
   */
  private drawFreeze(frozen: boolean, now: number, dt: number): void {
    const c = FROST_FX.freeze;
    if (frozen && this.freezeK === 0) this.freezeAge = 0;
    if (frozen) this.freezeAge += dt;
    this.freezeK = frozen ? Math.min(1, this.freezeK + dt / c.formMs) : Math.max(0, this.freezeK - dt / c.thawMs);
    const on = this.freezeK > 0;
    this.frozenSprite.visible = this.frostGround.visible = this.iceC.visible = on;
    if (!on) return;
    this.frozenSprite.alpha = this.freezeK;
    // The crystals grow up out of the ground once the spreading frost reaches them (farther ones later); on thaw they fade.
    const spread = frozen ? Math.min(1.6, this.freezeAge / c.formMs) : 1.6;
    for (const k of this.crystals) {
      const reach = Math.hypot(k.fx, k.fy * 1.6) * 0.6;
      const g = Math.max(0, Math.min(1, (spread - reach) / 0.6));
      k.s.scale.set((k.h / k.s.texture.height) * (0.4 + 0.6 * g), (k.h / k.s.texture.height) * g);
      k.s.alpha = frozen ? Math.min(1, g * 2) : this.freezeK;
    }
    const g = this.frostGround;
    if (!frozen) {
      g.show(4);
      g.alpha = this.freezeK;
      return;
    }
    const u = Math.min(1, this.freezeAge / c.formMs);
    const grow = c.start + (1 - c.start) * (1 - (1 - u) * (1 - u));
    g.scale.set((this.frostW / FROST_REF.ground) * grow);
    g.show(u < 1 ? Math.min(2, Math.floor(u * 3)) : 3);
    g.alpha = u < 1 ? u : 1 - c.shimmer + c.shimmer * Math.sin(now / 700);
  }

  /**
   * v2.23.3: which colour the plate's single outline shows, highest priority first, and how it pulses
   * (alpha per frame). A plain island with nobody on it shows the bare stone.
   */
  private edgeFor(f: IslandFrame, typo: boolean, full: boolean, now: number): { color: number | null; strong: boolean; alpha: number } {
    if (typo) return { color: COLORS.enemy, strong: true, alpha: 1 };
    // Renamed: full gold for RENAME_FLASH_MS, then a linear fade over RENAME_FADE_MS.
    if (this.renameT < RENAME_FLASH_MS + RENAME_FADE_MS) {
      return { color: COLORS.gold, strong: true, alpha: Math.max(0, Math.min(1, 1 - (this.renameT - RENAME_FLASH_MS) / RENAME_FADE_MS)) };
    }
    // An enemy is typing my island: pulsing red.
    if (f.threat > 0) return { color: COLORS.enemy, strong: true, alpha: 0.55 + 0.45 * Math.abs(Math.sin(now / 160)) };
    // My unique target: what the submit would do (the aim line's colour).
    if (f.focus !== null) return { color: f.focus, strong: true, alpha: 1 };
    if (full || f.selfOld > 0) return { color: COLORS.self, strong: true, alpha: 1 };
    // Frost stacks on the occupant: steady at one (they should move), a 1 Hz pulse at two (the next hit freezes).
    if (f.iced > 0) return { color: COLORS.frost, strong: true, alpha: f.iced >= 2 ? 0.7 + 0.3 * Math.sin((now / 1000) * Math.PI * 2) : 0.85 };
    if (f.occupant) return { color: f.occupant === 'self' ? COLORS.self : COLORS.enemy, strong: false, alpha: 0.8 };
    return { color: null, strong: false, alpha: 1 };
  }

  /** The rounded outline round the stone plate (and, typing the old name, a progress bar along its bottom). */
  private drawEdge(color: number | null, strong: boolean, selfOld: number): void {
    const key = `${color}|${strong}|${Math.round(selfOld * 20)}`;
    if (key === this.capKey) return;
    this.capKey = key;
    const e = this.edgeG.clear();
    if (color === null) return;
    const w = this.capW;
    const h = CAP_H;
    const x = -w / 2;
    const y = -h / 2;
    e.roundRect(x, y, w, h, PLATE_R).stroke({
      width: strong ? 3 : 2,
      color,
      alignment: 1,
    });
    // Typing the old (grace) name: progress bar along the bottom instead of letter plates.
    if (selfOld > 0) e.rect(x + PLATE_TIP, y + h - 9, (w - 2 * PLATE_TIP) * selfOld, 3).fill(color);
  }

  private clearRuns(): void {
    for (const c of this.runsC.removeChildren()) c.destroy();
    this.segRest.visible = true;
  }

  /**
   * docs/SPEC-rage-ready-cue.md §1.2: the plate glints gold once from `at` (GLINT_MS; the rage-ready ring reaching it):
   * a gold frame with a soft glow round it and a faint gold wash over the stone, up and back down.
   */
  glint(at: number): void {
    this.glintAt = at;
    const w = this.capW;
    const h = CAP_H;
    const g = this.glintG.clear();
    for (let i = 3; i >= 1; i--) g.roundRect(-w / 2 - i * 3, -h / 2 - i * 3, w + i * 6, h + i * 6, PLATE_R + i * 3).fill({ color: COLORS.gold, alpha: 0.18 });
    g.roundRect(-w / 2, -h / 2, w, h, PLATE_R).fill({ color: COLORS.gold, alpha: 0.28 });
    g.roundRect(-w / 2, -h / 2, w, h, PLATE_R).stroke({ width: 3, color: COLORS.gold, alignment: 1 });
    g.alpha = 0;
  }

  /** Per-frame update; only cheap property changes unless an input changed. */
  update(f: IslandFrame, now: number, dt: number): void {
    this.floating.y = islandBob(this.islandId, now);
    if (this.glintAt >= 0) {
      const k = (performance.now() - this.glintAt) / GLINT_MS;
      if (k >= 1) {
        this.glintAt = -1;
        this.glintG.clear();
      } else this.glintG.alpha = k <= 0 ? 0 : Math.sin(Math.PI * k);
    }
    if (this.nameTag.parent) {
      const n = this.name.length;
      if (this.renameT < RENAME_FLASH_MS + RENAME_FADE_MS) this.renameT += dt;
      if (this.slideT !== Infinity) { this.slideT += dt; this.drawSlide(); }
      // The name stays one plain run; typed letters are coloured by their cells (drawMarks).
      this.setSegments(0, false);
      if (!!f.upper !== this.upper) {
        this.upper = !!f.upper;
        this.layoutName();
        this.placeLabel();
      }
      this.drawMarks(f.marks, f.over, f.typed, f.caps, now);
      this.drawCue(f.cueAt, now);
      const bad = !!f.marks && f.marks.includes(2);
      const full = !bad && (f.selfLen >= n || f.selfOld >= 1);
      const edge = this.edgeFor(f, bad, full, now);
      this.drawEdge(edge.color, edge.strong, bad ? 0 : f.selfOld);
      this.edgeG.alpha = edge.alpha;
      // The wrong letters' cells flash (~8 Hz).
      if (bad) this.runsC.alpha = 0.7 + 0.3 * Math.abs(Math.sin(now / 60));
      else this.runsC.alpha = 1;

      // Every plate other than my unique target fades back.
      const dimTo = f.dim ? 1 : 0;
      if (this.dimK !== dimTo) {
        const step = dt / 90;
        this.dimK = dimTo > this.dimK ? Math.min(dimTo, this.dimK + step) : Math.max(dimTo, this.dimK - step);
      }
      this.nameTag.alpha = 1 - DIM_FADE * this.dimK;
    }
    this.placeLabel();
    if (this.typoShake > 0) {
      this.typoShake = Math.max(0, this.typoShake - dt);
      const k = this.typoShake / TYPO_SHAKE_MS;
      this.nameTag.x += Math.sin((1 - k) * Math.PI * 6) * TYPO_SHAKE_PX * k * this.tagScale;
    }

    this.dangerG.visible = !!f.danger;
    if (f.danger) {
      const k = this.calm ? 1 : 0.5 + 0.5 * Math.sin(now / 140);
      this.dangerG.alpha = 0.55 + 0.45 * k;
      this.dangerG.scale.set(this.calm ? 1 : 1 + 0.06 * k);
    }

    this.threatG.visible = f.threat > 0;
    if (f.threat > 0) {
      const k = Math.abs(Math.sin(now / 160));
      this.threatG.alpha = 0.45 + 0.5 * k;
      this.threatG.scale.set(1 + 0.04 * k);
    }

    // Scorch: the grass turns to burning colours and painted flames burn on it (v2.23.4; the rising sparks come from the scene).
    const burning = f.scorch > 0;
    const burnTo = burning ? 1 : 0;
    if (this.burnK !== burnTo) {
      const step = dt / 150;
      this.burnK = burnTo > this.burnK ? Math.min(burnTo, this.burnK + step) : Math.max(burnTo, this.burnK - step);
    }
    this.burntSprite.visible = this.burnK > 0;
    if (this.burnK > 0) this.burntSprite.alpha = this.burnK;
    if (burning && !this.wasBurning) this.burnAt = now;
    this.wasBurning = burning;
    this.burnC.visible = burning;
    if (burning) this.drawBurn(now, f.scorch);

    // Wand ultimate: the island flashes violet for its first moments.
    if (this.violetT > 0) this.violetT = Math.max(0, this.violetT - dt);
    // full violet at the hit, then a slow fade back — on whichever island picture is showing
    this.sprite.tint = this.burntSprite.tint = this.frozenSprite.tint = mix(0xffffff, 0xb88cff, this.violetT / VIOLET_MS);

    // Frozen owner: the island cools to ice and the ground frost spreads from the wizard's feet (v2.23.6).
    this.drawFreeze(f.frozen, now, dt);
    // The waterfall flows unless the island is (or is still thawing from) frozen.
    if (this.water) {
      this.water.visible = this.freezeK === 0;
      if (this.water.visible) this.water.draw(now, dt, this.artK);
      else this.water.reset();
    }

    this.ghostG.visible = f.ghost > 0;
    if (f.ghost > 0) this.drawLockRing(f.ghost);

    // Enemy shot incoming: a red ring that tightens as it approaches. v2.11: on every
    // island (a teleport there walks into it); islands other than mine draw it at 70 %.
    const wk = f.incoming < 0 ? -1 : Math.round(f.incoming * 40) + (f.incomingMine ? 0 : 100);
    if (wk !== this.warnKey) {
      this.warnKey = wk;
      const g = this.warnG.clear();
      if (wk >= 0) {
        const k = (wk % 100) / 40;
        const m = f.incomingMine ? 1 : 0.7;
        const rad = this.ringR * (1.45 - 0.45 * k);
        // v2.38.1: lying flat on the island's surface plane, like the threat rings.
        groundBand(g, rad, rad * GROUND_S, 0, (3 + 4.5 * k) * m, { color: COLORS.enemy, alpha: (0.35 + 0.55 * k) * m });
        groundBand(g, rad + 8, (rad + 8) * GROUND_S, 0, 1.5, { color: COLORS.enemy, alpha: 0.25 * m });
      }
    }

    if (this.flash > 0) this.flash = Math.max(0, this.flash - dt / 300);
    this.flashG.visible = this.flash > 0;
    this.flashG.alpha = this.flash;
  }

  /**
   * v2.25.1 intent-lock countdown on the ground where the enemy stood (over their feet ring's ellipse): a faint red
   * track and, on it, the time left as a red arc that empties clockwise from the back (12 o'clock). Gone = typing this
   * island's name teleports again. v2.38.1: both are bands lying on the ground (feetRing `groundBand`).
   */
  private drawLockRing(left: number): void {
    const key = Math.round(left * 120);
    if (key === this.lockKey) return;
    this.lockKey = key;
    const g = this.ghostG.clear();
    groundBand(g, LOCK_RING_RX, LOCK_RING_RY, LOCK_RING_Y, LOCK_RING_W, { color: COLORS.enemy, alpha: 0.25 });
    groundBand(g, LOCK_RING_RX, LOCK_RING_RY, LOCK_RING_Y, LOCK_RING_W, { color: COLORS.enemy, alpha: 0.95 }, left, Math.PI * 1.5 - Math.PI * 2 * left);
  }

  /** Random point on the island (for sparks). */
  randomPoint(): Pt {
    const n = this.outline.length / 2;
    const i = Math.floor(Math.random() * n);
    const k = Math.random() * 0.75;
    return { x: this.x + this.outline[i * 2]! * k, y: this.y + this.outline[i * 2 + 1]! * k };
  }
}
