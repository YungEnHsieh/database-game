import { BitmapFont, BitmapText, BlurFilter, ColorMatrixFilter, Container, Graphics, Sprite, Text } from 'pixi.js';
import {
  PLAYER_MAX_HP,
  RAGE_MAX,
  SHIELD_CD_MS,
  TELEPORT_CHANNEL_PER_STACK_MS,
  TELEPORT_DELAY_MS,
  isAllCaps,
  type PlayerState,
  type WeaponId,
} from '@typewizard/shared';
import { art, loadWeaponFx } from '../assets/load.js';
import { COLORS, FONT_GAME, SIZES, WEAPON_COLOR, mix } from '../theme.js';
import type { ClientPlayer } from '../state.js';
import { ISLAND_PX } from './IslandView.js';
import { BODY, departureOffset, ENEMY_FEET_RING, FEET_RING_W, GROUND_S, SELF_FEET_RING, groundBand } from './feetRing.js';
import { FrameLoop } from './frameLoop.js';
import { HIT_RING_REF } from '../assets/hitRingArt.js';
import { FROST_FX } from './frostFx.js';
import { RageClock, barsHeight, drawBars, rageBarY } from './bars.js';
import { RIG_K, WIZARD_H, WizardRig, type DropPart, type DropPlace, type RigInput } from './wizardRig.js';
import { DEATH_SHARDS_REF } from '../assets/deathShardsArt.js';
import { TeleportFx } from './teleportFx.js';
import { FIG_Y, SHIELD_DOME_H, SHIELD_DOME_LIFT, SPELL_MS, TP_GHOST_MS, TP_GHOST_WHITE, TP_IN_MS, TP_OUT_TAIL_MS, arrive, clamp01, depart, ghostOut, ghostTail, inFrame, outFrame, smoothstep, spellRaise, tailFrame } from './fxTimeline.js';
import { CAST_OFF, CastFx, hasCastArt, type CastFrame } from './castFx.js';
import { ShieldFx } from './shieldFx.js';
import { shieldArtOf, teleportArtOf, type TeleportArt } from './fxSkins.js';
import { FrostCoat } from './frostCoat.js';
import { UltStar } from './ultStar.js';
import { ChargeFx } from './chargeFx.js';
import { THUNDER_FX } from './thunderFx.js';
import { px } from './art.js';
import { crescentTexture, skinFxOf, starTexture, type SkinFxStyle } from './staffSkinFx.js';
import { outfitOf, type Outfit } from './outfits/index.js';

export interface PlayerFrame {
  p: PlayerState;
  isSelf: boolean;
  /** Text shown in the bubble: an enemy's server mirror, or my own local buffer (v2.24). */
  input: string;
  now: number;
  dt: number;
  /** v2.22.6: the island's idle float (world units); the figure rides it, the labels do not. */
  bob?: number;
  /**
   * v2.28.3 cast: how far the word being typed is towards casting (letters typed / the island's name, 0–1), when it
   * uniquely names an island (any, mine too); undefined otherwise. Typing the name is the spell's
   * charge in this game, so the staff rises and the tip gathers as the name fills in.
   */
  aim?: number;
  /**
   * docs/SPEC-newcomer-path.md §1.10 (mine only): how many of my letters are right so far — the rest are red, with a red
   * frame. Given, the bubble is also at full strength (white letters) instead of an enemy's dim one.
   */
  good?: number;
  /** docs/SPEC-tutorial-split.md §1.7: my bubble shows a blinking caret after my letters (and shows, empty, before I type). */
  caret?: boolean;
}

/** Body-container scale for the vector extras (rings, muzzle) drawn in body units. */
/** Wizard and islands share one art-pixel size (4.5 world units; the wizard is ~126 units tall). */
const WIZ_PX = ISLAND_PX;
/** v2.28.3: the label stack over the head (name, HP bar, typing bubble) sits this many world units lower. */
const LABEL_DROP = 8;
/** Wizard height in body units at the current pixel scale. */
/**
 * docs/SPEC-frontend-perf.md §2.5: the HP number changes on every vine bite, so it is a BitmapText (digits baked once in
 * its own style; a Text would rasterise every new value). Installed with the first wizard (the web font is in by then).
 */
const HP_FONT = 'hp-number';
let hpFontReady = false;
function hpFont(): string {
  if (!hpFontReady) {
    hpFontReady = true;
    const style = { fontFamily: FONT_GAME, fontWeight: '700', fontSize: 15, fill: COLORS.text, stroke: { color: COLORS.textStroke, width: 4, join: 'round' } } as const;
    BitmapFont.install({ name: HP_FONT, style, chars: [['0', '9']], resolution: Math.min(window.devicePixelRatio || 1, 2) });
  }
  return HP_FONT;
}

function wizH(): number {
  return (WIZARD_H * px(WIZ_PX)) / BODY;
}
/** v2.28.3: firing swings the staff forward (wind-up, swing, settle; wizardRig.ts) over ATTACK_MS. */
const ATTACK_MS = 320;
/**
 * v2.28.3 spell cast (scene/castFx.ts). Raise / gather / charge follow the aim (typing an enemy island's name): the
 * staff comes up (CAST_RAISE of the full raise) over CAST_UP_MS, the figure leans back CAST_LEAN, and (v2.30.3) magic
 * gathers at the tip, stronger as the name fills in (chargeFx.ts). Release is the shot leaving (the server's launch, so
 * the game's timing is untouched): the staff swings at the target (ATTACK_MS), the star bursts at the tip
 * (CAST_STAR_MS), the ring breaks up (CAST_RING_OUT_MS), the shards scatter (CAST_SCATTER_MS), the figure tips forward
 * and the cape kicks the other way. Recovery: the staff settles back, the cape and hat spring back a beat late
 * (CAST_LAG_MS). A word abandoned before the shot just lowers the staff and fades the tip.
 */
const CAST_RAISE = 0.8;
const CAST_UP_MS = 160;
const CAST_DOWN_MS = 340;
const CAST_LEAN = 0.05;
const CAST_RELEASE_MS = 420;
const CAST_STAR_MS = 260;
const CAST_RING_OUT_MS = 130;
const CAST_SCATTER_MS = 380;
const CAST_LAG_MS = 110;
/** Height of the frozen icon at the feet, in the old 16 px icon cells (so it stays the size the pixel icon was). */
const FROZEN_ICON_PX = 16;
/** v2.28.3: eye brightness while frozen (1 = as painted). */
const FROZEN_EYES = 0.55;
/** Small stable number from an id (idle phase). */
function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}
const SHAKE_MS = 300;
const LAND_MS = 260;
const RECOIL_MS = 120;
const MUZZLE_MS = 100;
const WHITE_MS = 80;
const THAW_WHITE_MS = 110;
/**
 * v2.28.4 hit reaction (replaces the old squash, and the island's white outline flash for a hit with a victim). The
 * body: the whole figure leans back HIT_LEAN about the hem, reached at HIT_BACK_MS (eased out), held to HIT_HOLD_MS,
 * then eased upright by HIT_MS; the cape and hat swing a beat late through the lean's lag (CAST_LAG_MS, the same
 * mechanism as the cast) and the hand and staff are thrown by the rig's `hurt` (wizardRig.ts), on the same envelope.
 * The shock ring (sprites/hit_ring.webp, the owner's purple sheet) does the old white outline's job — marking who was
 * hit — lying flat on the ground at the feet, behind the wizard, a little wider than the feet ring (HIT_RING_W body
 * units for the canvas; the ellipse is ~0.8 of it). Kept simple: only the sheet's first frames (the plain ring
 * appearing, brightening, spreading), shown by time (HIT_RING_AT, ms from the hit; not per rendered frame), the last
 * one held while it fades out (HIT_RING_FADE → HIT_RING_END) as the wizard comes upright. The sheet is grey; the ring
 * takes the shooter's staff colour (HIT_RING_COLOR, the owner's picks for this ring).
 * Times are the feel's, not the game's: the server's hit event starts it and nothing waits on it.
 */
const HIT_MS = 400;
const HIT_BACK_MS = 90;
const HIT_HOLD_MS = 170;
const HIT_LEAN = 0.22;
const HIT_RING_AT = [0, 60, 120] as const;
const HIT_RING_FADE = 200;
const HIT_RING_END = 360;
const HIT_RING_W = 130;
const HIT_RING_A = 1;
/** Ring colour per shooter's staff: arcane soft violet, fire coral orange, frost bright ice blue. */
const HIT_RING_COLOR: Record<WeaponId, number> = { wand: 0xad83f2, fire: 0xff8855, frost: 0x6dcdf0, thunder: 0xffe066, vine: 0x8fe36a, star: 0xffd23f, wind: 0xd8f3ee };
/**
 * docs/SPEC-starry-staff.md §7 the starry hit: over the painted ring, HIT_STARS little stars (HIT_STAR body units) spread out flat on
 * the ground from HIT_STAR_R0 to HIT_STAR_R1 of the ring's half-width, turning and fading, and a crescent (HIT_MOON body units) flashes
 * at the chest (HIT_MOON_UP of the wizard's height) for HIT_MOON_MS.
 */
const HIT_STARS = 12;
const HIT_STAR = 10;
const HIT_STAR_R0 = 0.3;
const HIT_STAR_R1 = 1.15;
const HIT_STAR_COLOR = 0xeee2ff;
const HIT_MOON = 34;
/** The crescent's height above the feet, as a share of the wizard's drawn height (about the chest). */
const HIT_MOON_UP = 0.35;
const HIT_MOON_MS = 220;
const HIT_MOON_COLOR = 0xd9c4ff;
/**
 * v2.28.4 death: the wizard's magic fades away and only the hat and the staff are left on the island. Times are ms from the moment
 * this view sees the player die (the server's state; nothing in the game waits on it).
 *  1. last hit (0 → DEATH_LEAN_MS): the hit's lean back is reached (from wherever the pose was), the cape and hat lag
 *     behind it as in a hit, the hand and staff sag (DEATH_DROOP_MS). The hit's ring is not played again.
 *  2. magic fades (DEATH_FADE_AT → DEATH_FADE_END): every part but the hat and the staff fades out together; DEATH_SHARD_N single
 *     shards (sprites/death_shards.webp, cut from the cast sheet) come off the body a few at a time (DEATH_SHARD_SPREAD),
 *     drift out and float up, swaying and slowly turning, shrink and fade (DEATH_SHARD_LIFE each, a little varied).
 *  3. the pieces fall (DropCfg: STAFF_DROP as the hand lets go, then HAT_DROP): each leaves the wizard exactly where it
 *     is (pivot, turn, size) and falls with gravity to the ground under the wizard, drifting (the staff forward, the
 *     hat back) and turning to its `tilt` (the staff lies down, the hat about 30° from the lean); the hat's tip trails a
 *     little. Where each lands comes from its picture (`WizardRig.dropFoot`): its lowest painted point at the final turn
 *     touches the ground (the hem's level), and on the way down no painted point goes below the ground.
 *  4. one bounce: squashed about the point touching the ground (`squash`), one small hop (`hop`, figure px) and down
 *     again; the hat's tip swings once after it.
 *  5. rest: both lie still until the player respawns (or the match view goes away). The soft shadow under the wizard
 *     follows the hat; the staff gets a long thin one of the same kind.
 */
const DEATH_LEAN_MS = 150;
const DEATH_DROOP_MS = 300;
const DEATH_FADE_AT = 150;
const DEATH_FADE_END = 450;
const DEATH_SHARD_N = 9;
const DEATH_SHARD_AT = 120;
const DEATH_SHARD_SPREAD = 260;
const DEATH_SHARD_LIFE = 850;
/**
 * Shard width (body units, each 0.7–1.1 of it), outward drift (body units per second, slowing down), how fast it
 * floats up (body units per second, reached gradually), its sideways sway (body units), and its final size.
 */
const DEATH_SHARD_W = 24;
const DEATH_SHARD_SPEED = 75;
const DEATH_SHARD_RISE = 40;
const DEATH_SHARD_SWAY = 7;
const DEATH_SHARD_END = 0.3;
/**
 * A dropped piece: drop, landing and rest times (ms), final turn (radians, figure frame, + = tipping forward), drift
 * (figure px, - = back), squash share on landing and hop (figure px).
 */
interface DropCfg {
  at: number;
  land: number;
  rest: number;
  tilt: number;
  drift: number;
  squash: number;
  hop: number;
}
/** The staff goes first (the hand lets go while it fades) and lies down forward; the hat follows, tipped over. */
const STAFF_DROP: DropCfg = { at: 300, land: 620, rest: 800, tilt: 1.0, drift: 70, squash: 0.06, hop: 8 };
const HAT_DROP: DropCfg = { at: 400, land: 750, rest: 950, tilt: 0.3, drift: -26, squash: 0.16, hop: 14 };
const DROP_SQUASH_MS = 60;
/** The hat's tip: how far it trails while falling (figure px) and its one swing after landing (ms). */
const HAT_TRAIL = 6;
const HAT_SWING_MS = 260;
/** v2.30.3: the ultimate-ready star behind the wizard: its width and its height above the feet (wizard heights). */
const ULT_STAR_W = 2.0;
const ULT_STAR_Y = 0.32;
const READY_FLASH_MS = 450;
const GHOST_HOLD_MS = 150;
/** Once it starts, the yellow trail takes this long to drain, however much there is. */
const GHOST_DRAIN_MS = 300;
const BUBBLE_H = 21;
/** The name icon's size and its gap to the name (label units). */
/** A target within this many degrees of straight above/below (measured from the vertical) does not turn the wizard. */
const FACE_VERTICAL_DEG = 5;
const FACE_VERTICAL_TAN = Math.tan((FACE_VERTICAL_DEG * Math.PI) / 180);
/** Enemy bars (typing-game style): hp bar height, rage bar height and the height of the whole frame (label units). */
const HP_H = SIZES.selfBarH;
const RAGE_H = SIZES.selfRageH;
const BARS_TOP = barsHeight(HP_H, RAGE_H) - 2;
/** Freeze countdown row above the bars: a thin bar, its height, and the room it takes (frame and a gap like the bars' included). */
const FREEZE_H = 3;
const FREEZE_ROW = FREEZE_H + 2 + 2 + 3;

/** Bubble avoidance (v2.9): flip / unflip glide time. */
const BUBBLE_MOVE_MS = 150;
/**
 * v2.28.3: the typing bubble sits beside the head, its pointer tip at the head's middle height just outside the hat
 * brim: BUBBLE_HEAD_Y is that height and BUBBLE_EDGE the brim's reach on each side (figure px, the rig's own frame:
 * -1 = behind the wizard, +1 = in front). It goes behind by default (the staff and the cast effects are in front).
 */
const BUBBLE_HEAD_Y = -165;
const BUBBLE_EDGE = { back: -128, front: 120 } as const;
/** Gap (label units) between the pointer tip and the box. */
const BUBBLE_POINTER = 6;
/**
 * docs/SPEC-rage-ready-cue.md, my own wizard only: with full rage the bubble wears a gold edge and a breathing gold glow
 * (READY_BREATH_MS; CAPS: READY_CAPS_BREATH_MS), shown empty (READY_EMPTY_W wide) while nothing is typed.
 */
const READY_BREATH_MS = 1600;
const READY_CAPS_BREATH_MS = 500;
const READY_EMPTY_W = 30;
/** docs/SPEC-tutorial-split.md §1.7: the bubble's caret — an underline one letter wide, in the cues' amber. */
const CARET_W = 10;
const CARET_INK = 0xffc94d;
const FROST_TINT_MS = 200;
/**
 * v2.30.3: frost on the clothes turns the whole wizard blue-white by how frosted it is (FrostCoat.amount: about half at
 * one stack, all at two): a tint FROST_COLD_K of the way to FROST_COLD, then washed FROST_PALE towards white.
 */
const FROST_COLD = 0xa8d8ff;
const FROST_COLD_K = 0.75;
const FROST_PALE = 0.28;
/** v2.13 channel bar (body units, just under the feet) and its shatter on a cancel. */
const CHAN_W = 44;
const CHAN_H = 6;
const CHAN_Y = 7;
const CHAN_BREAK_MS = 150;
/**
 * Room (label units) kept between the hat and the label stack. It held the frost gems until v2.30.3 (they are gone;
 * the labels keep their place).
 */
const HEAD_GAP = 22;


/**
 * Vector wizard: pointed hat, half-dome robe in the weapon colour, two eyes.
 * Static parts are drawn once (or when side / weapon changes); per frame only
 * transforms, alphas, tints and visibility change. Labels (name, HP, typing
 * bubble) are redrawn only when their values change.
 *
 * The local player's own wizard wears the same labels and bubble (v2.24) and
 * also shows status icons at its feet.
 */
export class PlayerView extends Container {
  /** Scaled holder for the figure, shield and landing ring. */
  private readonly body = new Container();
  /** v2.22.6: what stands on the island (shadow, feet ring, figure, shield) floats with it; the channel bar and labels do not. */
  private readonly floating = new Container();
  /** The shield bubble and muzzle flash float too, drawn over the channel bar. */
  private readonly floatingTop = new Container();
  /** Wizard figure (scaled / lifted during teleports). */
  readonly fig = new Container();
  /** v2.22.6: the layered painted wizard, animated in code (wizardRig.ts). */
  private readonly rig = new WizardRig('wand');
  /** The wizard in art pixels: one flippable group (the wizard faces his target). */
  private readonly art = new Container();
  private facing = 1;
  private faced = false;
  private attackT = 0;
  /** v2.28.3 cast: staff raised (0–1, eased), the charge shown, ms left of the release, the lagged lean, the effect. */
  private raise = 0;
  private charge = 0;
  /** After a release, the aim is ignored until the word is gone (the server's mirror of it clears a beat later). */
  private aimHold = false;
  private releaseT = 0;
  private leanLag = 0;
  private readonly cast = new CastFx();
  private readonly tipPt = { x: 0, y: 0 };
  private spellT = 0;
  /** v2.28.3 teleport: the effect at the origin and at the destination, and the lavender ghost left at the origin. */
  private readonly tpOut = new TeleportFx();
  private readonly tpIn = new TeleportFx();
  private readonly ghostArt = new Container();
  private ghost: WizardRig | null = null;
  /** v2.38: a thunder ultimate charging this wizard (0..1), its strike's dark silhouette, and the glowing outline (a second
   * rig, one solid colour, blurred, additive, a little larger, behind the wizard). */
  private stormK = 0;
  private stormDark = false;
  private stormGlow: WizardRig | null = null;
  private readonly stormGlowArt = new Container();
  private readonly stormColour = new ColorMatrixFilter();
  /** ms since the origin's channel ended (-1 = the origin's effect is not fading), and where the origin is (body units from here). */
  private outTail = -1;
  private outX = 0;
  private outY = 0;
  private outFacing = 1;
  /** ms into the arrival (-1 = none). */
  private inT = -1;
  /** The wizard's lift and squash / stretch when it vanished at the origin (the ghost keeps them). */
  private outLift = 0;
  private readonly outScale = { x: 1, y: 1, set(x: number, y: number) { this.x = x; this.y = y; } };
  private animT = 0;
  private spriteK = 1;
  private idlePhase = 0;
  /** Ground ring under the feet in my / enemy colour (+ soft shadow). */
  private readonly ground = new Graphics();
  /** v2.13: teleport channel progress bar (ice blue when frost stacks lengthened it). */
  private readonly chanBar = new Graphics();
  /** Enemy typing CAPS: full red glow. */
  private readonly redGlow = new Graphics();
  private readonly muzzle = new Graphics();
  /** Own shield cooldown ring + status icons at the feet. */
  private readonly feet = new Container();
  private readonly cdRing = new Graphics();
  private readonly icons = new Container();
  private readonly iconFrozen: Sprite;
  /** v2.28.5 the shield dome (scene/shieldFx.ts). */
  private readonly shieldFx = new ShieldFx();
  /** v2.30.3 frost on the clothes for one / two frost stacks (scene/frostCoat.ts), on the rig's parts. */
  private readonly frostCoat = new FrostCoat(this.rig);
  /** v2.30.3: when the rage bar filled (bars.ts). (The staff orb's glow for a ready ultimate is gone, spec logo §7.) */
  private readonly rageClock = new RageClock();
  /** v2.30.3: the star behind the waist while an ultimate is ready (ultStar.ts). */
  private readonly ultStar = new UltStar();
  /** v2.30.3: magic gathering in at the staff tip while a spell charges (chargeFx.ts). */
  private readonly chargeFx = new ChargeFx();
  private readonly landRing = new Graphics();
  /** Freeze countdown ring at the feet (everyone sees it). */
  /** Freeze countdown: a thin bar above the HP bar, shortening right to left. */
  private readonly freezeBar = new Graphics();
  /** How far the name (and the typing bubble) are pushed up to make room for the freeze row. */
  private freezeShift = 0;
  /** Frost stacks: three gems above the hat, under the typing capsule (label-scaled). */
  private readonly tags = new Container();
  private readonly nameT = new Text({
    text: '',
    style: { fontFamily: FONT_GAME, fontWeight: '700', fontSize: 20, fill: COLORS.text, stroke: { color: COLORS.textStroke, width: 4, join: 'round' } },
  });
  /** v2.18: the equipped cosmetics this view was last dressed in. */
  private outfit: Outfit = {};
  /** docs/SPEC-fx-slots.md: the worn teleport effect's art (its ghost's tint too). */
  private teleArt: TeleportArt = teleportArtOf(null);
  private lookKey = '';
  private readonly hp = new Graphics();
  /** Enemy HP number, right of its bar (v2.17). */
  private readonly hpT = new BitmapText({ text: '', style: { fontFamily: hpFont(), fontSize: 15 } });
  /** v2.39.2: a small grey tag over the name while the player is disconnected (their seat stays). English in every locale (SPEC-caps-lock-hud). */
  private readonly offlineT = new Text({
    text: 'offline',
    style: { fontFamily: FONT_GAME, fontWeight: '700', fontSize: 14, fill: COLORS.muted, stroke: { color: COLORS.textStroke, width: 4, join: 'round' } },
  });
  private readonly bubble = new Container();
  private readonly bubbleBg = new Graphics();
  private readonly bubbleT = new Text({
    text: '',
    style: { fontFamily: FONT_GAME, fontWeight: '700', fontSize: SIZES.enemyBubbleFont, fill: COLORS.text },
  });
  /** §1.10: the wrong part of my word, red, after the right part in `bubbleT`. */
  private readonly bubbleBad = new Text({
    text: '',
    style: { fontFamily: FONT_GAME, fontWeight: '700', fontSize: SIZES.enemyBubbleFont, fill: COLORS.enemy },
  });
  /** Bubble width (label units) of the current text. */
  private bubbleW = 0;
  /** v2.28.3: which side of the head the bubble is on (rig frame: -1 behind, +1 in front), and its glide between sides. */
  private bubbleRig: 1 | -1 = -1;
  /** The bubble is an ultimate's (CAPS): drawn twice the size. */
  private bubbleCaps = false;
  /** SPEC-rage-ready-cue: my bubble's gold glow (alpha animated) and whether it shows the ready look */
  private readonly readyGlow = new Graphics();
  private bubbleReady = false;
  private bubbleFrom = { x: 0, y: 0 };
  private bubblePos = { x: 0, y: 0 };
  private bubbleMoveT = BUBBLE_MOVE_MS;
  private readonly bubblePt = { x: 0, y: 0 };

  private figKey = '';
  private artK = 0;
  private hpKey = '';
  private bubbleKey = '';
  /** docs/SPEC-tutorial-split.md §1.7: the caret in my bubble (drawn with the bubble; it blinks by visibility). */
  private readonly bubbleCaret = new Graphics();
  /**
   * docs/SPEC-star-staff.md: the last word seen in the bubble (all right letters) and where its letters were (world units:
   * the middle of the text, its width, the letters' size), so the star staff's stars rise from those very letters.
   */
  private lastTyped: { text: string; at: number; x: number; y: number; w: number; size: number } | null = null;
  private caretOn = false;
  private cdKey = '';
  private freezeKey = -2;
  private freezeTotal = 1;
  private lastFrozenUntil = 0;
  private frostTint = 0;
  private whiteDur = WHITE_MS;
  /** The white flash's strength (a thaw's is a little softer than a hit's). */
  private whiteK = 1;
  private labelK = 1;
  private iconKey = '';
  private shake = 0;
  private land = 0;
  private recoil = 0;
  private recoilX = 0;
  private recoilY = 0;
  private recoilAmp = 6;
  private muzzleT = 0;
  private muzzleScale = 1;
  private whiteT = 0;
  /** v2.28.4: ms left of the hit reaction (body) and ms since the shock ring started (-1 = none). */
  private hitT = 0;
  private hitRingT = -1;
  private readonly hitRing = new FrameLoop(art().hitRing, HIT_RING_REF.ring, 1);
  /** docs/SPEC-starry-staff.md: the starry hit (the shooter's staff skin), over the ring; null style: none. */
  private hitStyle: SkinFxStyle | null = null;
  private readonly hitStars = new Container();
  private readonly hitMoon = new Sprite(crescentTexture());
  /**
   * v2.28.4 death: ms since this view saw the player die (-1 = alive); whether it has seen them alive (a player
   * already dead when the view is made shows nothing); the lean when it started; the hat where it left the head and
   * the point of it that touches the ground; the drifting shards.
   */
  private dieT = -1;
  private seenAlive = false;
  private lastLean = 0;
  private dieLean = 0;
  private readonly drop: Record<DropPart, { from: DropPlace | null; foot: { x: number; y: number }; at: DropPlace }> = {
    hat: { from: null, foot: { x: 0, y: 0 }, at: { x: 0, y: 0, rot: 0, sx: 1, sy: 1 } },
    staff: { from: null, foot: { x: 0, y: 0 }, at: { x: 0, y: 0, rot: 0, sx: 1, sy: 1 } },
  };
  /** v2.28.4: the soft shadow under the dropped staff (long and thin, like the wizard's). */
  private readonly staffShadow = new Graphics();
  private readonly shardLayer = new Container();
  private readonly shards: { s: Sprite; x: number; y: number; vx: number; vy: number; delay: number; life: number; size: number; spin: number; rot: number; phase: number }[] = [];
  private readyFlash = 0;
  private wasCd = false;
  private ghostHp = PLAYER_MAX_HP;
  private ghostHold = 0;
  private ghostDrain = 0;
  private lastHp = PLAYER_MAX_HP;
  /** Last drawn channel progress / length (for the shatter on a cancel). */
  private chanK = 0;
  private chanTotal = TELEPORT_DELAY_MS;
  private chanBreak = 0;
  private chanBreakK = 0;
  private chanBreakTotal = TELEPORT_DELAY_MS;
  /** Set by the scene: last frame's frozen state (to shatter on thaw). */
  wasFrozen = false;
  /**
   * v2.23.6 the ice block over the wizard while frozen (FROST_FX.block): its own layer above the wizard's art, from the
   * owner's sheet; ms since it started forming (-1 = none) and since it started breaking (-1 = not breaking).
   */
  private readonly iceBlock = new FrameLoop(art().frost.block, 1, 1);
  private iceAge = -1;
  private iceBreak = -1;
  wasAlive = true;

  /**
   * How flat the rings on the ground under it look (ry / rx: the feet ring, the landing ring, the stun's stars): an island's
   * GROUND_S in a match; the dungeon passes its circles' slant so the feet ring lies like the circle it stands on.
   */
  private readonly groundS: number;

  constructor(opts: { groundS?: number } = {}) {
    super();
    this.groundS = opts.groundS ?? GROUND_S;
    this.rig.scale.set(RIG_K);
    this.art.addChild(this.rig);
    this.chanBar.visible = false;

    for (let i = 4; i >= 1; i--) this.redGlow.circle(0, -18, 16 + i * 5).fill({ color: COLORS.enemy, alpha: 0.12 });
    this.redGlow.visible = false;

    this.muzzle.circle(0, 0, 9).fill({ color: COLORS.white, alpha: 1 });
    this.muzzle.visible = false;

    // Feet: the frozen icon (a burning island needs none: the island itself burns, and the vignette turns orange);
    // the frost sheet's largest loose crystal (was the pixel icons.png gem)
    this.iconFrozen = new Sprite(art().frost.chip[3]!);
    this.iconFrozen.anchor.set(0.5);
    this.icons.addChild(this.iconFrozen);
    this.icons.y = 14;

    this.landRing.circle(0, 0, 20).stroke({ width: 3, color: COLORS.white, alpha: 1 });
    this.landRing.scale.y = this.groundS;
    this.landRing.visible = false;
    this.hitRing.visible = false;
    for (let i = 0; i < HIT_STARS; i++) {
      const st = new Sprite(starTexture());
      st.anchor.set(0.5);
      st.blendMode = 'add';
      st.tint = HIT_STAR_COLOR;
      this.hitStars.addChild(st);
    }
    this.hitMoon.anchor.set(0.5);
    this.hitMoon.blendMode = 'add';
    this.hitMoon.tint = HIT_MOON_COLOR;
    this.hitStars.addChild(this.hitMoon);
    this.hitStars.visible = false;
    this.staffShadow.ellipse(0, FIG_Y - 2, 22, 4).fill({ color: COLORS.shadow, alpha: 0.4 });
    this.staffShadow.visible = false;

    this.stormGlowArt.visible = false;
    this.fig.addChild(this.redGlow, this.stormGlowArt, this.art);
    this.layoutArt();
    // Label stack, bottom-up from the hat: HP bar, name, typing bubble.
    this.nameT.anchor.set(0.5, 1);
    // Label stack, bottom-up from the hat: the bars (hp + rage in a frame), the name, the typing bubble.
    this.nameT.y = -BARS_TOP - 4;
    this.hpT.anchor.set(0, 0.5);
    this.hpT.y = -BARS_TOP + HP_H / 2; // level with the HP bar
    this.bubbleT.anchor.set(0.5, 0.5);
    this.bubbleBad.anchor.set(0.5, 0.5);
    this.bubbleBad.visible = false;
    this.bubble.addChild(this.readyGlow, this.bubbleBg, this.bubbleT, this.bubbleBad, this.bubbleCaret);
    this.offlineT.anchor.set(0.5, 1);
    this.offlineT.visible = false;
    this.tags.addChild(this.hp, this.hpT, this.freezeBar, this.nameT, this.offlineT);

    this.feet.addChild(this.icons);
    this.body.scale.set(BODY);
    // The channel bar sits over the frozen block / freeze ring so a cancel's break reads.
    this.iceBlock.visible = false;
    this.iceBlock.y = FIG_Y; // v2.28.3: stands on the wizard's feet, which sit FIG_Y lower
    // v2.28.3 teleport layers: ground ring and back swirl under the wizard (and the ghost), front swirl and pieces over it.
    this.floating.addChild(this.ground, this.staffShadow, this.cdRing, this.landRing, this.tpOut.back, this.tpIn.back, this.hitRing, this.hitStars, this.ultStar, this.ghostArt, this.fig, this.tpOut.front, this.tpIn.front, this.cast.front, this.chargeFx, this.shardLayer, this.iceBlock);
    this.floatingTop.addChild(this.shieldFx, this.muzzle);
    this.body.addChild(this.floating, this.feet, this.chanBar, this.floatingTop);
    // v2.28.3: the typing bubble beside the head, over everything of this wizard.
    this.addChild(this.body, this.tags, this.bubble);
  }

  /** Re-scale the sprites when the pixel scale changes (window resize). */
  private layoutArt(): void {
    const k = px(WIZ_PX);
    if (k === this.artK) return;
    this.artK = k;
    const sp = k / BODY;
    this.spriteK = sp;
    this.art.scale.set(sp * this.facing, sp);
    const h = wizH();
    const ik = px(1.2) / BODY;
    this.iconFrozen.scale.set((FROZEN_ICON_PX * ik) / this.iconFrozen.texture.height);
    // v2.28.5 shield dome: its base on the ground at the feet, its top a little over the hat.
    this.shieldFx.size(h * SHIELD_DOME_H);
    this.ultStar.size(h * ULT_STAR_W);
    this.shieldFx.y = FIG_Y + 1 - h * SHIELD_DOME_LIFT;
    this.redGlow.clear();
    for (let i = 4; i >= 1; i--) this.redGlow.circle(0, -h * 0.45, h * 0.4 + i * 5).fill({ color: COLORS.enemy, alpha: 0.12 });
    this.placeLabels();
  }

  /** The label stack (or my capsule) goes HEAD_GAP above the hat. */
  private placeLabels(): void {
    // v2.28.3: LABEL_DROP lower than the hat's tip (the hat grew and the wizard stands lower).
    const top = -WIZARD_H * px(WIZ_PX) - 2 + LABEL_DROP;
    this.tags.y = top - 2 - HEAD_GAP * this.labelK;
  }

  private drawFigure(weapon: WeaponId, id: string): void {
    // The weapon's staff (v2.25.1: the robe and hat keep the art's colours); each wizard breathes and blinks on its own beat.
    this.rig.setWeapon(weapon);
    // its staff's effect sheets, if nobody has used that staff yet this session (assets/load.ts loadWeaponFx)
    void loadWeaponFx([weapon]);
    this.idlePhase = (hash(id) % 628) / 100;
    const g = this.ground.clear();
    // Just the soft shadow; no side-coloured rings. v2.28.3: centred 2 body units above the wizard's feet, under the
    // robe's hem, 1.2× the old 15 × 5.
    g.ellipse(0, FIG_Y - 2, 18, 6).fill({ color: COLORS.shadow, alpha: 0.45 });
  }

  /**
   * Counter-scale for labels so they stay readable when the world is scaled down. `tagK` scales the stack over the hat
   * (name and bars) alone; the dungeon draws smaller bars and leaves the typing bubble at `k`.
   */
  setLabelScale(k: number, tagK = k): void {
    this.labelK = k;
    this.tags.scale.set(tagK);
    this.placeLabels();
  }

  /**
   * docs/SPEC-mobile-playable.md §1.4 (phone): how far the name and the bars reach left / right of the wizard's x (world
   * units, before `setTagShift`): the name is centred, the bars too, with the hp number right of them.
   */
  tagReach(): { l: number; r: number } {
    const bar = SIZES.selfBarW / 2 + 2;
    const name = this.nameT.width / 2;
    return { l: Math.max(name, bar) * this.labelK, r: Math.max(name, bar + 6 + this.hpT.width) * this.labelK };
  }

  /** §1.4 (phone): move the name and the bars sideways by `dx` world units (kept inside the stage). */
  setTagShift(dx: number): void {
    if (this.tags.x !== dx) this.tags.x = dx;
  }

  /**
   * docs/SPEC-mobile-playable.md §1.4: world units from an island's centre up to the top of the label stack of a wizard
   * standing on it (name and bars over the hat, the freeze row included) at label scale `k` — what the phone's stage keeps
   * free over the highest island.
   */
  static headroom(k: number): number {
    const tagsY = -WIZARD_H * px(WIZ_PX) - 2 + LABEL_DROP - 2 - HEAD_GAP * k;
    return -(SIZES.wizardFeetY + tagsY) + (50 + FREEZE_ROW) * k;
  }

  /** World y my own hints hang from (HEAD_GAP above the hat). */
  get capsuleY(): number {
    return this.headY - 2 - HEAD_GAP * this.labelK;
  }

  /** A frost stack landed: the wizard goes blue for a moment. */
  frostGain(): void {
    this.frostTint = FROST_TINT_MS;
  }

  /** v2.28.5: the one-hit shield blocked a shot coming from `side` (+1 right, -1 left): the dome breaks (once). */
  shieldBlock(side: number): void {
    if (this.dieT < 0) this.shieldFx.block(side);
  }

  /** v2.28.3: the bubble's pointer tip beside the head on a side (rig frame), in this view's coordinates. */
  private bubbleTip(rigSide: 1 | -1, out: { x: number; y: number }): { x: number; y: number } {
    out.x = rigSide < 0 ? BUBBLE_EDGE.back : BUBBLE_EDGE.front;
    out.y = BUBBLE_HEAD_Y;
    return this.toLocal(this.rig.toGlobal(out, undefined, false), undefined, out);
  }

  /** World side (±1) a rig side lands on with the current facing. */
  private worldSide(rigSide: 1 | -1): number {
    return rigSide * this.facing;
  }

  /** World rect of the typing bubble beside the head on a side (rig frame: -1 behind, +1 in front); null = no bubble. */
  bubbleRect(rigSide: 1 | -1): { x0: number; y0: number; x1: number; y1: number } | null {
    if (!this.bubble.visible || !this.visible) return null;
    const sc = this.bubble.scale.y;
    const tip = this.bubbleTip(rigSide, { x: 0, y: 0 });
    const dir = this.worldSide(rigSide);
    const near = this.x + tip.x + dir * BUBBLE_POINTER * sc;
    const far = near + dir * this.bubbleW * sc;
    const cy = this.y + tip.y;
    return { x0: Math.min(near, far), y0: cy - (BUBBLE_H / 2) * sc, x1: Math.max(near, far), y1: cy + (BUBBLE_H / 2) * sc };
  }

  /**
   * v2.34.5 /tutorial: the middle of the HP bar, the rage bar, or the typing bubble (where it is or would be: a few
   * letters into the box beside the head), in global (stage) coordinates.
   */
  anchorPoint(kind: 'hp' | 'hpLeft' | 'rage' | 'bubble'): { x: number; y: number } {
    if (kind === 'hp') return this.hp.toGlobal({ x: 0, y: HP_H / 2 });
    // docs/SPEC-pve-flawless.md §4: the HP bar's left end (the dungeon's gem sits just outside it)
    if (kind === 'hpLeft') return this.hp.toGlobal({ x: -SIZES.selfBarW / 2, y: HP_H / 2 });
    if (kind === 'rage') return this.hp.toGlobal({ x: 0, y: rageBarY(HP_H) + RAGE_H / 2 });
    const tip = this.bubbleTip(this.bubbleRig, { x: 0, y: 0 });
    return this.toGlobal({ x: tip.x + this.worldSide(this.bubbleRig) * (BUBBLE_POINTER + 18) * this.labelK, y: tip.y });
  }

  /** v2.28.3 avoidance: put the bubble behind the head (default) or in front of it. Glides 150 ms. */
  setBubbleSide(rigSide: 1 | -1): void {
    if (rigSide === this.bubbleRig) return;
    this.bubbleRig = rigSide;
    this.bubbleFrom = { ...this.bubblePos };
    this.bubbleMoveT = 0;
  }

  /**
   * docs/SPEC-star-staff.md: where the letters of `word` stood in my bubble when I last showed it (within `withinMs` of
   * `now`; any case), one world point per letter and their size; null when the bubble did not show that word.
   */
  typedLetters(word: string, now: number, withinMs = 800): { pts: { x: number; y: number }[]; size: number } | null {
    const l = this.lastTyped;
    if (!l || now - l.at > withinMs || l.text.toLowerCase() !== word.toLowerCase()) return null;
    const n = l.text.length;
    const pts = [...l.text].map((_, i) => ({ x: l.x - l.w / 2 + ((i + 0.5) * l.w) / n, y: l.y }));
    return { pts, size: l.size };
  }

  /** World-space y of the top of the label stack (for floating text). */
  get labelTop(): number {
    return this.y + this.tags.y - 50 * this.tags.scale.y;
  }

  /** v2.38: how far the wizard is drawn below `y` right now as it bobs with its island (world units). */
  get bobY(): number {
    return this.floating.y * BODY;
  }

  /** World-space y of the top of the hat (follows the teleport lift). */
  get headY(): number {
    return this.y + (this.fig.y - wizH() * this.fig.scale.y) * BODY;
  }

  /** Damage taken by a typo: shake for a moment. */
  stun(): void {
    this.shake = SHAKE_MS;
  }

  /**
   * Respawn: grow from small with an expanding ring. v2.28.3 teleport: pass the old spot relative to the new one
   * (world units) — the arrival effect plays here and the origin's effect and ghost finish over there.
   */
  landed(fromDx?: number, fromDy?: number): void {
    if (fromDx === undefined || fromDy === undefined) {
      this.land = LAND_MS;
      return;
    }
    // v2.28.3 teleport: the arrival plays here; the origin's effect and ghost stay where the wizard stood.
    this.inT = 0;
    // body units: the offset is in the parent's, and the body sits inside this view's own scale (1 in a duel; the
    // dungeon draws the wizard ACTOR_K big — without it the ghost and the departure stood that much too far away)
    const out = departureOffset(fromDx, fromDy, this.scale.x, this.scale.y);
    this.outX = out.x;
    this.outY = out.y;
    if (this.outTail < 0) this.outTail = 0;
  }

  /** v2.28.3: a spell went off (shield): the hand raises the staff. */
  castSpell(): void {
    this.spellT = SPELL_MS;
    // v2.28.3: the shield is a cast too — the tip releases (star, scattering shards) while the staff stays up.
    this.releaseT = CAST_RELEASE_MS;
    this.aimHold = true;
  }

  /** Own projectile left: kick back away from (dx, dy) and flash the muzzle. */
  fire(dx: number, dy: number, weapon: WeaponId, ult: boolean): void {
    const d = Math.hypot(dx, dy) || 1;
    this.recoilX = -dx / d;
    this.recoilY = -dy / d;
    this.recoilAmp = ult ? 12 : 6;
    this.recoil = RECOIL_MS;
    this.muzzle.tint = WEAPON_COLOR[weapon];
    this.muzzle.position.set((dx / d) * 18, -wizH() * 0.45 + (dy / d) * 12);
    this.muzzleScale = ult ? 2 : 1;
    // v2.28.3: a staff with painted cast effects bursts its star at the tip instead of the plain muzzle flash.
    this.muzzleT = hasCastArt(weapon) ? 0 : MUZZLE_MS;
    this.attackT = ATTACK_MS;
    this.releaseT = CAST_RELEASE_MS;
    this.aimHold = true;
    this.turnToward(dx, dy);
  }

  /** Turn towards a target at (dx, dy); one within FACE_VERTICAL_DEG of straight up or down leaves the facing as it is. */
  turnToward(dx: number, dy: number): void {
    if (Math.abs(dx) > Math.abs(dy) * FACE_VERTICAL_TAN) this.setFacing(dx < 0 ? -1 : 1);
  }

  /** Turn to face a side (the island being typed at, or the target just shot at). */
  setFacing(dir: 1 | -1): void {
    if (this.dieT >= 0) return; // v2.28.4: the dying wizard and its hat keep the way they faced
    this.facing = dir;
    this.faced = true;
  }

  /** Until the first turn, face the middle of the sea. */
  faceDefault(dir: 1 | -1): void {
    if (!this.faced && this.dieT < 0) this.facing = dir;
  }

  /** v2.28.4: the shock ring's frames by time since the hit, flat on the ground at the feet; hidden when done. */
  private updateHitRing(dt: number, alpha: number): void {
    if (this.hitRingT < 0) return;
    this.hitRingT += dt;
    if (this.hitRingT >= HIT_RING_END) {
      this.hitRingT = -1;
      this.hitRing.visible = false;
      this.hitStars.visible = false;
      return;
    }
    let f = 0;
    while (f < HIT_RING_AT.length - 1 && this.hitRingT >= HIT_RING_AT[f + 1]!) f++;
    const fade = 1 - smoothstep(clamp01((this.hitRingT - HIT_RING_FADE) / (HIT_RING_END - HIT_RING_FADE)));
    const k = HIT_RING_W / HIT_RING_REF.ring;
    this.hitRing.show(f);
    this.hitRing.scale.set(k * this.facing, k);
    this.hitRing.position.set(0, ENEMY_FEET_RING.y);
    this.hitRing.alpha = HIT_RING_A * alpha * fade;
    this.hitRing.visible = true;
    // docs/SPEC-starry-staff.md: the starry hit — little stars spreading out on the ground, a crescent flash at the chest
    this.hitStars.visible = this.hitStyle === 'stars';
    if (!this.hitStars.visible) return;
    const u = this.hitRingT / HIT_RING_END;
    const out = 1 - (1 - u) * (1 - u);
    const half = HIT_RING_W / 2;
    for (let i = 0; i < HIT_STARS; i++) {
      const st = this.hitStars.children[i] as Sprite;
      const a = (i / HIT_STARS) * Math.PI * 2;
      const r = half * (HIT_STAR_R0 + (HIT_STAR_R1 - HIT_STAR_R0) * out) * (i % 2 ? 0.88 : 1);
      st.position.set(Math.cos(a) * r, ENEMY_FEET_RING.y + Math.sin(a) * r * this.groundS);
      st.rotation = u * 2.5 + i;
      st.scale.set((HIT_STAR * (1 - 0.35 * u)) / 64);
      st.alpha = alpha * (1 - u * u);
    }
    const m = Math.min(1, this.hitRingT / HIT_MOON_MS);
    this.hitMoon.visible = m < 1;
    this.hitMoon.position.set(0, -WIZARD_H * this.spriteK * HIT_MOON_UP);
    this.hitMoon.scale.set(((HIT_MOON * (0.8 + 0.4 * m)) / 128) * this.facing, (HIT_MOON * (0.8 + 0.4 * m)) / 128);
    this.hitMoon.alpha = alpha * Math.sin(m * Math.PI);
  }

  /** Took a hit: white flash, the lean back (v2.28.4) and the shock ring in the shooter's staff colour (`by`). */
  /** The ice came off: one white flash of the whole wizard. */
  /** v2.28.4: the death starts: everything but the figure (labels, rings, effects) goes; the figure keeps its pose. */
  private startDeath(): void {
    this.dieT = 0;
    this.dieLean = this.lastLean;
    this.drop.hat.from = this.drop.staff.from = null;
    for (const o of [this.tags, this.bubble, this.feet, this.chanBar, this.floatingTop, this.iceBlock, this.redGlow, this.ghostArt, this.landRing, this.cdRing]) o.visible = false;
    this.cast.hide();
    this.tpOut.hide();
    this.tpIn.hide();
    this.shieldFx.clear();
    this.frostCoat.clear();
    this.ultStar.clear();
    this.chargeFx.clear();
    this.outTail = -1;
    this.inT = -1;
    this.fig.scale.set(1);
    this.fig.position.set(0, FIG_Y);
    this.fig.alpha = 1;
    this.rig.tint = 0xffffff;
    const tex = art().deathShards;
    while (this.shards.length < DEATH_SHARD_N) {
      const sp = new Sprite(tex[this.shards.length % tex.length]!);
      sp.anchor.set(0.5);
      this.shardLayer.addChild(sp);
      this.shards.push({ s: sp, x: 0, y: 0, vx: 0, vy: 0, delay: 0, life: 0, size: 1, spin: 0, rot: 0, phase: 0 });
    }
    // The shards start all over the body (figure px: robe, chest, head), each heading out from its middle, in a
    // shuffled order so they come off here and there rather than round in a circle.
    const order = [...Array(DEATH_SHARD_N).keys()].sort(() => Math.random() - 0.5);
    for (let i = 0; i < DEATH_SHARD_N; i++) {
      const sh = this.shards[i]!;
      const a = -Math.PI / 2 + ((i + 0.5) / DEATH_SHARD_N - 0.5) * Math.PI * 1.9 + (Math.random() - 0.5) * 0.35;
      const r = 0.55 + Math.random() * 0.45;
      const at = this.shardLayer.toLocal({ x: Math.cos(a) * 75 * r * RIG_K, y: (-100 + Math.sin(a) * 65 * r) * RIG_K }, this.art);
      sh.x = at.x;
      sh.y = at.y;
      const sp = DEATH_SHARD_SPEED * (0.7 + Math.random() * 0.6);
      sh.vx = Math.cos(a) * sp;
      sh.vy = Math.sin(a) * sp * 0.5;
      sh.delay = DEATH_SHARD_AT + (order[i]! / (DEATH_SHARD_N - 1)) * DEATH_SHARD_SPREAD;
      sh.life = DEATH_SHARD_LIFE * (0.8 + Math.random() * 0.4);
      sh.size = 0.7 + Math.random() * 0.4;
      sh.rot = Math.random() * Math.PI * 2;
      sh.spin = (Math.random() - 0.5) * 1.6;
      sh.phase = Math.random() * Math.PI * 2;
      sh.s.visible = false;
    }
    this.shardLayer.visible = true;
  }

  /** v2.28.4: back to normal (respawn): the whole figure, the hat on the head, the labels; no action carried over. */
  private endDeath(): void {
    this.dieT = -1;
    this.frostCoat.clear();
    this.drop.hat.from = this.drop.staff.from = null;
    this.rig.drops.hat = this.rig.drops.staff = null;
    this.staffShadow.visible = false;
    this.rig.bodyAlpha = 1;
    this.shardLayer.visible = false;
    this.ground.position.set(0, 0);
    this.ground.scale.set(1);
    this.leanLag = 0;
    this.hitT = 0;
    this.raise = 0;
    this.charge = 0;
    this.attackT = 0;
    this.spellT = 0;
    this.releaseT = 0;
    for (const o of [this.tags, this.feet, this.floatingTop, this.cdRing]) o.visible = true;
  }

  /** v2.28.4: one frame of the death (see DEATH_* / HAT_*), by time. */
  private updateDeath(dt: number, bob: number): void {
    this.floating.y = bob / BODY;
    const t = (this.dieT += dt);
    this.animT += dt;
    // Whatever was under way (a swing, the staff coming down, the hit's white flash and ring) just runs out.
    this.attackT = Math.max(0, this.attackT - dt);
    this.raise = Math.max(0, this.raise - dt / CAST_DOWN_MS);
    if (this.whiteT > 0) {
      this.whiteT = Math.max(0, this.whiteT - dt);
      this.rig.white(Math.min(1, (this.whiteT / this.whiteDur) * 1.4));
    } else this.rig.white(0);
    this.updateHitRing(dt, 1);

    // 1. The lean back of a hit, from wherever it was; the cape and hat lag behind it.
    const lean = this.dieLean + (-HIT_LEAN - this.dieLean) * (1 - (1 - clamp01(t / DEATH_LEAN_MS)) ** 3);
    this.leanLag += (lean - this.leanLag) * Math.min(1, dt / CAST_LAG_MS);
    // 2. Every part but the hat fades.
    this.rig.bodyAlpha = 1 - smoothstep(clamp01((t - DEATH_FADE_AT) / (DEATH_FADE_END - DEATH_FADE_AT)));

    // 3–5. The staff, then the hat: in place until they drop, then fall, bounce once and lie still.
    const staffX = this.dropPiece('staff', STAFF_DROP, t);
    if (staffX !== null) {
      const d = this.drop.staff.at;
      const g = this.floating.toLocal({ x: staffX * RIG_K, y: 0 }, this.art);
      this.staffShadow.position.x = g.x;
      // Darker as it nears the ground: the grip's height over it (figure px) tells.
      this.staffShadow.alpha = 1 - clamp01(-d.y / 120);
      this.staffShadow.visible = true;
    }
    let sway = 1;
    let flop = 0;
    const hatX = this.dropPiece('hat', HAT_DROP, t);
    if (hatX !== null) {
      // The tip: idle sway dies out on the way down, it trails a little, and swings once after landing.
      const u = clamp01((t - HAT_DROP.at) / (HAT_DROP.land - HAT_DROP.at));
      sway = 1 - smoothstep(u);
      if (t < HAT_DROP.land) flop = HAT_TRAIL * smoothstep(u);
      else {
        const k = clamp01((t - HAT_DROP.land) / HAT_SWING_MS);
        flop = HAT_TRAIL * (1 - k) * Math.cos(k * Math.PI * 2.5);
      }
      // The wizard's soft shadow moves under the hat, a little narrower.
      const g = this.floating.toLocal({ x: hatX * RIG_K, y: 0 }, this.art);
      this.ground.position.set(g.x, 0);
      this.ground.scale.set(0.8, 1);
    }
    this.rig.update({
      t: this.animT,
      phase: this.idlePhase,
      hurt: 0,
      cast: CAST_RAISE * smoothstep(this.raise),
      attack: this.attackT > 0 ? 1 - this.attackT / ATTACK_MS : 0,
      lean,
      capeKick: 1.6 * (this.leanLag - lean),
      hatKick: this.drop.hat.from ? 0 : 0.5 * (this.leanLag - lean),
      droop: smoothstep(clamp01(t / DEATH_DROOP_MS)),
      hatSway: sway,
      hatFlop: flop,
    });
    this.art.scale.set(this.spriteK * this.facing, this.spriteK);

    // The shards drift out (slowing), float up (more and more), sway and turn slowly, shrink and fade away.
    const k0 = DEATH_SHARD_W / DEATH_SHARDS_REF.shard;
    for (const sh of this.shards) {
      const age = t - sh.delay;
      if (age < 0 || age >= sh.life) {
        sh.s.visible = false;
        continue;
      }
      const u = age / sh.life;
      const sec = age / 1000;
      const out = sec * (1 - 0.45 * u); // the push out slows down
      const up = DEATH_SHARD_RISE * sec * u; // the float up picks up
      sh.s.visible = true;
      sh.s.position.set(sh.x + sh.vx * out + DEATH_SHARD_SWAY * Math.sin(sh.phase + sec * 7) * u, sh.y + sh.vy * out - up);
      sh.s.rotation = sh.rot + sh.spin * sec;
      sh.s.scale.set(k0 * sh.size * (1 - (1 - DEATH_SHARD_END) * smoothstep(u)));
      sh.s.alpha = smoothstep(clamp01(age / 90)) * (1 - smoothstep(clamp01((u - 0.3) / 0.7)));
    }
  }

  /**
   * v2.28.4 death: one dropped piece at `t` ms (see DropCfg): nothing before `cfg.at`; then it falls from where it
   * was, bounces once and rests. Sets the rig's drop and returns the x (figure px) of the middle of its paint on the
   * ground, for its shadow; null before it drops.
   */
  private dropPiece(part: DropPart, cfg: DropCfg, t: number): number | null {
    if (t < cfg.at) return null;
    const st = this.drop[part];
    if (!st.from) {
      st.from = this.rig.dropNow(part);
      const f = this.rig.dropFoot(part, cfg.tilt);
      st.foot = { x: f.x, y: f.y };
    }
    const h0 = st.from;
    const foot = st.foot;
    // The foot point where the piece left the wizard (it moves with the piece), and where it ends on the ground.
    const c0 = Math.cos(h0.rot);
    const s0 = Math.sin(h0.rot);
    const gx0 = h0.x + foot.x * h0.sx * c0 - foot.y * h0.sy * s0;
    const gy0 = h0.y + foot.x * h0.sx * s0 + foot.y * h0.sy * c0;
    let gx = gx0 + cfg.drift;
    let gy = 0;
    let rot = cfg.tilt;
    let sx = 1;
    let sy = 1;
    if (t < cfg.land) {
      const u = (t - cfg.at) / (cfg.land - cfg.at);
      gx = gx0 + cfg.drift * (1 - (1 - u) ** 2);
      gy = gy0 * (1 - u * u); // falling: slow at first, fastest at the ground
      rot = h0.rot + (cfg.tilt - h0.rot) * smoothstep(u);
      sx = h0.sx + (1 - h0.sx) * u;
      sy = h0.sy + (1 - h0.sy) * u;
    } else if (t < cfg.rest) {
      const k = t - cfg.land;
      if (k < DROP_SQUASH_MS) {
        // Squashed about the point on the ground, then back.
        const q = Math.sin((k / DROP_SQUASH_MS) * Math.PI);
        sy = 1 - cfg.squash * q;
        sx = 1 + cfg.squash * 0.5 * q;
      } else {
        // One small hop, a little turn with it, and down.
        const u = (k - DROP_SQUASH_MS) / (cfg.rest - cfg.land - DROP_SQUASH_MS);
        gy = -cfg.hop * Math.sin(u * Math.PI);
        rot = cfg.tilt - 0.06 * Math.sin(u * Math.PI);
      }
    }
    // The pivot: the foot point's place minus the foot's offset, turned and scaled.
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    const at = st.at;
    at.x = gx - (foot.x * sx * c - foot.y * sy * s);
    at.y = gy - (foot.x * sx * s + foot.y * sy * c);
    at.rot = rot;
    at.sx = sx;
    at.sy = sy;
    // Never through the island: while it turns on the way down, another point of it may be lowest.
    const below = at.y + this.rig.dropFoot(part, rot, sx, sy).low;
    if (below > 0) at.y -= below;
    this.rig.drops[part] = at;
    const m = this.rig.dropMiddle(part);
    return at.x + m.x * sx * c - m.y * sy * s;
  }

  thawFlash(): void {
    this.whiteDur = THAW_WHITE_MS;
    this.whiteT = THAW_WHITE_MS;
    this.whiteK = 0.85;
  }

  /** `whiteMs`: a longer white flash for a heavier blow (docs/SPEC-pve-stage2.md §6, the greathorn's charge); WHITE_MS by default. */
  hurt(by?: WeaponId, style?: SkinFxStyle, whiteMs = WHITE_MS): void {
    if (this.dieT >= 0) return; // dying: no more actions
    this.hitRing.tint = by ? HIT_RING_COLOR[by] : COLORS.white;
    // docs/SPEC-starry-staff.md: the shooter's staff skin's hit
    this.hitStyle = style ?? null;
    this.whiteDur = whiteMs;
    this.whiteT = whiteMs;
    this.whiteK = 1;
    this.hitT = HIT_MS;
    this.hitRingT = 0;
  }

  update(f: PlayerFrame): void {
    const { p, now, dt } = f;
    this.layoutArt();
    // Frozen: everything on the body stops at once (idle motion, cast, squash, recoil, shake, flashes) in a neutral pose.
    const frozenNow = now < p.frozenUntil;
    const mdt = frozenNow ? 0 : dt;
    if (frozenNow) {
      this.hitT = 0;
      this.shake = 0;
      this.recoil = 0;
      this.attackT = 0;
      this.spellT = 0;
      this.muzzleT = 0;
      this.whiteT = 0;
      this.releaseT = 0;
    }
    // v2.18: equipped cosmetics (fixed for the match) dress the wizard.
    const lookKey = JSON.stringify(p.cosmetics ?? null);
    if (lookKey !== this.lookKey) {
      this.lookKey = lookKey;
      // docs/SPEC-outfit-art.md: the outfit worn (the teleport ghost and the storm outline wear it too)
      this.outfit = outfitOf(p.cosmetics);
      this.rig.setOutfit(this.outfit);
      this.ghost?.setOutfit(this.outfit);
      this.stormGlow?.setOutfit(this.outfit);
      // docs/SPEC-fx-slots.md: the teleport and shield effects worn (older servers send neither: the defaults)
      this.teleArt = teleportArtOf(p.cosmetics?.teleport);
      this.tpOut.dress(this.teleArt);
      this.tpIn.dress(this.teleArt);
      this.shieldFx.dress(shieldArtOf(p.cosmetics?.shield));
      if (this.ghost) this.ghost.tint = this.teleArt.ghostTint;
      this.figKey = '';
    }
    const key = `${p.weapon}|${f.isSelf}|${p.id}`;
    if (key !== this.figKey) {
      this.figKey = key;
      this.drawFigure(p.weapon, p.id);
      // my name is green, an enemy's red
      this.nameT.style.fill = f.isSelf ? COLORS.self : COLORS.enemy;
      // Everyone, me included, wears the same stack above the hat: frost gems, bars, name.
      this.tags.visible = true;
      // Feet: the shield cooldown ring and freeze countdown are shown for everyone;
      // status icons stay on my own wizard only.
      this.feet.visible = true;
      this.icons.visible = f.isSelf;
      this.cdKey = '';
    }
    if (this.nameT.text !== p.nick) this.nameT.text = p.nick;
    this.offlineT.visible = !!p.offline;
    if (p.offline) this.offlineT.y = this.nameT.y - this.nameT.height + 2;
    if (!p.alive) {
      // v2.28.4: the death animation, once, from the pose it was in; nothing else plays on the body after it starts.
      if (this.dieT < 0 && this.seenAlive) this.startDeath();
      this.visible = this.dieT >= 0;
      if (this.dieT >= 0) this.updateDeath(dt, f.bob ?? 0);
      return;
    }
    if (this.dieT >= 0) this.endDeath();
    this.seenAlive = true;
    this.visible = true;
    this.floating.y = this.floatingTop.y = (f.bob ?? 0) / BODY;

    // HP bar under the name, with a yellow trail of the lost HP: it waits, then drains at a steady rate. A hit
    // while it is already waiting or draining just adds to it — the wait does not start over.
    if (p.hp < this.lastHp) {
      const idle = this.ghostHp <= this.lastHp;
      this.ghostHp = Math.max(this.ghostHp, this.lastHp);
      if (idle) this.ghostHold = GHOST_HOLD_MS;
    }
    this.lastHp = p.hp;
    if (this.ghostHold > 0) this.ghostHold = Math.max(0, this.ghostHold - dt);
    else if (this.ghostHp > p.hp) {
      // Fixed time, not fixed speed: the remaining gap closes in what is left of GHOST_DRAIN_MS (a hit mid-drain only speeds it up).
      if (this.ghostDrain <= 0) this.ghostDrain = GHOST_DRAIN_MS;
      this.ghostHp -= (this.ghostHp - p.hp) * Math.min(1, dt / this.ghostDrain);
      this.ghostDrain = Math.max(1, this.ghostDrain - dt);
      if (this.ghostHp - p.hp < 0.05) this.ghostHp = p.hp;
    }
    if (this.ghostHp <= p.hp) {
      this.ghostHp = p.hp;
      this.ghostDrain = 0;
    }
    {
      const full = p.rage >= RAGE_MAX;
      // docs/SPEC-tutorial-headline.md §24: the full bar's flare and breathing run on the wall clock, so they keep going
      // while the tutorial's game clock is stopped (it stops the moment the bar fills)
      const wall = performance.now();
      const fullFor = this.rageClock.update(full, wall);
      const hk = `${p.hp}|${Math.round(this.ghostHp)}|${Math.round(p.rage * 2)}|${full ? Math.floor(wall / 40) : 0}`;
      if (hk !== this.hpKey) {
        this.hpKey = hk;
        const w = SIZES.selfBarW;
        const hpMax = p.hpMax ?? PLAYER_MAX_HP; // v2.16: level-based cap
        // The bars hang from y = -BARS_TOP (their top) down to the hat line.
        drawBars(this.hp, { w, hpH: HP_H, rageH: RAGE_H, hp: p.hp, trail: this.ghostHp, hpMax, rage: p.rage, rageMax: RAGE_MAX, color: f.isSelf ? COLORS.self : COLORS.enemy, now: wall, fullFor });
        this.hp.y = -BARS_TOP;
        this.hpT.text = String(p.hp);
        this.hpT.x = w / 2 + 6;
      }
    }

    // Typing bubble: small and dim; CAPS (an ultimate) doubles it in red. v2.24: mine looks exactly like an enemy's.
    const text = f.input;
    const caps = text.length > 0 && isAllCaps(text);
    // SPEC-rage-ready-cue §1.1: my bubble with full rage is gold (and shows, empty, while nothing is typed)
    const ready = f.isSelf && p.rage >= RAGE_MAX;
    // v2.28.3: beside the head, the box extending away from it, the pointer at its near end pointing at the head.
    const dir = this.worldSide(this.bubbleRig);
    // §1.10: my letters past `good` are wrong.
    const bright = f.good !== undefined;
    const good = Math.min(text.length, f.good ?? text.length);
    const bad = good < text.length;
    const caret = !!f.caret;
    const bkey = `${text}|${caps}|${dir}|${ready}|${good}|${bright}|${caret}`;
    if (bkey !== this.bubbleKey) {
      this.bubbleKey = bkey;
      this.bubble.visible = text.length > 0 || ready || caret;
      this.readyGlow.clear();
      this.bubbleCaret.clear();
      this.caretOn = caret;
      if (text.length || ready || caret) {
        // §1.10: a wrong letter turns the frame red too (over the gold of a ready ultimate).
        const edge = bad ? COLORS.enemy : ready ? COLORS.gold : caps ? COLORS.enemy : COLORS.capsuleEdge;
        this.bubbleT.text = text;
        this.bubbleT.style.fill = caps ? (ready ? COLORS.gold : COLORS.enemy) : COLORS.text;
        const w = (text.length ? Math.ceil(this.bubbleT.width) + 14 : READY_EMPTY_W) + (caret ? CARET_W + 2 : 0);
        this.bubbleW = w;
        const h = BUBBLE_H;
        const x0 = dir > 0 ? BUBBLE_POINTER : -BUBBLE_POINTER - w;
        // §1.7: with the caret the letters sit left of the slot it takes
        this.bubbleT.position.set(x0 + (w - (caret ? CARET_W + 2 : 0)) / 2, 0);
        // §1.10: right letters as they were, then the wrong ones in red (two texts side by side in the same box).
        this.bubbleBad.visible = bad;
        if (bad) {
          this.bubbleBad.text = text.slice(good);
          this.bubbleT.text = text.slice(0, good);
          const gw = good ? this.bubbleT.width : 0;
          const left = x0 + (w - (caret ? CARET_W + 2 : 0) - gw - this.bubbleBad.width) / 2;
          this.bubbleT.position.set(left + gw / 2, 0);
          this.bubbleBad.position.set(left + gw + this.bubbleBad.width / 2, 0);
        }
        const g = this.bubbleBg.clear();
        if (caps && !ready) {
          for (let i = 3; i >= 1; i--) g.rect(x0 - i * 2, -h / 2 - i * 2, w + i * 4, h + i * 4).fill({ color: COLORS.enemy, alpha: 0.16 });
        }
        if (ready) {
          // the gold glow on its own layer: its alpha breathes every frame (updateReadyCue)
          for (let i = 3; i >= 1; i--) this.readyGlow.roundRect(x0 - i * 2, -h / 2 - i * 2, w + i * 4, h + i * 4, 2 + i * 2).fill({ color: COLORS.gold, alpha: 0.3 });
        }
        g.roundRect(x0, -h / 2, w, h, 2).fill({ color: COLORS.capsule, alpha: 0.9 });
        g.roundRect(x0, -h / 2, w, h, 2).stroke({ width: caps || ready || bad ? 2 : 1, color: edge, alpha: ready || bad ? 1 : 0.9 });
        g.poly([dir * BUBBLE_POINTER, -4, dir * BUBBLE_POINTER, 4, 0, 0]).fill({ color: COLORS.capsule, alpha: 0.9 });
        // §1.7: the caret is an underline where the next letter goes — right after my letters, or in the middle of an
        // empty bubble (the bubble is widened by one letter for it)
        if (caret) {
          const cw = CARET_W;
          const left = text.length ? (bad ? this.bubbleBad.x + this.bubbleBad.width / 2 : this.bubbleT.x + this.bubbleT.width / 2) + 1 : x0 + (w - cw) / 2;
          this.bubbleCaret.roundRect(left, h / 2 - 6, cw, 3, 1).fill(bad ? COLORS.enemy : CARET_INK);
        }
        this.bubbleCaps = caps;
        this.bubbleReady = ready;
        this.bubble.alpha = caps || bad || bright || caret ? 1 : ready ? 0.9 : 0.62;
      }
    }
    this.redGlow.visible = caps;
    if (caps) this.redGlow.alpha = 0.7 + 0.3 * Math.sin(now / 90);
    if (this.bubble.visible && text.length > 0 && !bad && this.parent) {
      const tw = this.bubbleT.width;
      const a = this.parent.toLocal(this.bubbleT.toGlobal({ x: -tw / 2, y: 0 }));
      const b = this.parent.toLocal(this.bubbleT.toGlobal({ x: tw / 2, y: 0 }));
      const w = b.x - a.x;
      const fs = Number(this.bubbleT.style.fontSize) || 16;
      this.lastTyped = { text, at: now, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, w, size: tw > 0 ? (fs * w) / tw : fs };
    }
    // §1.7: the caret blinks (on 500 ms, off 500 ms), like a text field's — on the page's own clock, not the match's:
    // the tutorial stops the match clock exactly while it asks for a name
    this.bubbleCaret.visible = this.caretOn && Math.floor(performance.now() / 500) % 2 === 0;

    // Teleport (v2.28.3): the wizard fades out over the channel, leaving a ghost, and fades in at the destination.
    let scale = 1;
    let lift = 0;
    let alpha = 1;
    let ghostA = -1; // < 0: the ghost follows the origin's fade-out
    let moveX = 1;
    let moveY = 1;
    // v2.13: the channel lasts teleportAt − teleportStartedAt (300 ms + 300 ms per frost stack at submit).
    if (p.teleportTo !== null && p.teleportAt > now) {
      const started = (p as ClientPlayer).teleportStartedAt;
      const total = started !== undefined && started < p.teleportAt ? p.teleportAt - started : TELEPORT_DELAY_MS + p.frostStacks * TELEPORT_CHANNEL_PER_STACK_MS;
      const k = Math.max(0, Math.min(1, 1 - (p.teleportAt - now) / total));
      // Crouch, jump, rise while fading out; the ghost appears as the wizard fades and stays where it vanished.
      [moveX, moveY, lift, alpha] = depart(k, total);
      ghostA = ghostOut(k, total);
      this.outLift = lift;
      this.outScale.set(moveX, moveY);
      this.outTail = -1;
      this.outX = 0;
      this.outY = 0;
      this.outFacing = this.facing;
      if (this.inT >= 0) {
        // A new teleport before the last arrival finished: drop the arrival.
        this.inT = -1;
        this.tpIn.hide();
      }
      this.tpOut.place(0, 0, this.facing);
      this.tpOut.set(outFrame(k));
      this.drawChannel(k, total);
    } else if (p.teleportTo !== null) {
      // The channel is over; the teleport event is on its way.
      alpha = 0;
      if (this.outTail < 0) this.outTail = 0;
      this.drawChannel(1, this.chanTotal);
    } else if (this.chanBreak > 0) {
      this.chanBreak = Math.max(0, this.chanBreak - dt);
      this.drawChannelBreak(1 - this.chanBreak / CHAN_BREAK_MS);
    } else {
      this.chanBar.visible = false;
      this.chanK = 0;
    }
    // The origin's effect fading where the wizard stood (after the channel, or a cancelled one).
    if (this.outTail >= 0) {
      this.outTail += dt;
      // docs/SPEC-teleport-starweaver.md: an effect may stay longer (its art's `tailMs`)
      const tailMs = this.teleArt.tailMs ?? TP_OUT_TAIL_MS;
      const u = clamp01(this.outTail / tailMs);
      this.tpOut.place(this.outX, this.outY, this.outFacing);
      // The full effect lingers a moment, then shrinks and fades (scene/fxTimeline.ts tailFrame).
      if (u < 1) this.tpOut.set(tailFrame(u));
      else this.tpOut.hide();
      ghostA = ghostTail(this.outTail);
      if (this.outTail >= Math.max(tailMs, TP_GHOST_MS)) this.outTail = -1;
    } else if (!(p.teleportTo !== null && p.teleportAt > now)) this.tpOut.hide();
    // The arrival: invisible, then down to the ground fading in, a cushioning crouch, back to idle.
    if (this.inT >= 0 && frozenNow) {
      // Frozen on arrival: straight onto the ground, no moves inside the ice.
      this.inT = -1;
      this.tpIn.hide();
    }
    if (this.inT >= 0) {
      this.inT += dt;
      const t = this.inT;
      this.tpIn.place(0, 0, this.facing);
      const inMs = this.teleArt.inMs ?? TP_IN_MS;
      this.tpIn.set(inFrame(t, inMs));
      let a = 1;
      [moveX, moveY, lift, a] = arrive(t);
      alpha = Math.min(alpha, a);
      if (t >= inMs) {
        this.inT = -1;
        this.tpIn.hide();
      }
    }
    if (this.land > 0) {
      this.land = Math.max(0, this.land - mdt);
      const k = 1 - this.land / LAND_MS; // 0 → 1
      scale = 0.3 + 0.7 * easeOutBack(k);
      this.landRing.visible = true;
      this.landRing.scale.set(0.6 + k * 2.2, (0.6 + k * 2.2) * this.groundS);
      this.landRing.alpha = 1 - k;
    } else {
      this.landRing.visible = false;
    }
    // v2.28.4 hit reaction: lean back, hold, come upright (the envelope also throws the hand and staff).
    if (this.hitT > 0) this.hitT = Math.max(0, this.hitT - mdt);
    const hitE = hitEnvelope(HIT_MS - this.hitT, this.hitT > 0);
    this.updateHitRing(dt, alpha);
    this.fig.scale.set(scale * moveX, scale * moveY);
    // Idle float (each wizard on its own beat; a freeze stops it mid-float), the hurt pose while hit,
    // the staff swung forward when firing and raised for a spell or a teleport (v2.28.3).
    if (!frozenNow) {
      this.animT += dt;
      this.attackT = Math.max(0, this.attackT - dt);
      this.spellT = Math.max(0, this.spellT - dt);
      this.releaseT = Math.max(0, this.releaseT - dt);
    }
    const spell = this.spellT > 0 ? spellRaise(SPELL_MS - this.spellT) : 0;
    const attack = this.attackT > 0 ? 1 - this.attackT / ATTACK_MS : 0;
    // v2.28.3 cast: the staff rises while aiming (and holds through the release), and comes down after.
    // From the release on, the staff comes down smoothly while it swings (nothing jumps back up when the swing ends).
    if (f.aim === undefined) this.aimHold = false;
    const aiming = f.aim !== undefined && !this.aimHold && p.alive && !frozenNow && p.teleportTo === null;
    const raiseTo = aiming ? 1 : 0;
    if (!frozenNow) this.raise = raiseTo > this.raise ? Math.min(1, this.raise + dt / CAST_UP_MS) : Math.max(0, this.raise - dt / CAST_DOWN_MS);
    if (aiming) this.charge = f.aim!;
    else if (this.releaseT <= 0 && this.raise <= 0) this.charge = 0;
    const up = smoothstep(this.raise);
    const swingEnv = attack > 0 ? Math.sin(attack * Math.PI) : 0;
    const lean = -CAST_LEAN * up + 0.06 * swingEnv - HIT_LEAN * hitE;
    if (!frozenNow) this.leanLag += (lean - this.leanLag) * Math.min(1, dt / CAST_LAG_MS);
    this.lastLean = lean;
    const pose: RigInput = {
      t: this.animT,
      phase: this.idlePhase,
      hurt: hitE,
      cast: Math.max(spell, CAST_RAISE * up),
      attack,
      eyes: frozenNow ? FROZEN_EYES : 1,
      lean,
      // The cape and hat swing late (the cape the other way on the swing) and spring back.
      capeKick: 1.6 * (this.leanLag - lean),
      hatKick: 0.5 * (this.leanLag - lean),
    };
    this.rig.update(pose);
    this.art.scale.set(this.spriteK * this.facing, this.spriteK);
    this.updateStormGlow(pose, now);
    this.fig.alpha = alpha;
    // v2.28.3: the feet ring and shadow go and come with the wizard (they would mark an empty spot mid-teleport).
    this.ground.alpha = alpha;
    this.cdRing.alpha = alpha;
    this.updateGhost(ghostA, pose);

    let sx = 0;
    if (this.shake > 0) {
      this.shake = Math.max(0, this.shake - mdt);
      sx = Math.sin(now / 18) * 4 * (this.shake / SHAKE_MS);
    }
    // Recoil: snap back by recoilAmp px, spring home over 120 ms.
    let rx = 0;
    let ry = 0;
    if (this.recoil > 0) {
      this.recoil = Math.max(0, this.recoil - mdt);
      const k = this.recoil / RECOIL_MS;
      const amp = (this.recoilAmp / BODY) * Math.sin(k * Math.PI * 0.5) ** 0.6;
      rx = this.recoilX * amp;
      ry = this.recoilY * amp * 0.6;
    }
    this.fig.x = sx + rx;
    this.fig.y = FIG_Y + lift + ry;
    // v2.38: a charging wizard trembles, more as the thunder ultimate builds.
    if (this.stormK > 0) {
      const j = THUNDER_FX.ult.charge.jitter;
      const amp = (j[0] + (j[1] - j[0]) * this.stormK) / BODY;
      this.fig.x += (Math.random() * 2 - 1) * amp;
      this.fig.y += (Math.random() * 2 - 1) * amp;
    }
    this.updateCast(p.weapon, up, alpha);
    this.rig.tip(this.floating, this.tipPt);
    // v2.30.3: the charge gathers at the tip: the staff up, then stronger as the name fills in.
    const chargeP = smoothstep(clamp01((up - 0.4) / 0.6)) * (0.3 + 0.7 * this.charge);
    // docs/SPEC-starry-staff.md: our staff skin's charge and cast
    const skin = skinFxOf(p.cosmetics, p.weapon);
    this.chargeFx.setStyle(skin?.charge ?? null);
    this.cast.setStyle(skin?.cast ?? null);
    this.chargeFx.update(dt, alpha < 0.05 ? 0 : chargeP, this.releaseT > 0, p.weapon, this.tipPt.x, this.tipPt.y, RIG_K * this.spriteK, alpha);
    // v2.30.3: and a star behind the waist keeps sending light out; it moves with the figure.
    this.ultStar.position.set(this.fig.x, this.fig.y - wizH() * ULT_STAR_Y);
    this.ultStar.update(dt, p.rage >= RAGE_MAX, p.weapon, alpha);
    this.placeBubble(dt);
    this.updateReadyCue(now);

    if (this.muzzleT > 0) {
      this.muzzleT = Math.max(0, this.muzzleT - mdt);
      const k = 1 - this.muzzleT / MUZZLE_MS;
      this.muzzle.visible = true;
      this.muzzle.scale.set(this.muzzleScale * (0.6 + 1.4 * k));
      this.muzzle.alpha = 1 - k;
    } else this.muzzle.visible = false;

    let flash = 0;
    if (this.whiteT > 0) {
      this.whiteT = Math.max(0, this.whiteT - mdt);
      flash = Math.min(1, (this.whiteT / this.whiteDur) * 1.4) * this.whiteK;
    }

    // Frozen: the wizard turns icy blue; a thaw flash is the lighter blue. The icy tint wins over the skin tint (v2.18 §5.6).
    const frozen = now < p.frozenUntil;
    if (this.frostTint > 0) this.frostTint = Math.max(0, this.frostTint - dt);
    // v2.23.6: a pale ice tint now that the wizard shows through the ice block (was a deep 0x5aa4ff).
    const icy = frozen ? 0xb4defc : this.frostTint > 0 ? 0x9fdcff : null;
    // v2.30.3: frost on the clothes (one stack light, two heavy; gone into a freeze, where the ice block takes over),
    // and the wizard blue-white by how frosted it is (the hit's white flash wins while it lasts).
    this.frostCoat.update(dt, frozen ? 0 : Math.min(2, p.frostStacks), frozen);
    const frost = this.frostCoat.amount;
    this.rig.tint = icy ?? mix(0xffffff, FROST_COLD, FROST_COLD_K * frost);
    this.rig.white(Math.max(flash, FROST_PALE * frost));
    // v2.38: a dark silhouette in the thunder strike's flash.
    if (this.stormDark) {
      this.rig.tint = 0x14121c;
      this.rig.white(0);
    }
    this.updateFreezeRing(p, now, frozen);
    this.updateIceBlock(p, now, dt, frozen);

    // v2.28.5 shield dome: forms when the shield goes up, holds, fades as it times out, breaks when it blocks. A broken
    // shield's shieldUntil only covers the invulnerability window (no dome).
    const left = p.shieldBroken ? 0 : p.shieldUntil - now;
    this.shieldFx.update(dt, left > 0, p.shieldBroken, left, 0xffffff, alpha);

    this.updateCdRing(p, now, dt, f.isSelf);
    if (f.isSelf) this.updateFeet(frozen);
  }

  /**
   * v2.23.6 ice block: forms over the wizard when the freeze starts, holds (two frames in turn), shows its cracks just
   * before the thaw and breaks when it ends — also when the ice is shattered early (the freeze then just ends sooner).
   * Sized from the wizard's height, standing on its feet; the wizard's own art stays visible through it.
   */
  private updateIceBlock(p: PlayerState, now: number, dt: number, frozen: boolean): void {
    const c = FROST_FX.block;
    const b = this.iceBlock;
    if (frozen) {
      if (this.iceAge < 0) {
        this.iceAge = 0;
        this.iceBreak = -1;
        // body units (the body container is scaled by BODY): block height = height × the wizard's height
        b.scale.set((wizH() * c.height) / c.body);
      }
      this.iceAge += dt;
      b.visible = true;
      b.alpha = 1;
      const left = p.frozenUntil - now;
      if (this.iceAge < c.formMs) b.show(Math.min(1, Math.floor((this.iceAge / c.formMs) * 2)));
      else if (left < c.crackMs) b.show(4);
      else b.show(2 + (Math.floor((this.iceAge - c.formMs) / c.holdMs) % 2));
      return;
    }
    if (this.iceAge >= 0) {
      this.iceAge = -1;
      this.iceBreak = 0;
    }
    if (this.iceBreak < 0) return;
    this.iceBreak += dt;
    const u = this.iceBreak / c.breakMs;
    if (u >= 1 || !p.alive) {
      this.iceBreak = -1;
      b.visible = false;
      return;
    }
    b.show(u < 0.5 ? 5 : 6);
    b.alpha = u < 0.5 ? 1 : 1 - (u - 0.5) * 2;
  }

  /** Freeze countdown: a thin ice-blue bar in a dark frame right above the HP bar's frame; it shortens from the right as the freeze runs out. */
  private updateFreezeRing(p: PlayerState, now: number, frozen: boolean): void {
    if (p.frozenUntil !== this.lastFrozenUntil) {
      this.lastFrozenUntil = p.frozenUntil;
      this.freezeTotal = Math.max(1, p.frozenUntil - now);
    }
    const k = frozen ? Math.max(0, Math.min(1, (p.frozenUntil - now) / this.freezeTotal)) : -1;
    const key = k < 0 ? -1 : Math.round(k * 66); // redraw only when the bar moves a pixel or so
    if (key === this.freezeKey) return;
    this.freezeKey = key;
    const g = this.freezeBar.clear();
    const shift = key < 0 ? 0 : FREEZE_ROW;
    if (shift !== this.freezeShift) {
      this.freezeShift = shift;
      this.nameT.y = -BARS_TOP - 4 - shift;
      this.bubbleKey = '';
    }
    if (key < 0) return;
    const w = SIZES.selfBarW;
    const x0 = -w / 2;
    // v2.22.6: a rounded bar of its own like the HP and rage bars, just above the HP bar's frame.
    const y0 = -BARS_TOP - 2 - FREEZE_ROW + 2;
    g.roundRect(x0 - 2, y0 - 2, w + 4, FREEZE_H + 4, FREEZE_H / 2 + 2).fill(0x02070f);
    g.roundRect(x0, y0, w, FREEZE_H, FREEZE_H / 2).fill(0x1c2a44);
    const fw = (w * key) / 66;
    if (fw > 0.5) g.roundRect(x0, y0, fw, FREEZE_H, Math.min(FREEZE_H / 2, fw / 2)).fill(COLORS.frost);
  }

  /**
   * Shield cooldown ring at the feet. v2.25.1: in the HP bar's colours — mine green (COLORS.self), an enemy's pink
   * (COLORS.enemy) — and strong enough to read as those colours. Fills while cooling down, flashes when ready.
   */
  private updateCdRing(p: PlayerState, now: number, dt: number, isSelf: boolean): void {
    const cdLeft = p.shieldCdUntil - now;
    const onCd = cdLeft > 0;
    if (this.wasCd && !onCd) this.readyFlash = READY_FLASH_MS;
    this.wasCd = onCd;
    if (this.readyFlash > 0) this.readyFlash = Math.max(0, this.readyFlash - dt);
    const prog = onCd ? 1 - cdLeft / SHIELD_CD_MS : 1;
    const ck = `${isSelf}|${onCd ? Math.round(prog * 40) : this.readyFlash > 0 ? 100 + Math.round(this.readyFlash / 30) : -1}`;
    if (ck !== this.cdKey) {
      this.cdKey = ck;
      const g = this.cdRing.clear();
      // v2.28.3: mine and an enemy's are drawn alike — same size and widths, both filling from the front (the back half
      // sits behind the wizard) — only colour and opacity differ. v2.38.1: trying them without the dark track under them
      // (FEET_RING_W.track is kept for putting it back).
      const { rx } = isSelf ? SELF_FEET_RING : ENEMY_FEET_RING;
      const ry = rx * this.groundS;
      const c = isSelf ? COLORS.self : COLORS.enemy;
      // v2.38.1: bands lying on the ground (thinner at the front and back), not stroked ellipses.
      groundBand(g, rx, ry, 2, FEET_RING_W.line, { color: c, alpha: onCd ? (isSelf ? 0.3 : 0.35) : isSelf ? 0.7 : 0.75 });
      if (onCd && prog > 0) groundBand(g, rx, ry, 2, FEET_RING_W.arc, { color: c, alpha: 0.95 }, prog, Math.PI / 2);
      if (!onCd && this.readyFlash > 0) {
        const k = this.readyFlash / READY_FLASH_MS;
        groundBand(g, rx + (1 - k) * 8, ry + (1 - k) * 3, 2, FEET_RING_W.flash, { color: COLORS.white, alpha: (isSelf ? 1 : 0.8) * k });
        groundBand(g, rx, ry, 2, FEET_RING_W.arc, { color: c, alpha: isSelf ? 0.6 + 0.4 * k : 0.5 + 0.3 * k });
      }
    }
  }

  /** Own wizard only: the frozen icon. (v2.30.3: the rage flame aura is gone; the rage bar and ultStar.ts show a ready ultimate.) */
  /** Channel bar: one segment per 300 ms (so frost-lengthened channels read as 2–3 segments). */
  private drawChannel(k: number, total: number): void {
    this.chanK = k;
    this.chanTotal = total;
    const iced = total > TELEPORT_DELAY_MS;
    const g = this.chanBar.clear();
    this.chanBar.visible = true;
    const x0 = -CHAN_W / 2;
    g.rect(x0 - 1, CHAN_Y - 1, CHAN_W + 2, CHAN_H + 2).fill({ color: 0x050b16, alpha: 0.75 });
    g.rect(x0, CHAN_Y, CHAN_W * k, CHAN_H).fill({ color: iced ? COLORS.frost : COLORS.white, alpha: 0.95 });
    const segs = Math.round(total / TELEPORT_DELAY_MS);
    for (let i = 1; i < segs; i++) g.rect(x0 + (CHAN_W * i) / segs - 0.5, CHAN_Y, 1, CHAN_H).fill({ color: 0x050b16, alpha: 0.9 });
  }

  /** SPEC-rage-ready-cue: my ready bubble's gold glow breathes (faster in CAPS). */
  private updateReadyCue(now: number): void {
    if (!this.bubbleReady || !this.bubble.visible) return;
    const period = this.bubbleCaps ? READY_CAPS_BREATH_MS : READY_BREATH_MS;
    this.readyGlow.alpha = 0.45 + 0.55 * (0.5 - 0.5 * Math.cos((2 * Math.PI * now) / period));
  }

  /** v2.28.3: the bubble's pointer tip beside the head (following the head as it floats), gliding when it changes side. */
  private placeBubble(dt: number): void {
    if (!this.bubble.visible) return;
    // Counter-scaled like the labels so it stays readable when the world is scaled down.
    this.bubble.scale.set((this.bubbleCaps ? 2 : 1) * this.labelK);
    const to = this.bubbleTip(this.bubbleRig, this.bubblePt);
    if (this.bubbleMoveT < BUBBLE_MOVE_MS) this.bubbleMoveT = Math.min(BUBBLE_MOVE_MS, this.bubbleMoveT + dt);
    const mk = 1 - (1 - this.bubbleMoveT / BUBBLE_MOVE_MS) ** 3;
    this.bubblePos.x = this.bubbleFrom.x + (to.x - this.bubbleFrom.x) * mk;
    this.bubblePos.y = this.bubbleFrom.y + (to.y - this.bubbleFrom.y) * mk;
    if (this.bubbleMoveT >= BUBBLE_MOVE_MS) {
      this.bubblePos.x = to.x;
      this.bubblePos.y = to.y;
    }
    this.bubble.position.set(this.bubblePos.x, this.bubblePos.y);
  }

  /**
   * v2.28.3 cast effect at the staff tip (see CAST_RAISE): gather and charge from the aim while the staff is up, then
   * the release after a shot. Staffs without painted cast effects (castFx CAST_ART) show nothing here.
   */
  private updateCast(weapon: WeaponId, up: number, alpha: number): void {
    if (!hasCastArt(weapon) || alpha < 0.05 || (up <= 0.01 && this.releaseT <= 0)) {
      this.cast.hide();
      return;
    }
    let f: CastFrame;
    if (this.releaseT > 0) {
      const t = CAST_RELEASE_MS - this.releaseT;
      const ro = clamp01(t / CAST_RING_OUT_MS);
      const st = clamp01(t / CAST_STAR_MS);
      const sc = clamp01(t / CAST_SCATTER_MS);
      const sw = clamp01(t / ATTACK_MS);
      f = {
        ring: 4 + 2 * ro,
        ringA: (1 - ro) * Math.max(0.6, up),
        arc: 3 + 2 * sw,
        arcA: 1 - smoothstep(clamp01((sw - 0.5) / 0.5)),
        // The burst peaks a third of the way in (frame 3), then breaks into sparks.
        star: st * 5,
        starA: 1 - smoothstep(clamp01((st - 0.7) / 0.3)),
        scatter: 4 + sc * 1.5,
        scatterA: 1 - smoothstep(sc),
      };
    } else {
      // v2.30.3: the charge is ChargeFx's (a star with light streaking in to it, every staff); the painted ring, arc
      // and gathering shards are no longer shown, only the release below.
      f = CAST_OFF;
    }
    this.rig.tip(this.floating, this.tipPt);
    this.cast.set(f, this.tipPt.x, this.tipPt.y, this.facing, this.rig.staffTurn);
    this.cast.front.alpha = alpha;
  }

  /** v2.28.3: the staff tip in world units (projectiles leave from it). */
  tipWorld(out: { x: number; y: number }): { x: number; y: number } {
    this.rig.tip(this.parent ?? this, out);
    return out;
  }

  /**
   * v2.28.3: the teleport ghost — a second rig, washed lavender and see-through, made on the first teleport. It takes
   * the wizard's pose while the channel runs, then stays put where the wizard stood while it fades (`a` < 0: hidden).
   */
  private updateGhost(a: number, pose: RigInput): void {
    if (a <= 0.01) {
      this.ghostArt.visible = false;
      return;
    }
    if (!this.ghost) {
      this.ghost = new WizardRig('wand', this.outfit);
      this.ghost.scale.set(RIG_K);
      this.ghost.tint = this.teleArt.ghostTint;
      this.ghost.white(TP_GHOST_WHITE);
      this.ghostArt.addChild(this.ghost);
    }
    if (this.outTail < 0) {
      this.ghost.update(pose);
      this.ghostArt.scale.set(this.spriteK * this.facing * this.outScale.x, this.spriteK * this.outScale.y);
    }
    this.ghostArt.position.set(this.outX, this.outY + FIG_Y + this.outLift);
    this.ghostArt.alpha = a;
    this.ghostArt.visible = true;
  }

  /** v2.38: how charged this wizard is by a thunder ultimate coming for it (0..1), and whether it is drawn dark (the strike's flash). */
  setStorm(k: number, dark: boolean): void {
    this.stormK = k;
    this.stormDark = dark;
  }

  /** v2.38: the charging outline — the same pose in one colour (#FFE66D → #FFFDE7), blurred, flickering faster as it builds. */
  private updateStormGlow(pose: RigInput, now: number): void {
    const k = this.stormK;
    if (k <= 0.001 || this.stormDark) {
      this.stormGlowArt.visible = false;
      return;
    }
    const g = THUNDER_FX.ult.charge.glow;
    if (!this.stormGlow) {
      this.stormGlow = new WizardRig('wand', this.outfit);
      this.stormGlow.scale.set(RIG_K);
      this.stormGlowArt.addChild(this.stormGlow);
      this.stormGlowArt.blendMode = 'add';
      this.stormGlowArt.filters = [this.stormColour, new BlurFilter({ strength: g.blur })];
    }
    this.stormGlow.update(pose);
    const c = mix(THUNDER_FX.color.main, THUNDER_FX.color.core, k);
    // Every pixel the one colour, its alpha kept (offsets are 0..1).
    this.stormColour.matrix = [0, 0, 0, 0, ((c >> 16) & 255) / 255, 0, 0, 0, 0, ((c >> 8) & 255) / 255, 0, 0, 0, 0, (c & 255) / 255, 0, 0, 0, 1, 0];
    this.stormGlowArt.scale.set(this.art.scale.x * g.scale, this.art.scale.y * g.scale);
    const hz = g.flickerHz[0] + (g.flickerHz[1] - g.flickerHz[0]) * k;
    const flick = 0.7 + 0.3 * Math.sin((now / 1000) * hz * Math.PI * 2) - Math.random() * 0.15 * k;
    this.stormGlowArt.alpha = (g.alpha[0] + (g.alpha[1] - g.alpha[0]) * k) * flick;
    this.stormGlowArt.visible = true;
  }

  /** v2.13: a freeze cancelled the channel — the bar breaks apart (CHAN_BREAK_MS). v2.28.3: the teleport effect fades. */
  channelCancelled(): void {
    if (this.outTail < 0) this.outTail = TP_OUT_TAIL_MS * 0.3;
    this.chanBreak = CHAN_BREAK_MS;
    this.chanBreakK = Math.max(0.15, this.chanK);
    this.chanBreakTotal = this.chanTotal;
  }

  private drawChannelBreak(t: number): void {
    const g = this.chanBar.clear();
    this.chanBar.visible = true;
    const iced = this.chanBreakTotal > TELEPORT_DELAY_MS;
    const n = 5;
    const w = (CHAN_W * this.chanBreakK) / n;
    const x0 = -CHAN_W / 2;
    for (let i = 0; i < n; i++) {
      const cx = x0 + w * (i + 0.5);
      const dx = (cx / (CHAN_W / 2)) * 10 * t;
      const dy = (i % 2 ? -1 : 1) * 6 * t + 8 * t * t;
      const fx = cx - w / 2 + dx + 0.5;
      g.rect(fx - 1, CHAN_Y + dy - 1, w + 1, CHAN_H + 2).fill({ color: 0x050b16, alpha: 0.8 * (1 - t) });
      g.rect(fx, CHAN_Y + dy, w - 1, CHAN_H).fill({ color: iced ? COLORS.frost : COLORS.white, alpha: 1 - t * 0.7 });
    }
  }

  private updateFeet(frozen: boolean): void {
    const ik = `${frozen}`;
    if (ik !== this.iconKey) {
      this.iconKey = ik;
      this.iconFrozen.visible = frozen;
      this.iconFrozen.x = 0;
      this.icons.y = 14;
    }
  }
}

/** v2.28.4 hit reaction, 0–1, `t` ms into it: out to full by HIT_BACK_MS, held, eased back to 0 by HIT_MS. */
function hitEnvelope(t: number, on: boolean): number {
  if (!on) return 0;
  if (t < HIT_BACK_MS) return 1 - (1 - t / HIT_BACK_MS) ** 3;
  if (t < HIT_HOLD_MS) return 1;
  return 1 - smoothstep(clamp01((t - HIT_HOLD_MS) / (HIT_MS - HIT_HOLD_MS)));
}

function easeOutBack(t: number): number {
  const c = 1.70158;
  return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2);
}
