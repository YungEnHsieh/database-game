import { Application, ColorMatrixFilter, Container, Graphics, Rectangle, Sprite, Text, TextStyle, Texture, type Renderer } from 'pixi.js';
import {
  DUNGEON,
  MONSTERS,
  RAGE_MAX,
  STAGES,
  WORLD_H,
  WORLD_W,
  isAllCaps,
  moveAt,
  moveEnd,
  stanceAt,
  type DungeonCircle,
  type Island,
  type ChargeLine,
  type MonsterKind,
  type PlayerState,
  type Shot,
  type StageId,
} from '@typewizard/shared';
import { loadBackgroundTexture, loadSpriteTexture } from '../../assets/load.js';
import { loadPlayersArt } from '../../assets/matchArt.js';
import { i18n } from '../../i18n/index.js';
import { COLORS, FONT_GAME, SIZES, WEAPON_COLOR } from '../../theme.js';
import { setWorldScale } from '../art.js';
import { BODY } from '../feetRing.js';
import { SHOT_Y } from '../Projectiles.js';
import { FloatingText } from '../FloatingText.js';
import { Particles } from '../Particles.js';
import { PlayerView } from '../PlayerView.js';
import { Projectiles } from '../Projectiles.js';
import { SelfInput } from '../SelfInput.js';
import { setStarRenderer, starRenderer } from '../starFlow.js';
import { IDLE_FPS, onFrame } from '../../ui/frameClock.js';
import { frozenAt, stunnedAt, summonAt, type DgFx, type DgMonster, type DgWizard, type DungeonModel } from '../../dungeon/model.js';
import { APPEAR_MS, appearK, camera, coverRect, coverScale, groundLayer, plateShown, sporeArc, sporeLift, type Camera } from '../../dungeon/camera.js';
import { PURIFY, inscribed, moteSchedule, span, sweepRadius } from '../../dungeon/purify.js';
import { goodLetters, marksFor, targetKey, uniquePrefix, type Target } from '../../dungeon/typing.js';
import {
  CAST_POSE_MS,
  FALL_MS,
  HIT_POSE_MS,
  LUNGE_MS,
  LUNGE_REACH,
  RECOIL_MS,
  RECOIL_REACH,
  RESTING,
  SHADOW_ALPHA,
  SHADOW_TINT,
  WIDTH,
  breathe,
  castRecoil,
  crouch,
  easeHeight,
  fall,
  flashK,
  heave,
  lungeK,
  placeholderPose,
  plateHeight,
  poseFor,
  poseFrame,
  poseHeight,
  recoilK,
  shadowOf,
  sheetAnchor,
  sheetScale,
  standHeight,
  walk,
  windupLean,
  type Motion,
  type PoseIndex,
} from '../../dungeon/monsterArt.js';
import { MONSTER_SHEETS } from '../../dungeon/monsterSheets.js';
import { InscriptionView } from './Inscription.js';
import { gemState, shatterLook } from '../../dungeon/gem.js';
import { NamePlate } from './NamePlate.js';

/** What the scene draws each frame, besides the model: my own typing (the local buffer, as in a match). */
export interface DungeonInput {
  buffer: string;
  capsLock: boolean;
  ime: boolean;
  targets: Target[];
}

/** Bolt targets as the bolt layer sees them (it flies island to island): circles keep their id, the rest are offset. */
const MONSTER_ID = 100_000;
const POINT_ID = 200_000;
/** My wizard's bars (and label stack) are this much of a match's (§2.2: one wizard, no name; the bars smaller). */
const WIZ_LABEL = 0.65;
/** Gap between a monster's head (or its HP bar) and its name, and between a circle's front ring and its name (screen units). */
const NAME_GAP = 4;
/**
 * The ground (placeholder art, §2.2): one flat colour with darker patches and lighter specks over the whole field (it runs
 * past every edge of the frame, docs/SPEC-pve-vision.md §3). Past the field's own edge (a window of another shape) the canvas
 * is the ground's plain colour (docs/SPEC-pve-full-view.md §1: no fog).
 */
const GROUND = 0x2c4a2e;
const GROUND_DARK = 0x1e3a24;
const GROUND_LIGHT = 0x4f7a48;
/**
 * The painted ground (the owner's art, `public/assets/backgrounds/`): one 16:9 picture laid over the frame — the same
 * framing on every stage, not placed in world units — and a stage's own transparent overlay on top of it. In a window of
 * another shape they grow about the frame's middle until they cover it all (docs/SPEC-pve-run-polish.md §1, `coverScale`);
 * the placeholder ground is under them until they are in.
 */
/**
 * The anchoring circle (the owner's art, scripts/build-dungeon-circle.py): seen from straight above, laid flat at the ground's slant (× tilt: docs/SPEC-pve-view-35.md §2) in
 * place of the placeholder ring once loaded. `side`: its square's size in world units — its stone ring's outer edge (390 of
 * the 1021 source px from its centre) is the circle's radius. At rest it shows its own colours (warm stone and gold; a
 * pale-blue tint only greys them) nearly opaque, mine too (untinted, fully opaque); the one I am going to is tinted as before,
 * woken goes to RESTORE_GOLD.
 */
const CIRCLE_ART = { file: 'dungeon_circle.webp', side: (1021 / 390) * DUNGEON.CIRCLE_R } as const;
/**
 * The owner's pick: the wizard, the monsters (bodies, shadows, warnings), their HP bars and the circles are drawn this much
 * bigger than their world size — the camera and every position and distance stay (the names and numbers keep their size).
 */
const ACTOR_K = 1.25;
/** PlayerView's feet ring sits this far under the wizard's feet (its `groundBand` centre, in the body's units). */
const FEET_RING_Y = 2;
/** The monsters' and circles' names, drawn this much bigger too (on top of `labelScale`, which keeps them a size on screen). */
const NAME_K = 1.25;
/** Its carved name is laid back only this much, not the ground's slant (flatter would be hard to read: it is a word to type; docs/SPEC-pve-view-35.md §2). */
const NAME_FLAT = 0.8;
const GROUND_ART: Record<StageId, { base: string; overlay?: string }> = {
  'woods-1': { base: 'dungeon_woods.webp' },
  'woods-2': { base: 'dungeon_woods.webp', overlay: 'dungeon_woods_spore.webp' },
  'woods-3': { base: 'dungeon_woods.webp', overlay: 'dungeon_woods_stag.webp' },
};
/** Placeholder monster colours. */
const MOSS = 0x6fae5a;
const MOSS_DARK = 0x3d6b33;
const MOSS_LIGHT = 0x9ad07a;
const BARK = 0x6b4a2b;
const BARK_DARK = 0x46301b;
const WOOD = 0xb88f5c;
const WOOD_RING = 0x8a6438;
/** docs/SPEC-pve-stage2.md §6 (placeholder art): the sporebloom — violet head, pink petals, a green stem and leaves. */
const BLOOM = 0xb565d8;
const BLOOM_DARK = 0x6e3488;
const PETAL = 0xe58ad8;
const STEM = 0x4f8a3c;
/** Its spores, the mark they put on a circle (violet: told apart from the greathorn's red at a glance), their flight and fall. */
const SPORE = 0xc78bff;
const SPORE_LIGHT = 0xeeddff;
/** The greathorn: brown fur, a pale belly and antlers. */
const FUR = 0x8a5a34;
const FUR_DARK = 0x5a3a20;
const FUR_LIGHT = 0xc49a6c;
const ANTLER = 0xeadcc0;
/** The charge's line on the ground, its arrows and its end mark. */
const CHARGE_RED = 0xff3a2a;
const CHARGE_HOT = 0xffb08a;
/** What a monster's bits look like flying off when it leaves. */
const GONE_COLOR: Record<MonsterKind, number> = { mossling: MOSS_LIGHT, stump: WOOD, bloom: PETAL, stag: FUR_LIGHT };
/** ms a monster rises out of the ground when summoned (its hit flash, lunge and fall: dungeon/monsterArt.ts). */
const RISE_MS = 520;
/** docs/SPEC-pve-stump-summon.md (placeholder): the stumpback's summon — a green glow over its body, a ring round its feet. */
const SUMMON_GLOW = 0x8dff6a;
const SUMMON_RING = 0x9af07a;
/**
 * docs/SPEC-pve-vision.md §1: a spore's flight — its head leaves this high over the bloom's feet (its picture's head), a
 * trail of SPORE_TRAIL dots behind it, each SPORE_TRAIL_STEP of the flight further back.
 */
const BLOOM_HEAD = 40;
const SPORE_TRAIL = 12;
const SPORE_TRAIL_STEP = 0.03;
const SPORE_TEX_R = 18;
/**
 * The circle woken after the inscription (M2 §5; docs/SPEC-pve-run-polish.md §3, the purification — its moments are
 * dungeon/purify.ts PURIFY): pale blue → bright gold over this long once the rings of light leave the circles.
 */
const RESTORE_MS = 1000;
const RESTORE_GOLD = 0xffd45a;
/** The purification's ring of light (its texture's radius; drawn once, grown on the GPU), its tint, the ground's warm light after it. */
const SWEEP_TEX_R = 128;
const SWEEP_TINT = 0xffe08a;
const SOFT_TEX_R = 64;
const SOFT_STEPS = 40;
const WARM_LIGHT = 0.16;
/** The dull motes the light lifts off the ground (violet-grey; they turn RESTORE_GOLD as they rise). */
const MURK = 0x7a6896;
const MOTE_GOLD = 0xffe27a;
/** A mote rises this fast (ground-layer units per second) and has turned gold this long after it rose. */
const MOTE_RISE = 80;
const MOTE_GOLD_MS = 450;
/** The inscription's scroll (docs/SPEC-pve-run-polish.md §3; a code-drawn sheet until it is in). */
const SCROLL_FILE = 'dungeon_scroll.webp';
/**
 * docs/SPEC-pve-flawless.md §4, §5: the flawless seal (stamped on the scroll), the "flawless so far" gem whole and shattered
 * (beside my HP bar: its height in my bars' units, how far left of the bar's end).
 */
const SEAL_FILE = 'flawless_seal.webp';
const GEM_FILES = ['flawless_gem.webp', 'flawless_gem_shattered.webp'] as const;
const GEM = { size: 24, gap: 5 } as const;
const dmgSize = (amount: number): number => Math.round(Math.max(16, Math.min(76, 16 + amount * 0.16)));
/**
 * docs/SPEC-pve-staffs.md §1.7 (placeholder art): frost on a monster is its silhouette laid over the body in ice blue — this
 * strong with one / two stacks (two deeper), and frozen (with the body itself tinted ice-blue and the ice frame round it).
 */
const FROST_COAT = 0x7cc8ff;
const FROST_COAT_ALPHA = [0, 0.3, 0.55] as const;
const FROZEN_COAT_ALPHA = 0.5;
const ICE_TINT = 0x9fdcff;
const ICE_FILL = 0xa8e6ff;
const ICE_EDGE = 0xeafcff;
/** The ice frame forming round a monster just frozen (ms), and bursting off it (a shatter, ms). */
const ICE_IN_MS = 140;
const ICE_BURST_MS = 260;
/** The stun's ring of sparks over the head: how many, and how fast they go round (ms per turn). */
const STUN_SPARKS = 6;
const STUN_TURN_MS = 900;
/** The thunder staff's flash (a normal bolt) and strike (its ultimate) on screen (ms); its pictures flicker every FLICKER_MS. */
const FLASH_ZAP_MS = 170;
const STRIKE_MS = 280;
const FLICKER_MS = 45;
/** A lightning texture's length and half height (texture units, before stretching). */
const ZAP_L = 256;
const ZAP_H = 26;
const ZAPS = 3;
/** A vine patch's texture radius; its leaves drift off it while awake (per second, per 100 world units of radius). */
const VINE_TEX_R = 128;
const VINE_LEAVES = 1.6;
/** A ground ring's texture radius (the thunder mark's countdown under the feet, the strike's flash). */
const RING_TEX_R = 64;
/**
 * docs/SPEC-pve-stage2.md §6: a sporebloom's roots grow into the ground over ROOT_IN_MS from `stance.since`; a spore mark
 * starts this much wider than the circle and tightens onto it by the landing; a second mark on the same circle is drawn this
 * much wider again (each mark its own ring).
 */
const ROOT_IN_MS = 300;
const SPORE_MARK_WIDE = 0.45;
const SPORE_MARK_STEP = 0.09;
/**
 * The greathorn's charge line: its strip texture's length and half width; an arrow every this many world units, marching
 * along it; the line fades this long after `line.dashAt`; an afterimage every GHOST_EVERY ms of the dash, fading over GHOST_MS;
 * a breath puff every BREATH_MS while winded.
 */
const LINE_TEX_L = 128;
const LINE_TEX_H = 32;
const ARROW_EVERY = 90;
const LINE_FADE_MS = 160;
const GHOST_EVERY = 30;
const GHOST_MS = 240;
const BREATH_MS = 380;
/**
 * docs/SPEC-pve-stage2.md §1.2, §6: the weight of the greathorn's charge — presentation only (the messages, their times and
 * what they decide are unchanged). Everything is keyed to server time (`now`, `line.dashAt`, `move.at`, `stance.since`), so
 * a dash looks the same at any frame rate and nothing of it replays after a resume. Colours stay dust, white and the
 * shield's blue: the line is the only red on the ground.
 */
const CHARGE_FX = {
  /** Telegraph: hoof scrapes per second at its start → at the dash (quickening), dust puffs per scrape. */
  pawRate: [1.5, 6] as const,
  pawPuffs: 4,
  /** …each scrape rocks its front up and down this much (radians). */
  pawRock: 0.035,
  /** …and the lean back onto its haunches that builds up to the dash (radians, and screen units back). */
  lean: 0.09,
  leanBack: 6,
  /** Dash start: dust and clods kicked back where it stood. A start first seen later than `lateMs` (a resume) gets none. */
  kickDust: 16,
  kickClods: 8,
  lateMs: 300,
  /** The stretch along the dash: its peak, over the first `stretchMs`, then `stretchHold` of it for the rest of the dash. */
  stretch: 0.32,
  stretchMs: 220,
  stretchHold: 0.4,
  /** Speed streaks: a pair every `streakEvery` ms of the dash, each `streakLen` screen units (up to `streakUp` over the feet), fading over `streakMs`. */
  streakEvery: 40,
  streakMs: 200,
  streakLen: 150,
  streakUp: 50,
  /** Hit: the screen shake [px of the window, ms], the wizard's white flash (ms), the impact ring (ms, grow) and flash (ms). */
  hitShake: [8, 280] as const,
  hitWhiteMs: 170,
  ringMs: 380,
  ringGrow: 2.4,
  flareMs: 160,
  /** …the wizard knocked along the dash (screen units), out in `knockOutMs`, back on its circle by `knockMs`. */
  knock: 30,
  knockOutMs: 60,
  knockMs: 300,
  /** …and its number this much bigger than an ordinary blow's (`dmgSize`), up to `dmgMax`. */
  dmgK: 1.25,
  dmgMax: 76,
  /** Blocked: a smaller shake, sparks thrown on along the dash. */
  blockShake: [3, 160] as const,
  blockSparks: 18,
  /** Missed: a gust of dust and leaves swept along the line through the empty circle. */
  gustDust: 18,
  gustLeaves: 10,
  /** Dash end: dust thrown forward, two skid marks (world units long, fading over `skidMs`), a stumble (ms, screen units, radians). */
  skidDust: 18,
  skidLen: 170,
  skidMs: 1500,
  stumbleMs: 280,
  stumble: 10,
  stumbleTilt: 0.12,
} as const;
/** Textures of the charge's moments: a shock ring, a soft flash, a streak, a skid mark (sizes they are drawn at). */
const SHOCK_TEX_R = 64;
const FLARE_TEX_R = 48;
const STREAK_TEX_L = 128;
const SKID_TEX_L = 128;
const SKID_TEX_H = 8;

/**
 * docs/SPEC-pve-monster-art.md: one kind's painted pose sheet (`sprites/dungeon_<kind>.webp`, dungeon/monsterSheets.ts) cut
 * into its four poses — sub-textures of the one picture, swapped on the GPU — their white silhouettes (the frost coat, the
 * summon's glow, a hit's flash: the same shapes, drawn once when the sheet came in), and the ice block round the standing pose.
 */
interface SheetArt {
  poses: Texture[];
  coats: Texture[];
  ice: Texture;
  /** A cell's px → the view's units; where the feet are in a cell (the sprites' anchor). */
  scale: number;
  anchor: { x: number; y: number };
}

/** One monster kind's pictures (each drawn once). */
interface KindArt {
  /** The painted sheet once it is in (null: not loaded, or missing — the placeholder below is drawn, §1). */
  sheet: SheetArt | null;
  body: Texture;
  warn: Texture;
  /** Roots spread on the ground (a sporebloom rooted). */
  roots: Texture | null;
  /**
   * docs/SPEC-pve-stage2.md §6: more poses, each in the same frame as `body` (swapped on the GPU, never redrawn) — pose 1:
   * the sporebloom opened up while it casts, the greathorn's head lowered (telegraph, dash); pose 2: the greathorn winded
   * (head hanging, tongue out). Their silhouettes for the frost coat.
   */
  poses: Texture[];
  poseCoats: Texture[];
  /** docs/SPEC-pve-staffs.md §1.7: the ice frame round the body when frozen (anchor 0.5, 1: standing on the feet as the body). */
  ice: Texture;
  /** The body's silhouette in white, the body's size (tinted ice blue over it for frost stacks). */
  coat: Texture;
  /** docs/SPEC-pve-stump-summon.md: the summon's ring flat round its feet (kinds that summon), else null. */
  summonRing: Texture | null;
}

/** The placeholder pictures, each drawn once into a texture (CLAUDE.md: nothing on the stage is painted again per frame). */
interface Art {
  ring: Texture;
  /** A soft gold glow under a woken circle. */
  glow: Texture;
  /** docs/SPEC-pve-run-polish.md §3: the purification's ring of light — a bright rim, its light trailing inward, a faint fill (white: tinted). */
  sweep: Texture;
  /** A soft round white light, smooth however big it is drawn (the scroll's glow, the light behind its typed words). */
  soft: Texture;
  /** docs/SPEC-pve-stage2.md §6: a circle marked by a sporebloom — a violet ring of spores (one per bloom). */
  sporeMark: Texture;
  /** docs/SPEC-pve-vision.md §1: a spore in flight — a glowing violet ball (its trail: the same, smaller). */
  spore: Texture;
  /** The greathorn's line: the strip (left to right, anchor 0, 0.5), an arrow pointing along it, the mark at its end. */
  chargeStrip: Texture;
  chargeArrow: Texture;
  chargeEnd: Texture;
  /**
   * docs/SPEC-pve-stage2.md §6, the charge's moments (CHARGE_FX): a white shock ring (flat on the ground, tinted), a soft white
   * flash, a speed streak (its head at the right, anchor 1, 0.5), a dark skid mark (its fresh end at the right).
   */
  shock: Texture;
  flare: Texture;
  streak: Texture;
  skid: Texture;
  scorch: Texture;
  /** docs/SPEC-pve-staffs.md §1.7: a vine patch (flat ring) and its curling stems over it (turned slowly while awake). */
  vine: Texture;
  vineStems: Texture;
  /** A lightning bolt ZAP_L long, left to right (anchor 0, 0.5), in ZAPS shapes to flicker between. */
  zap0: Texture;
  zap1: Texture;
  zap2: Texture;
  /** The thunder ultimate's mark over the marked monster's head. */
  thunderMark: Texture;
  /** A yellow ring flat on the ground (the mark's countdown round the feet; the strike's flash). */
  thunderRing: Texture;
  /** One spark of the stun's ring. */
  stunSpark: Texture;
  /** docs/SPEC-pve-monster-art.md §2: the contact shadow — a soft round white blot (tinted, flattened and sized per kind). */
  shadow: Texture;
  kinds: Record<MonsterKind, KindArt>;
  /** A kind's loaded sheet cut into its poses (once, when it comes in). */
  sheetArt: (kind: MonsterKind, sheet: Texture) => SheetArt;
}
const SCORCH_TEX_R = 128;
const SHADOW_TEX_R = 48;
/** A placeholder body stands this far in front of the footprint's centre (a sheet's feet are right on it). */
const BODY_FOOT = 3;

function makeArt(r: Renderer): Art {
  const tex = (g: Graphics, frame?: Rectangle): Texture => {
    const t = r.generateTexture({ target: g, resolution: 2, antialias: true, ...(frame ? { frame } : {}) });
    g.destroy();
    return t;
  };
  const R = DUNGEON.CIRCLE_R;
  const ring = new Graphics();
  ring.circle(0, 0, R).fill({ color: 0x9fd8ff, alpha: 0.08 });
  ring.circle(0, 0, R - 3).stroke({ width: 4, color: 0xcfeaff, alpha: 0.85 });
  ring.circle(0, 0, R - 14).stroke({ width: 2, color: 0xcfeaff, alpha: 0.45 });
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    ring.circle(Math.cos(a) * (R - 8.5), Math.sin(a) * (R - 8.5), 2.5).fill({ color: 0xffffff, alpha: 0.9 });
  }
  const tri = (k: number) => [0, -k, k * 0.87, k / 2, -k * 0.87, k / 2];
  ring.poly(tri(R * 0.55)).stroke({ width: 2, color: 0xcfeaff, alpha: 0.3 });
  ring.poly(tri(-R * 0.55)).stroke({ width: 2, color: 0xcfeaff, alpha: 0.3 });

  const glow = new Graphics();
  for (let i = 10; i >= 1; i--) glow.circle(0, 0, (R * 1.5 * i) / 10).fill({ color: RESTORE_GOLD, alpha: 0.06 });

  const sweep = new Graphics();
  sweep.circle(0, 0, SWEEP_TEX_R - 4).fill({ color: 0xffffff, alpha: 0.07 });
  // the light trailing inward: many thin overlapping rings (no stripes when it is drawn big)
  for (let i = 30; i >= 1; i--) sweep.circle(0, 0, SWEEP_TEX_R - 5 - i * 1.5).stroke({ width: 3, color: 0xffffff, alpha: 0.17 * (1 - i / 31) ** 2 });
  sweep.circle(0, 0, SWEEP_TEX_R - 4).stroke({ width: 4, color: 0xffffff, alpha: 0.6 });
  sweep.circle(0, 0, SWEEP_TEX_R - 4).stroke({ width: 1.5, color: 0xffffff, alpha: 1 });

  const soft = new Graphics();
  for (let i = SOFT_STEPS; i >= 1; i--) soft.circle(0, 0, (SOFT_TEX_R * i) / SOFT_STEPS).fill({ color: 0xffffff, alpha: 0.05 });

  const scorch = new Graphics();
  for (let i = 8; i >= 1; i--) scorch.circle(0, 0, (SCORCH_TEX_R * i) / 8).fill({ color: i > 6 ? 0xff5a1f : 0xff7a3d, alpha: 0.07 + (8 - i) * 0.012 });
  scorch.circle(0, 0, SCORCH_TEX_R - 2).stroke({ width: 3, color: 0xffb070, alpha: 0.5 });

  const kind = (k: MonsterKind, body: Graphics, roots: Graphics | null, more: { poses?: Graphics[]; frame?: Rectangle; ice?: [number, number] } = {}): KindArt => {
    const rad = MONSTERS[k].radius;
    // the wind-up ring (melee) round its feet, its body's size
    const warn = new Graphics().circle(0, 0, rad + 10).stroke({ width: rad > 30 ? 6 : 4, color: COLORS.enemy, alpha: 1 });
    const b = tex(body, more.frame);
    const poses = (more.poses ?? []).map((g) => tex(g, more.frame));
    const [iw, ih] = more.ice ?? [b.width, b.height];
    const coat = silhouette(b);
    return {
      sheet: null,
      body: b,
      warn: tex(warn),
      roots: roots ? tex(roots) : null,
      poses,
      poseCoats: poses.map(silhouette),
      ice: iceFrame(iw, ih),
      coat,
      summonRing: MONSTERS[k].summon ? summonRing(rad) : null,
    };
  };

  // docs/SPEC-pve-stump-summon.md (placeholder): a green ring a little wider than its body, runes round it, flat on the ground
  const summonRing = (rad: number): Texture => {
    const Rr = rad * 1.55;
    const g = new Graphics();
    g.circle(0, 0, Rr).fill({ color: SUMMON_RING, alpha: 0.16 });
    g.circle(0, 0, Rr - 3).stroke({ width: 5, color: SUMMON_RING, alpha: 0.95 });
    g.circle(0, 0, Rr * 0.72).stroke({ width: 2, color: SUMMON_RING, alpha: 0.6 });
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const x = Math.cos(a) * Rr * 0.86;
      const y = Math.sin(a) * Rr * 0.86;
      g.poly([x, y - 6, x + 4, y, x, y + 6, x - 4, y]).fill({ color: 0xe6ffd0, alpha: 0.9 });
    }
    return tex(g, new Rectangle(-Rr - 4, -Rr - 4, 2 * Rr + 8, 2 * Rr + 8));
  };

  // the body drawn once more through a colour matrix that keeps only its alpha (white where it is opaque), the same frame
  const silhouette = (t: Texture, resolution = 2): Texture => {
    const s = new Sprite(t);
    const f = new ColorMatrixFilter();
    f.matrix = [0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0];
    s.filters = [f];
    const out = r.generateTexture({ target: s, resolution, antialias: true, frame: new Rectangle(0, 0, t.width, t.height) });
    s.destroy();
    f.destroy();
    return out;
  };

  // docs/SPEC-pve-staffs.md §1.7: a chunky block of ice a little bigger than the body, its bottom on the feet (the frame's
  // bottom edge is y = 0, centred on x = 0: anchor 0.5, 1)
  const iceFrame = (bw: number, bh: number): Texture => {
    const W = bw + 12;
    const H = bh + 8;
    const g = new Graphics();
    const pts = [-W / 2, -1.5, -W / 2 - 2, -H * 0.55, -W / 2 + 6, -H, W * 0.08, -H - 3, W / 2 - 5, -H + 4, W / 2 + 2, -H * 0.45, W / 2, -1.5];
    g.poly(pts).fill({ color: ICE_FILL, alpha: 0.42 });
    g.poly(pts).stroke({ width: 2.5, color: ICE_EDGE, alpha: 0.95, join: 'round' });
    // facets: a few light lines across the block
    g.moveTo(-W / 2 + 6, -H).lineTo(-W * 0.12, -H * 0.4).lineTo(W * 0.2, -2).stroke({ width: 1.5, color: 0xffffff, alpha: 0.45 });
    g.moveTo(W * 0.08, -H - 3).lineTo(W * 0.18, -H * 0.55).lineTo(W / 2 + 2, -H * 0.45).stroke({ width: 1.5, color: 0xffffff, alpha: 0.35 });
    g.moveTo(-W * 0.32, -H * 0.82).lineTo(-W * 0.22, -H * 0.62).stroke({ width: 3, color: 0xffffff, alpha: 0.7, cap: 'round' });
    return tex(g, new Rectangle(-W / 2 - 6, -H - 8, W + 12, H + 8));
  };

  // docs/SPEC-pve-monster-art.md §1: a loaded sheet's four cells as textures of the one picture, their silhouettes (the whole
  // sheet drawn once more through the colour matrix, cut the same way), and an ice block for the pose it stands in
  const sheetArt = (k: MonsterKind, sheet: Texture): SheetArt => {
    const def = MONSTER_SHEETS[k];
    const white = silhouette(sheet, 1);
    const cut = (t: Texture): Texture[] =>
      ([0, 1, 2, 3] as const).map((i) => {
        const f = poseFrame(def, i);
        return new Texture({ source: t.source, frame: new Rectangle(f.x, f.y, f.w, f.h) });
      });
    return { poses: cut(sheet), coats: cut(white), ice: iceFrame(WIDTH[k] * 0.92, standHeight(k) * 0.94), scale: sheetScale(k), anchor: sheetAnchor(def) };
  };

  // the contact shadow: a core fading out softly to its edge
  const shadowG = new Graphics();
  for (let i = 16; i >= 1; i--) shadowG.circle(0, 0, SHADOW_TEX_R * (0.5 + (0.5 * i) / 16)).fill({ color: 0xffffff, alpha: 0.1 });

  const mr = MONSTERS.mossling.radius;
  const mos = new Graphics();
  mos.ellipse(0, 2, mr, mr * 0.85).fill(MOSS_DARK);
  mos.ellipse(0, 0, mr - 2, mr * 0.85 - 2).fill(MOSS);
  for (const [x, y, s] of [[-8, -10, 5], [3, -13, 6], [10, -6, 4], [-12, -2, 4]] as const) mos.circle(x, y, s).fill(MOSS_LIGHT);
  for (const sx of [-6, 6]) {
    mos.circle(sx, -1, 4.5).fill(0xffffff);
    mos.circle(sx + 1, 0, 2.2).fill(0x10180f);
  }

  // the stumpback: a wide stump (its radius across), ringed top, glowing eyes in the bark, roots at its foot; symmetric, so
  // the texture's middle is the stump's
  const sr = MONSTERS.stump.radius;
  const st = new Graphics();
  const top = -sr * 1.55;
  st.poly([-sr - 8, 4, -sr * 0.55, -4, sr * 0.55, -4, sr + 8, 4, sr * 0.5, 6, -sr * 0.5, 6]).fill(BARK_DARK);
  st.roundRect(-sr, top, sr * 2, -top, 10).fill(BARK);
  for (const x of [-0.62, -0.25, 0.18, 0.55]) st.rect(sr * x, top + 8, 3, -top - 12).fill({ color: BARK_DARK, alpha: 0.55 });
  st.ellipse(0, top, sr, sr * 0.32).fill(WOOD);
  for (const k of [0.75, 0.5, 0.25]) st.ellipse(0, top, sr * k, sr * 0.32 * k).stroke({ width: 2, color: WOOD_RING, alpha: 0.8 });
  st.ellipse(-sr * 0.45, top + 4, sr * 0.35, 7).fill({ color: MOSS, alpha: 0.9 });
  st.ellipse(sr * 0.45, top + 4, sr * 0.35, 7).fill({ color: MOSS, alpha: 0.9 });
  for (const sx of [-14, 14]) {
    st.ellipse(sx, top + 34, 8, 6).fill(0x1a120a);
    st.ellipse(sx, top + 34, 5, 3.5).fill(0xd8ff7a);
  }
  st.poly([-12, top + 54, 12, top + 54, 8, top + 60, -8, top + 60]).fill(0x1a120a);
  // docs/SPEC-pve-stage2.md §6, the sporebloom (placeholder): two leaves at its foot, a stem, a violet head with eyes in a
  // ring of pink petals; `open` (casting): the petals spread, the head swollen and its middle glowing. Both in one frame.
  const br = MONSTERS.bloom.radius;
  const bloomFrame = new Rectangle(-br - 12, -60, 2 * br + 24, 62);
  const bloom = (open: boolean): Graphics => {
    const g = new Graphics();
    g.ellipse(-11, -3, 13, 5).fill(STEM);
    g.ellipse(11, -3, 13, 5).fill(STEM);
    g.ellipse(0, -1, 7, 3).fill(0x2f5a24);
    g.roundRect(-3, -30, 6, 28, 3).fill(STEM);
    const hy = -38;
    const pr = open ? 15 : 11;
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2 - Math.PI / 2;
      g.ellipse(Math.cos(a) * pr, hy + Math.sin(a) * pr * 0.85, open ? 9 : 7, open ? 6.5 : 5.5).fill(PETAL);
    }
    const hr = open ? 13 : 11;
    g.circle(0, hy, hr + 1.5).fill(BLOOM_DARK);
    g.circle(0, hy, hr).fill(BLOOM);
    if (open) {
      g.circle(0, hy - 4, 6).fill({ color: SPORE_LIGHT, alpha: 0.95 });
      for (const [x, y] of [[-3, -6], [3, -5], [0, -2]] as const) g.circle(x, hy + y, 1.6).fill(0xfff6c0);
    } else for (const [x, y] of [[-4, -6], [3, -7], [0, -3]] as const) g.circle(x, hy + y, 1.8).fill({ color: SPORE_LIGHT, alpha: 0.8 });
    for (const sx of [-4.5, 4.5]) {
      g.circle(sx, hy + 3, 2.6).fill(0xffffff);
      g.circle(sx + 0.6, hy + 3.4, 1.3).fill(0x1a0f1f);
    }
    return g;
  };
  // its roots, spread round its foot while rooted (no red ring: it marks circles from afar, not round itself)
  const bloomRoots = new Graphics();
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2 + 0.3;
    const len = br * (1.3 + (i % 3) * 0.3);
    const mx = Math.cos(a + 0.25) * len * 0.6;
    const my = Math.sin(a + 0.25) * len * 0.6;
    bloomRoots.moveTo(Math.cos(a) * 5, Math.sin(a) * 5).quadraticCurveTo(mx, my, Math.cos(a) * len, Math.sin(a) * len).stroke({ width: 5 - (i % 2), color: 0x6a4a7a, alpha: 0.95, cap: 'round' });
  }
  bloomRoots.circle(0, 0, br * 0.9).fill({ color: SPORE, alpha: 0.18 });

  // the greathorn (placeholder), side on and facing right (the view flips it): a deep body on four legs, a pale belly, a neck
  // up to a head crowned with wide antlers; `low` (telegraph, dash, winded): the head and antlers lowered in front of it. One
  // frame for both, wide enough for the lowered antlers, so the feet stay put when the pose swaps.
  const stagFrame = new Rectangle(-104, -132, 208, 136);
  const stag = (pose: 'up' | 'low' | 'winded'): Graphics => {
    const low = pose !== 'up';
    const g = new Graphics();
    for (const [x, d] of [[-30, 0], [-20, 1], [20, 0], [30, 1]] as const) g.roundRect(x - 3.5, -38, 7, 38, 3).fill(d ? FUR_DARK : FUR);
    for (const x of [-30, -20, 20, 30]) g.rect(x - 4, -4, 8, 4).fill(0x241608);
    g.ellipse(-40, -54, 6, 4).fill(FUR_LIGHT);
    g.ellipse(0, -50, 42, 20).fill(FUR);
    g.ellipse(2, -42, 30, 9).fill(FUR_LIGHT);
    g.ellipse(-6, -58, 28, 7).fill({ color: FUR_DARK, alpha: 0.5 });
    const hx = pose === 'winded' ? 54 : low ? 60 : 50;
    const hy = pose === 'winded' ? -24 : low ? -42 : -84;
    g.poly(low ? [26, -64, 40, -66, hx + 2, hy - 6, hx - 6, hy + 8, 30, -42] : [26, -62, 40, -66, hx + 4, hy - 4, hx - 6, hy + 6, 30, -44]).fill(FUR);
    // winded: the tongue hanging out of its open mouth
    if (pose === 'winded') g.roundRect(hx + 12, hy + 5, 5, 13, 2.5).fill(0xe0607a);
    g.ellipse(hx, hy, 13, 9).fill(FUR);
    g.ellipse(hx + 12, hy + 3, 7, 5).fill(FUR_LIGHT);
    g.circle(hx + 17, hy + 2, 2).fill(0x1a0f08);
    g.ellipse(hx - 6, hy - 9, 5, 3).fill(FUR_DARK);
    g.circle(hx + 3, hy - 2, 2.6).fill(0x1a0f08);
    g.circle(hx + 3.6, hy - 2.6, 1.1).fill(0xff5a3a);
    const antler = (pts: number[], w: number) => {
      g.moveTo(pts[0]!, pts[1]!);
      for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i]!, pts[i + 1]!);
      g.stroke({ width: w, color: ANTLER, cap: 'round', join: 'round' });
    };
    if (pose === 'winded') {
      // hanging: the antlers droop back over the neck
      antler([hx - 4, hy - 8, hx - 18, hy - 22, hx - 30, hy - 30], 5);
      antler([hx - 16, hy - 20, hx - 16, hy - 36], 4);
      antler([hx - 26, hy - 28, hx - 30, hy - 42], 4);
      antler([hx + 2, hy - 8, hx - 4, hy - 26, hx - 2, hy - 42], 4.5);
      antler([hx - 4, hy - 24, hx + 8, hy - 34], 3.5);
    } else if (low) {
      // lowered: the antlers sweep forward, tines out in front
      antler([hx - 2, hy - 8, hx + 18, hy - 22, hx + 40, hy - 24], 5);
      antler([hx + 14, hy - 20, hx + 22, hy - 36], 4);
      antler([hx + 28, hy - 23, hx + 40, hy - 36], 4);
      antler([hx - 6, hy - 6, hx + 12, hy - 10, hx + 36, hy - 4], 4.5);
      antler([hx + 22, hy - 8, hx + 32, hy - 18], 3.5);
    } else {
      antler([hx - 2, hy - 8, hx - 8, hy - 26, hx - 4, hy - 44], 5);
      antler([hx - 7, hy - 22, hx - 22, hy - 32], 4);
      antler([hx - 6, hy - 34, hx + 6, hy - 46], 4);
      antler([hx + 4, hy - 8, hx + 12, hy - 24, hx + 24, hy - 36], 4.5);
      antler([hx + 11, hy - 20, hx + 24, hy - 22], 3.5);
    }
    return g;
  };
  // docs/SPEC-pve-staffs.md §1.7: the vine patch — dark green ground inside, a leafy ring at its edge
  const VR = VINE_TEX_R;
  const vine = new Graphics();
  vine.circle(0, 0, VR - 2).fill({ color: 0x2f6b2a, alpha: 0.35 });
  vine.circle(0, 0, VR * 0.68).stroke({ width: 3, color: 0x7cc24e, alpha: 0.45 });
  vine.circle(0, 0, VR - 6).stroke({ width: 8, color: 0x5f9e45, alpha: 0.95 });
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    vine.ellipse(Math.cos(a) * (VR - 6), Math.sin(a) * (VR - 6), 7, 4).fill({ color: 0x9ad07a, alpha: 0.95 });
  }
  const stems = new Graphics();
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2;
    const p = (k: number, da: number) => [Math.cos(a + da) * VR * k, Math.sin(a + da) * VR * k] as const;
    const [x0, y0] = p(0.95, 0);
    const [cx, cy] = p(0.75, 0.45);
    const [x1, y1] = p(0.42, 0.3);
    stems.moveTo(x0, y0).quadraticCurveTo(cx, cy, x1, y1).stroke({ width: 4, color: 0x7cc24e, alpha: 0.9, cap: 'round' });
    const [lx, ly] = p(0.62, 0.42);
    stems.circle(lx, ly, 4).fill({ color: 0xb6f27a, alpha: 0.95 });
    stems.circle(x1, y1, 3).fill({ color: 0xe6ffc4, alpha: 0.9 });
  }

  // the thunder staff's lightning: a jagged line from (0, 0) to (ZAP_L, 0) — a wide soft glow, the yellow bolt, a white core
  const zap = (seed: number): Texture => {
    let a = seed;
    const rnd = () => ((a = (a * 9301 + 49297) % 233280) / 233280);
    const pts: number[] = [0, 0];
    const n = 9;
    for (let i = 1; i < n; i++) pts.push((ZAP_L * i) / n + (rnd() - 0.5) * 10, (rnd() - 0.5) * 2 * (ZAP_H - 10));
    pts.push(ZAP_L, 0);
    const g = new Graphics();
    const line = (width: number, color: number, alpha: number) => {
      g.moveTo(pts[0]!, pts[1]!);
      for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i]!, pts[i + 1]!);
      g.stroke({ width, color, alpha, join: 'round', cap: 'round' });
    };
    line(14, 0xffd23f, 0.3);
    line(5, 0xffe66d, 1);
    line(2, 0xfffde7, 1);
    // one short branch off the middle
    const bi = 2 * (3 + (seed % 3));
    g.moveTo(pts[bi]!, pts[bi + 1]!).lineTo(pts[bi]! + 26, pts[bi + 1]! + (seed % 2 ? 14 : -14)).stroke({ width: 2.5, color: 0xffe66d, alpha: 0.8, cap: 'round' });
    return tex(g, new Rectangle(0, -ZAP_H, ZAP_L, 2 * ZAP_H));
  };

  const markG = new Graphics();
  markG.circle(0, 0, 13).stroke({ width: 6, color: 0x1a1406, alpha: 0.9 });
  markG.circle(0, 0, 13).stroke({ width: 3, color: 0xffe66d, alpha: 1 });
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const ln = (w: number, c: number) => markG.moveTo(Math.cos(a) * 9, Math.sin(a) * 9).lineTo(Math.cos(a) * 20, Math.sin(a) * 20).stroke({ width: w, color: c, cap: 'round' });
    ln(6, 0x1a1406);
    ln(3, 0xffe66d);
  }
  markG.poly([-5, -3, 5, -3, 0, 6]).fill(0xfffde7);

  const ringG = new Graphics();
  ringG.circle(0, 0, RING_TEX_R - 3).fill({ color: 0xffe66d, alpha: 0.12 });
  ringG.circle(0, 0, RING_TEX_R - 3).stroke({ width: 5, color: 0xffe66d, alpha: 0.95 });
  ringG.circle(0, 0, RING_TEX_R * 0.6).stroke({ width: 2, color: 0xfffde7, alpha: 0.6 });

  const sparkG = new Graphics();
  sparkG.poly([0, -8, 2, -2, 8, 0, 2, 2, 0, 8, -2, 2, -8, 0, -2, -2]).fill(0xffe66d);
  sparkG.circle(0, 0, 2).fill(0xffffff);

  // docs/SPEC-pve-stage2.md §6: a circle marked by a sporebloom — a violet ring with a ring of spores inside it; drawn flat,
  // the circle's size, and tightened by scale
  const sporeMark = new Graphics();
  sporeMark.circle(0, 0, R).fill({ color: SPORE, alpha: 0.26 });
  sporeMark.circle(0, 0, R - 4).stroke({ width: 8, color: SPORE, alpha: 1 });
  sporeMark.circle(0, 0, R - 4).stroke({ width: 2.5, color: SPORE_LIGHT, alpha: 0.95 });
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const k = i % 2 ? 0.66 : 0.5;
    sporeMark.circle(Math.cos(a) * R * k, Math.sin(a) * R * k, i % 2 ? 6 : 4.5).fill({ color: SPORE_LIGHT, alpha: 1 }).stroke({ width: 1.5, color: 0x5a2a7a, alpha: 0.9 });
  }
  // the charge's line: a red strip with bright edges, an arrow, and an X in a ring where the dash ends
  const strip = new Graphics();
  strip.rect(0, -LINE_TEX_H, LINE_TEX_L, 2 * LINE_TEX_H).fill({ color: CHARGE_RED, alpha: 0.42 });
  strip.rect(0, -LINE_TEX_H, LINE_TEX_L, 5).fill({ color: CHARGE_RED, alpha: 1 });
  strip.rect(0, LINE_TEX_H - 5, LINE_TEX_L, 5).fill({ color: CHARGE_RED, alpha: 1 });
  const arrow = new Graphics();
  arrow.poly([-12, -18, 6, 0, -12, 18, -4, 0]).fill({ color: CHARGE_HOT, alpha: 1 });
  arrow.poly([-12, -18, 6, 0, -12, 18, -4, 0]).stroke({ width: 2, color: 0x5a0d06, alpha: 0.9, join: 'round' });
  const endR = MONSTERS.stag.radius + 8;
  const end = new Graphics();
  end.circle(0, 0, endR).fill({ color: CHARGE_RED, alpha: 0.22 });
  end.circle(0, 0, endR).stroke({ width: 5, color: CHARGE_RED, alpha: 1 });
  for (const a of [Math.PI / 4, -Math.PI / 4]) {
    end.moveTo(-Math.cos(a) * endR * 0.65, -Math.sin(a) * endR * 0.65).lineTo(Math.cos(a) * endR * 0.65, Math.sin(a) * endR * 0.65).stroke({ width: 6, color: CHARGE_HOT, cap: 'round' });
  }

  // the charge's moments (CHARGE_FX): a thick white ring with a thin one inside it; a soft white disc (layers of low alpha);
  // a streak thick and bright at its head (right) thinning to nothing; a skid mark, ragged dark earth, fading out to its tail
  const shock = new Graphics();
  shock.circle(0, 0, SHOCK_TEX_R - 6).stroke({ width: 10, color: 0xffffff, alpha: 0.9 });
  shock.circle(0, 0, SHOCK_TEX_R - 6).stroke({ width: 3, color: 0xffffff, alpha: 1 });
  shock.circle(0, 0, SHOCK_TEX_R * 0.62).stroke({ width: 3, color: 0xffffff, alpha: 0.5 });
  const flare = new Graphics();
  for (let i = 8; i >= 1; i--) flare.circle(0, 0, (FLARE_TEX_R * i) / 8).fill({ color: 0xffffff, alpha: 0.13 });
  const streak = new Graphics();
  streak.poly([0, 0, STREAK_TEX_L - 10, -3, STREAK_TEX_L, 0, STREAK_TEX_L - 10, 3]).fill({ color: 0xffffff, alpha: 0.85 });
  const skid = new Graphics();
  for (let i = 0; i < 8; i++) {
    const x0 = (SKID_TEX_L * i) / 8;
    const k = i / 7;
    const h = SKID_TEX_H * (0.4 + 0.6 * k) * (i % 2 ? 0.85 : 1);
    // churned light earth along its edges, a dark groove inside
    skid.rect(x0, -h, SKID_TEX_L / 8 + 1, 2 * h).fill({ color: 0xa08058, alpha: 0.2 + 0.55 * k });
    skid.rect(x0, -h * 0.6, SKID_TEX_L / 8 + 1, 1.2 * h).fill({ color: 0x1e140a, alpha: 0.35 + 0.6 * k });
  }

  // docs/SPEC-pve-vision.md §1: a spore in flight — soft violet layers round a bright core
  const spore = new Graphics();
  for (let i = 6; i >= 1; i--) spore.circle(0, 0, (SPORE_TEX_R * i) / 6).fill({ color: SPORE, alpha: 0.16 });
  spore.circle(0, 0, SPORE_TEX_R * 0.5).fill({ color: SPORE_LIGHT, alpha: 1 });
  spore.circle(-2, -2, SPORE_TEX_R * 0.16).fill({ color: 0xffffff, alpha: 1 });

  const sq = (R: number) => new Rectangle(-R, -R, 2 * R, 2 * R);
  return {
    shock: tex(shock, sq(SHOCK_TEX_R)),
    flare: tex(flare, sq(FLARE_TEX_R)),
    streak: tex(streak, new Rectangle(0, -4, STREAK_TEX_L, 8)),
    skid: tex(skid, new Rectangle(0, -SKID_TEX_H, SKID_TEX_L, 2 * SKID_TEX_H)),
    ring: tex(ring),
    glow: tex(glow),
    sweep: tex(sweep, sq(SWEEP_TEX_R)),
    soft: tex(soft, sq(SOFT_TEX_R)),
    sporeMark: tex(sporeMark, sq(R)),
    spore: tex(spore, sq(SPORE_TEX_R)),
    chargeStrip: tex(strip, new Rectangle(0, -LINE_TEX_H, LINE_TEX_L, 2 * LINE_TEX_H)),
    chargeArrow: tex(arrow, new Rectangle(-14, -20, 22, 40)),
    chargeEnd: tex(end, sq(endR + 4)),
    scorch: tex(scorch),
    vine: tex(vine, sq(VR)),
    vineStems: tex(stems, sq(VR)),
    zap0: zap(11),
    zap1: zap(23),
    zap2: zap(37),
    thunderMark: tex(markG, sq(22)),
    thunderRing: tex(ringG, sq(RING_TEX_R)),
    stunSpark: tex(sparkG, sq(9)),
    shadow: tex(shadowG, sq(SHADOW_TEX_R)),
    sheetArt,
    kinds: {
      mossling: kind('mossling', mos, null),
      stump: kind('stump', st, null),
      bloom: kind('bloom', bloom(false), bloomRoots, { poses: [bloom(true)], frame: bloomFrame }),
      // the ice block round its body and legs, not round the whole (wide) frame
      stag: kind('stag', stag('up'), null, { poses: [stag('low'), stag('winded')], frame: stagFrame, ice: [130, 120] }),
    },
  };
}

/** A monster's HP bar: its height and the gap over the head (screen units, before the label scale). */
const HP_BAR_H = 6;
const HP_BAR_GAP = 4;

/**
 * A monster standing on the tilted ground: the view's origin is its feet (its footprint's centre, projected). The contact
 * shadow, the wind-up ring and the roots lie flat on the ground there; the body and the HP bar stand up from it, not
 * flattened. docs/SPEC-pve-monster-art.md: the body is a pose of its kind's painted sheet (`setArt`, the moment the sheet
 * is in — its placeholder until then, or for good if the sheet is missing), as wide as the placeholder was; every size
 * comes from its own kind: a stumpback is more than twice a mossling.
 */
class MonsterView extends Container {
  readonly shadow: Sprite;
  readonly body: Sprite;
  readonly warn: Sprite;
  readonly roots: Sprite | null;
  /** docs/SPEC-pve-stump-summon.md: the summon's ring round its feet (kinds that summon). */
  readonly summonRing: Sprite | null;
  /** docs/SPEC-pve-full-view.md §5: ms since it was first drawn (it comes in over APPEAR_MS, `appearK`; summoned: it rises instead). */
  appearMs = 0;
  /** Server time this view was made (a run taken back mid-dash): a dash's afterimages and streaks start no earlier. */
  madeAt = 0;
  /** docs/SPEC-pve-staffs.md §1.7: the ice frame (frozen) and the stun's ring of sparks over the head. */
  readonly ice: Sprite;
  readonly coat: Sprite;
  readonly stun = new Container();
  readonly hpBack = new Sprite(Texture.WHITE);
  readonly hpFill = new Sprite(Texture.WHITE);
  readonly plate: NamePlate;
  /** The pictures it is drawn from now: its kind's sheet, or null (the placeholder). */
  private sheet: SheetArt | null | undefined = undefined;
  private poses: Texture[] = [];
  private coats: Texture[] = [];
  pose: PoseIndex = 0;
  /** A cell's px → its units (1 for the placeholder); the body's feet this far under the view's origin. */
  unit = 1;
  footY = 0;
  /** The height it stands at, in its own units (inside the view, which is ACTOR_K big); `bodyH`, `bodyMid` are in the stage's. */
  localH = 0;
  bodyH = 0;
  /** The middle of the body over the feet (screen units, negative: up); bolts aim there. */
  bodyMid = 0;
  /** How high its HP bar and name start over its feet now (its units): eased after the pose's own height (`plateHeight`). */
  topH = 0;
  readonly barW: number;
  lastX = NaN;
  facing = 1;
  /** ms since a bolt hit it (the white flash, the flinch away from the blow — `hitX`, `hitY` — and the hit pose), or -1. */
  hitMs = -1;
  hitX = 0;
  hitY = 0;
  /** ms since its blow landed (the lunge along `lungeX`, `lungeY`), or -1. */
  lungeMs = -1;
  lungeX = 0;
  lungeY = 0;
  /** ms since its spore left (a sporebloom's cast: its pose and its recoil), or -1. */
  castMs = -1;
  /** ms left rising out of the ground (summoned). */
  rise = 0;
  /** Frozen as last drawn; ms left of the ice frame forming. */
  frozen = false;
  iceIn = 0;
  /** Screen y of the top of what stands over it (its name, else its HP bar or head), as last drawn: a thunder mark goes over it. */
  headTop = 0;
  /** ms to the next breath puff while winded; the server time of its last afterimage. */
  breathIn = 0;
  ghostAt = 0;
  /**
   * docs/SPEC-pve-stage2.md §6, a greathorn's charge (CHARGE_FX): the telegraph it is pawing in (its `dashAt`) and the scrapes
   * done; the dash whose start was shown (its `move.at`), its last streak (server time), and its way on screen (a unit
   * vector); when its winded stance began (the stumble), or -1.
   */
  pawLine = 0;
  pawN = 0;
  dashSeen = -1;
  streakAt = 0;
  dashX = 1;
  dashY = 0;
  stumbleAt = -1;
  constructor(
    readonly kind: MonsterKind,
    art: KindArt,
    shadow: Texture,
    name: string,
    tilt: number,
    stunSpark: Texture,
  ) {
    super();
    // §2: the contact shadow — soft, blue-violet, about the body's width, flattened by the ground's slant
    this.shadow = new Sprite(shadow);
    this.shadow.anchor.set(0.5);
    this.shadow.tint = SHADOW_TINT;
    this.shadow.alpha = SHADOW_ALPHA;
    this.setShadow(tilt, 1);
    this.body = new Sprite(art.body);
    this.warn = new Sprite(art.warn);
    this.warn.anchor.set(0.5);
    this.warn.visible = false;
    if (art.roots) {
      this.roots = new Sprite(art.roots);
      this.roots.anchor.set(0.5);
      this.roots.visible = false;
    } else this.roots = null;
    if (art.summonRing) {
      this.summonRing = new Sprite(art.summonRing);
      this.summonRing.anchor.set(0.5);
      this.summonRing.visible = false;
    } else this.summonRing = null;
    this.ice = new Sprite(art.ice);
    this.ice.anchor.set(0.5, 1);
    this.ice.visible = false;
    this.coat = new Sprite(art.coat);
    this.coat.tint = FROST_COAT;
    this.coat.visible = false;
    this.stun.visible = false;
    for (let i = 0; i < STUN_SPARKS; i++) {
      const sp = new Sprite(stunSpark);
      sp.anchor.set(0.5);
      this.stun.addChild(sp);
    }
    const bw = (this.barW = MONSTERS[kind].radius * 2);
    this.hpBack.tint = 0x1a1010;
    this.hpBack.width = bw + 2;
    this.hpBack.height = HP_BAR_H;
    this.hpFill.tint = COLORS.enemy;
    this.hpFill.width = bw;
    this.hpFill.height = HP_BAR_H - 2;
    this.hpBack.visible = this.hpFill.visible = false;
    this.addChild(this.shadow, ...(this.roots ? [this.roots] : []), ...(this.summonRing ? [this.summonRing] : []), this.warn, this.body, this.coat, this.ice, this.stun, this.hpBack, this.hpFill);
    this.plate = new NamePlate(name, 'monster');
    this.scale.set(ACTOR_K);
    this.setArt(art);
    this.topH = this.localH;
    this.setBar(1);
  }

  /**
   * What it is drawn from: its kind's sheet once that is in (`art.sheet`), else the placeholder — the textures, the feet's
   * place in them and its heights. Called every frame (a sheet may come in while it stands there); does nothing unless
   * that changed.
   */
  setArt(art: KindArt): void {
    if (this.sheet === art.sheet) return;
    const sh = (this.sheet = art.sheet);
    this.poses = sh ? sh.poses : [art.body, ...art.poses];
    this.coats = sh ? sh.coats : [art.coat, ...art.poseCoats];
    this.unit = sh ? sh.scale : 1;
    this.footY = sh ? 0 : BODY_FOOT;
    const a = sh ? sh.anchor : { x: 0.5, y: 1 };
    this.body.anchor.set(a.x, a.y);
    this.coat.anchor.set(a.x, a.y);
    this.ice.texture = sh ? sh.ice : art.ice;
    this.localH = sh ? standHeight(this.kind) : art.body.height - BODY_FOOT;
    this.bodyH = this.localH * ACTOR_K;
    this.bodyMid = sh ? (-this.localH / 2) * ACTOR_K : (BODY_FOOT - art.body.height / 2) * ACTOR_K;
    this.setPose(this.pose);
  }

  /** Painted (its sheet is in), not the placeholder. */
  get painted(): boolean {
    return !!this.sheet;
  }

  /** Swap to pose `i` of the table (dungeon/monsterArt.ts `poseFor`): the texture only, on the GPU (its silhouette with it). */
  setPose(i: PoseIndex): void {
    this.pose = i;
    const n = this.sheet ? i : placeholderPose(this.kind, i);
    const t = this.poses[n] ?? this.poses[0]!;
    if (this.body.texture !== t) this.body.texture = t;
    const c = this.coats[n] ?? this.coats[0]!;
    if (this.coat.texture !== c) this.coat.texture = c;
  }

  /** How high the plates start over the feet in the pose shown (its units): the pose's own height, never under the standing one. */
  plateTarget(): number {
    return this.sheet ? plateHeight(this.kind, this.pose) : this.localH;
  }

  /** The top of the picture shown over the feet (its units): the stun's sparks go round it. */
  poseTop(): number {
    return this.sheet ? poseHeight(this.kind, this.pose) : this.localH;
  }

  /** The contact shadow at the ground's slant, `k` of its size (growing as a summoned one rises, shrinking as it falls). */
  setShadow(tilt: number, k: number): void {
    const sh = shadowOf(this.kind, tilt);
    this.shadow.position.set(sh.dx, sh.dy);
    this.shadow.scale.set((sh.w * k) / (2 * SHADOW_TEX_R), (sh.h * k) / (2 * SHADOW_TEX_R));
  }

  /** The HP bar right over the head (`topH`, `riseK` of it while it rises out of the ground). */
  setBar(riseK: number): void {
    const y = -this.topH * riseK - HP_BAR_GAP - HP_BAR_H;
    this.hpBack.position.set(-this.barW / 2 - 1, y);
    this.hpFill.position.set(-this.barW / 2, y + 1);
  }
}

/** docs/SPEC-pve-stage2.md §6: a greathorn's line on the ground — strip, the telegraph's progress along it, arrows, the end mark. */
interface ChargeView {
  root: Container;
  strip: Sprite;
  fill: Sprite;
  arrows: Sprite[];
  end: Sprite;
  /** The line it was made for (a new telegraph is a new line). */
  dashAt: number;
}

/** docs/SPEC-pve-staffs.md §1.7: a vine patch on screen — a container flat on the ground (scaled by the tilt), its stems turning inside it. */
interface VinePatch {
  root: Container;
  base: Sprite;
  stems: Sprite;
  /** Awake as last drawn (a wake gives a little swell). */
  awake: boolean;
  swell: number;
}

/** docs/SPEC-pve-staffs.md §1.7: the thunder ultimate's mark — over the marked monster's head, and a ring closing on its feet. */
interface ThunderMark {
  top: Sprite;
  ring: Sprite;
}

/**
 * A picture on screen for a moment: a lightning (the thunder staff's flash or strike — it flickers between its shapes and
 * fades), or one that grows and fades (the strike's ring on the ground, an ice frame bursting off a shattered monster).
 */
interface Zap {
  s: Sprite;
  age: number;
  ms: number;
  bolt: boolean;
  /** Its scale at the start; a growing one ends `grow` times bigger. */
  sx: number;
  sy: number;
  grow: number;
  /** Its alpha at the start (it fades from there). */
  a: number;
}

/** docs/SPEC-pve-vision.md §1: a spore's flight on screen — its head and its trail (one texture, moved on the GPU). */
interface Flight {
  head: Sprite;
  trail: Sprite[];
}

/**
 * M2 §5: the boss's big HP bar, top centre (screen units of the frame), its name written on it. Kept to the frame's top
 * strip; docs/SPEC-pve-full-view.md §4: it comes with the boss's `dgSpawn` (as it enters).
 */
const BOSS_W = 560;
const BOSS_H = 20;
const BOSS_Y = 8;
/** Names keep below this while the bar shows (its frame included). */
const BOSS_BOTTOM = BOSS_Y + BOSS_H + 8;

class BossBar extends Container {
  private readonly title = new Text({ text: '', style: new TextStyle({ fontFamily: FONT_GAME, fontSize: 16, fontWeight: '700', fill: 0xfff4e0, stroke: { color: 0x0b1410, width: 4, join: 'round' } }) });
  private readonly back = new Sprite(Texture.WHITE);
  private readonly trail = new Sprite(Texture.WHITE);
  private readonly fill = new Sprite(Texture.WHITE);
  private shown = -1;
  private trailK = 1;
  constructor() {
    super();
    const x0 = (WORLD_W - BOSS_W) / 2;
    this.title.anchor.set(0.5);
    this.title.position.set(WORLD_W / 2, BOSS_Y + BOSS_H / 2);
    this.back.tint = 0x1a1010;
    this.back.position.set(x0 - 3, BOSS_Y - 3);
    this.back.width = BOSS_W + 6;
    this.back.height = BOSS_H + 6;
    for (const s of [this.trail, this.fill]) {
      s.position.set(x0, BOSS_Y);
      s.height = BOSS_H;
    }
    this.trail.tint = 0xffe0b0;
    this.fill.tint = COLORS.enemy;
    this.addChild(this.back, this.trail, this.fill, this.title);
    this.visible = false;
  }

  update(m: DgMonster | null, dt: number): void {
    this.visible = !!m;
    if (!m) {
      this.shown = -1;
      return;
    }
    if (this.shown !== m.id) {
      this.shown = m.id;
      this.trailK = m.hp / m.hpMax;
    }
    const label = i18n.t.dungeon.monster[m.kind];
    if (this.title.text !== label) this.title.text = label;
    const k = Math.max(0, Math.min(1, m.hp / m.hpMax));
    this.fill.width = BOSS_W * k;
    // the lost part lingers light for a moment, then shrinks after it
    this.trailK = this.trailK > k ? Math.max(k, this.trailK - dt / 900) : k;
    this.trail.width = BOSS_W * this.trailK;
  }
}

/**
 * docs/SPEC-pve-m1-slice.md §2.2, docs/SPEC-pve-m2-stage1.md §5: the dungeon's stage — the ground seen at a slant
 * (dungeon/camera.ts), the circles, the monsters, my wizard (the match's PlayerView, hints from SelfInput), bolts (the
 * match's Projectiles, chasing their monster), scorches, damage numbers; the boss's big HP bar, the inscription and the woken
 * circle; docs/SPEC-pve-staffs.md §1.7: frost stacks and the freeze on a monster (its tint, the ice frame, the shatter), the
 * stun's sparks, the thunder staff's flash and its ultimate's mark and strike, the vine patches asleep or awake;
 * docs/SPEC-pve-stage2.md §6: the sporebloom (rooting, casting, uprooting), its violet spore marks and their fall, the greathorn
 * (its red line, the dash and its afterimages, winded) and the big bar for the stage's own boss; docs/SPEC-pve-stump-summon.md:
 * the stumpback's summon (its glow and ring); docs/SPEC-pve-vision.md §1–§2: the camera's frame, the spores' flights;
 * docs/SPEC-pve-full-view.md: no light and no fog — every monster is drawn whole, with its bar and its name, wherever it is
 * (placeholder art, each picture drawn once). Its own Pixi application on its own canvas:
 * GameScene is neither imported nor touched. Everything is drawn from the model (a monster where `moveAt` puts it, M2 §3.4);
 * nothing here decides a rule.
 *
 * The model is in world units (the server's flat ground); the stage draws the ground in a layer of its own (`fieldC`) in world
 * units across and world units × tilt down, which the camera places and scales in the `WORLD_W × WORLD_H` frame (`P` is a
 * ground point there). Things lying on the ground (the ground, rings, scorches, shadows, the wind-up ring) are flattened by the
 * tilt; things standing (the wizard, monsters, bars, names, numbers) are not, and stand on their feet. The boss bar and the
 * inscription are on the frame itself (`hud`).
 */
export class DungeonScene {
  readonly app = new Application();
  private art!: Art;
  private cam: Camera;
  /** The run's ground (world units). */
  private field: { w: number; h: number };
  private readonly world = new Container();
  /**
   * docs/SPEC-pve-vision.md §2: everything on the ground, in the ground's own units (world units across, × tilt down: a point
   * (x, y) at (x, y × tilt)), placed and scaled by the camera (`groundLayer`) — the frame's scale shrinks it all at once. Names,
   * my bars and hints and the numbers are scaled back up inside it (`labelScale`): they keep their size on screen.
   */
  private readonly fieldC = new Container();
  private readonly ground = new Graphics();
  /** GROUND_ART: the painted ground over the frame, and the stage's overlay on it (empty until loaded). */
  private readonly groundArt = new Sprite(Texture.EMPTY);
  private readonly groundOverlay = new Sprite(Texture.EMPTY);
  private artStage: StageId;
  /** CIRCLE_ART once loaded (null: the placeholder ring). */
  private circleTex: Texture | null = null;
  private destroyed = false;
  /** The woken circle's light over the ground (additive; its alpha rises once). */
  private readonly groundLight = new Sprite(Texture.WHITE);
  private readonly vineLayer = new Container();
  private readonly scorchLayer = new Container();
  private readonly circleLayer = new Container();
  /**
   * docs/SPEC-pve-stage2.md §6: marks lying flat on the ground in world units (the sporeblooms' marks, the greathorns' lines):
   * the container itself is the camera's tilt (y × tilt), so a line at any angle lies on the ground.
   */
  private readonly groundFlat = new Container();
  private readonly sporeMarks = new Map<number, Sprite>();
  private readonly lines = new Map<number, ChargeView>();
  /** docs/SPEC-pve-vision.md §1: the spores in the air (over the actors). */
  private readonly flightLayer = new Container();
  private readonly flights = new Map<number, Flight>();
  /** A dash's afterimages: each where the dash was at server time `at` (`moveAt`), fading by server time. */
  private readonly ghosts: { s: Sprite; at: number }[] = [];
  /**
   * docs/SPEC-pve-stage2.md §6, the charge's moments (CHARGE_FX): sprites that grow `grow` times and fade from alpha `a` over
   * `ms` from server time `at` (streaks, the impact ring and flash, skid marks), already placed in their layers.
   */
  private readonly stamps: { s: Sprite; at: number; ms: number; a: number; sx: number; sy: number; grow: number }[] = [];
  /** The screen shake (server time it started, ms, px of the window) and where the frame stands without it (`fit`). */
  private shakeAt = 0;
  private shakeMs = 0;
  private shakeAmp = 0;
  private worldX = 0;
  private worldY = 0;
  /** My wizard knocked along a dash that hit it (server time, its way in screen units, where it stood), or null. */
  private knock: { at: number; dx: number; dy: number; x: number; y: number } | null = null;
  /** Things lying on the ground over the circles, under the actors (the thunder mark's ring, the strike's flash). */
  private readonly groundFx = new Container();
  /** The wizard and the monsters, in front of one another by where their feet are. */
  private readonly actorLayer = new Container({ sortableChildren: true });
  private readonly plateLayer = new Container({ sortableChildren: true });
  /** The monsters' names, over everything else on the ground (the circles' names, the bodies, the effects, the numbers). */
  private readonly monsterPlateLayer = new Container({ sortableChildren: true });
  /** The thunder staff's lightning (over the actors), and the thunder marks over the heads (under the names). */
  private readonly zapLayer = new Container();
  private readonly markLayer = new Container();
  private readonly hud = new Container();
  private readonly bossBar = new BossBar();
  private inscriptionView: InscriptionView | null = null;
  private particles!: Particles;
  private projectiles!: Projectiles;
  private readonly selfInput = new SelfInput();
  private readonly floaters = new FloatingText();
  private wizard: PlayerView | null = null;
  private readonly circles = new Map<number, { ring: Sprite; glow: Sprite; plate: NamePlate }>();
  private readonly monsters = new Map<number, MonsterView>();
  /** docs/SPEC-pve-monster-art.md §4: the felled, falling (ms into it; their alpha, body shift and scale when they fell). */
  private readonly fallen: { v: MonsterView; ms: number; alpha: number; x: number; sx: number; sy: number }[] = [];
  private readonly scorches = new Map<number, Sprite>();
  private readonly vines = new Map<number, VinePatch>();
  private readonly marks = new Map<number, ThunderMark>();
  private readonly zaps: Zap[] = [];
  /** Monsters summoned (rising out of the ground) whose view is not made yet. */
  private readonly rising = new Set<number>();
  /** Where monsters that left were last drawn (world units; a bolt still flying at one lands there). */
  private readonly lastSeen = new Map<number, { x: number; y: number }>();
  private readonly gonePlace = new Map<number, MonsterKind>();
  private readonly tmpIsland = new Map<number, Island>();
  /** The circle woken (server time it started), or 0. */
  private restoreAt = 0;
  /**
   * docs/SPEC-pve-run-polish.md §3, the purification under way: a ring of light per circle (grown, never redrawn), how far
   * they grow, the motes still to rise (by when the light reaches them), what has been done.
   */
  private purify: { rings: Sprite[]; r: number; motes: { x: number; y: number; at: number }[]; next: number; gold: number; left: boolean; flashed: boolean } | null = null;
  /** The scroll's picture once loaded. */
  private scrollTex: Texture | null = null;
  /** docs/SPEC-pve-flawless.md §4: the seal's picture once loaded (the scroll's stamp), the gem's two pictures (drawn once, then only moved, scaled and faded). */
  private sealTex: Texture | null = null;
  private readonly gem = new Container();
  private readonly gemWhole = new Sprite(Texture.EMPTY);
  private readonly gemBroken = new Sprite(Texture.EMPTY);
  /** prefers-reduced-motion, read once (as SkyFx): the gem goes without its shatter. */
  private readonly calm = typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  /** `coverScale` of the window: how much the painted ground grows about the frame's middle to cover it. */
  private cover = 1;
  /** The window's scale (screen px per frame unit). */
  private scale = 1;
  /** How big names are in frame units (as before the camera drew the ground smaller), and that in the ground layer's units. */
  private frameLabel = 1;
  private labelScale = 1;
  private emberAcc = 0;
  private leafAcc = 0;
  /** The wizard's HP as last drawn, and vine lifesteal not shown yet (a +n now and then, §1.5). */
  private prevHp = -1;
  private healAcc = 0;
  private healShownAt = 0;
  private readonly tmpP = { x: 0, y: 0 };
  private stop: (() => void) | null = null;
  private prevStar: Renderer | null = null;

  /** `stage`: the one picked on the page (its circles and field set the camera until a run's welcome says its own, `setRun`). */
  constructor(stage: StageId) {
    const def = STAGES[stage];
    this.artStage = stage;
    this.field = def.field;
    this.cam = camera(def.circles);
  }

  /**
   * docs/SPEC-pve-vision.md §2, docs/SPEC-pve-full-view.md §2, once per welcome: the run's camera (its circles) and the ground
   * of its field (drawn again only for another field).
   */
  private setRun(stage: StageId, circles: readonly { x: number; y: number }[]): void {
    const { field } = STAGES[stage];
    const newField = field.w !== this.field.w || field.h !== this.field.h;
    if (stage !== this.artStage) {
      this.artStage = stage;
      this.loadGroundArt();
    }
    this.field = field;
    this.cam = camera(circles);
    if (newField) {
      this.ground.clear();
      this.drawGround();
    }
    this.placeGround();
    this.applyLabels();
  }

  /** What follows the camera and the field: the ground layer's place and scale, the woken circle's light, the flat marks' tilt. */
  private placeGround(): void {
    const g = groundLayer(this.cam);
    this.fieldC.position.set(g.x, g.y);
    this.fieldC.scale.set(g.scale);
    this.groundLight.position.set(0, 0);
    this.groundLight.width = this.field.w;
    this.groundLight.height = this.field.h * this.cam.tilt;
    this.groundFlat.position.set(0, 0);
    this.groundFlat.scale.set(1, this.cam.tilt);
    // GROUND_ART: the whole WORLD_W × WORLD_H frame, grown about its middle to cover the window, in the ground layer's units
    const r = coverRect(this.cover, WORLD_W, WORLD_H);
    for (const s of [this.groundArt, this.groundOverlay]) {
      s.position.set((r.x - g.x) / g.scale, (r.y - g.y) / g.scale);
      s.width = r.w / g.scale;
      s.height = r.h / g.scale;
    }
  }

  /** GROUND_ART for the stage on screen: loaded once (tier 5, the scheduler's cache); a stage changed meanwhile wins. */
  private loadGroundArt(): void {
    const stage = this.artStage;
    const { base, overlay } = GROUND_ART[stage];
    const put = (s: Sprite, file: string | undefined) => {
      s.texture = Texture.EMPTY;
      if (!file) return;
      loadBackgroundTexture(file).then(
        (t) => {
          if (this.destroyed || this.artStage !== stage) return;
          s.texture = t;
          this.placeGround(); // the sprite's size is set against its texture's
        },
        () => {}, // missing art: the placeholder ground stays
      );
    };
    put(this.groundArt, base);
    put(this.groundOverlay, overlay);
  }

  /** Where a ground point (world units) is drawn in the ground layer. */
  private P(x: number, y: number): { x: number; y: number } {
    return { x, y: y * this.cam.tilt };
  }

  /** A point of the frame (frame units) in the ground layer's units (window edges, the boss bar). */
  private local(fx: number, fy: number): { x: number; y: number } {
    return { x: (fx - this.fieldC.x) / this.fieldC.scale.x, y: (fy - this.fieldC.y) / this.fieldC.scale.y };
  }

  /** The top of the window (frame units; above the frame when the window is taller than it). */
  private windowTopFrame(): number {
    return -this.world.y / this.scale;
  }

  async init(host: HTMLElement): Promise<void> {
    // the circles' carved names (NamePlate 'circle') are in Alegreya: a Pixi text is drawn once, so the face must be in first
    await document.fonts?.load("500 26px 'Alegreya'").catch(() => undefined);
    await this.app.init({
      resizeTo: host,
      background: GROUND,
      antialias: false,
      roundPixels: false,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      autoDensity: true,
      autoStart: false,
    });
    // scene/frameLoop.ts: a moment between two frames (the teleport's pictures) is drawn by the stage's renderer; while this page
    // is open that is this one (a render texture only works in the renderer that drew it). Given back in destroy().
    this.prevStar = starRenderer();
    setStarRenderer(this.app.renderer);
    host.appendChild(this.app.canvas);
    this.app.canvas.style.display = 'block';
    this.art = makeArt(this.app.renderer);
    this.particles = new Particles(this.app.renderer);
    this.projectiles = new Projectiles(this.particles);
    this.drawGround();
    this.groundLight.tint = 0xffe9a0;
    this.groundLight.blendMode = 'add';
    this.placeGround();
    this.groundLight.alpha = 0;
    this.selfInput.visible = false;
    this.hud.addChild(this.bossBar);
    this.zapLayer.blendMode = 'add';
    this.groundFx.blendMode = 'add';
    // bottom to top: the ground and what lies on it (vine patches, scorches, the marks and lines, the circles), the actors, my
    // bolts and the effects, the spores' flights, then the names and the numbers (docs/SPEC-pve-full-view.md §1: no fog between)
    this.loadGroundArt();
    loadBackgroundTexture(CIRCLE_ART.file).then(
      (t) => {
        if (this.destroyed) return;
        this.circleTex = t;
        for (const v of this.circles.values()) v.ring.texture = t;
      },
      () => {}, // missing art: the placeholder ring stays
    );
    // docs/SPEC-pve-monster-art.md §1: the monsters' pose sheets — each kind is painted from the moment its own is in (a
    // missing one, or one that is not the size the build wrote: that kind keeps its placeholder)
    for (const kind of Object.keys(MONSTER_SHEETS) as MonsterKind[]) {
      const def = MONSTER_SHEETS[kind];
      loadSpriteTexture(def.file).then(
        (t) => {
          if (this.destroyed || t.width !== def.cell[0] * 4 || t.height !== def.cell[1]) return;
          this.art.kinds[kind].sheet = this.art.sheetArt(kind, t);
        },
        () => {},
      );
    }
    // docs/SPEC-pve-flawless.md §4: the seal and the gem (missing art: no stamp, no gem — nothing else changes)
    loadSpriteTexture(SEAL_FILE).then(
      (t) => {
        if (this.destroyed) return;
        this.sealTex = t;
        this.inscriptionView?.setStamp(t);
      },
      () => {},
    );
    for (const [i, file] of GEM_FILES.entries()) {
      loadSpriteTexture(file).then(
        (t) => {
          if (this.destroyed) return;
          const s = i === 0 ? this.gemWhole : this.gemBroken;
          s.texture = t;
        },
        () => {},
      );
    }
    this.gemWhole.anchor.set(0.5);
    this.gemBroken.anchor.set(0.5);
    this.gem.addChild(this.gemWhole, this.gemBroken);
    this.gem.visible = false;
    loadSpriteTexture(SCROLL_FILE).then(
      (t) => {
        if (this.destroyed) return;
        this.scrollTex = t;
        this.inscriptionView?.setScroll(t);
      },
      () => {}, // missing art: the code-drawn sheet stays
    );
    this.fieldC.addChild(
      this.ground,
      this.groundArt,
      this.groundOverlay,
      this.groundLight,
      this.vineLayer,
      this.scorchLayer,
      this.groundFlat,
      this.circleLayer,
      this.groundFx,
      this.actorLayer,
      this.projectiles,
      this.zapLayer,
      this.particles,
      this.flightLayer,
      this.markLayer,
      this.plateLayer,
      this.selfInput,
      this.gem,
      this.floaters,
      this.monsterPlateLayer,
    );
    this.world.addChild(this.fieldC, this.hud);
    this.app.stage.addChild(this.world);
    this.fit();
    this.app.renderer.on('resize', () => this.fit());
  }

  /**
   * The ground (placeholder), drawn once per field: one colour over the whole field — far past the frame on every side
   * (docs/SPEC-pve-vision.md §3) — with darker patches and lighter specks spread over it (the same every load).
   */
  private drawGround(): void {
    const { tilt } = this.cam;
    const { w: W, h: H } = this.field;
    const g = this.ground;
    g.rect(0, 0, W, H * tilt).fill(GROUND);
    let a = 12345;
    const rnd = () => ((a = (Math.imul(a, 1664525) + 1013904223) >>> 0) / 4294967296);
    const n = Math.round((W * H) / 26_000);
    for (let i = 0; i < n; i++) {
      const x = rnd() * W;
      const y = rnd() * H;
      const dark = rnd() < 0.55;
      const r = dark ? 60 + rnd() * 140 : 14 + rnd() * 34;
      g.ellipse(x, y * tilt, r, r * tilt).fill({ color: dark ? GROUND_DARK : GROUND_LIGHT, alpha: dark ? 0.5 : 0.3 });
    }
  }

  /** Draw on the page's shared frame loop: every refresh while the window is in front (the match's rate), IDLE_FPS behind. */
  start(frame: (dt: number) => void): void {
    this.app.ticker.add((t) => frame(t.deltaMS));
    this.app.ticker.lastTime = performance.now();
    this.stop = onFrame((now) => this.app.ticker.update(now), (focused) => (focused ? Infinity : IDLE_FPS));
  }

  private fit(): void {
    const w = this.app.screen.width;
    const h = this.app.screen.height;
    const s = Math.min(w / WORLD_W, h / WORLD_H);
    this.scale = s;
    this.world.scale.set(s);
    // the frame centred (the ground runs on past it; past the field, the canvas is the ground's colour)
    this.worldX = (w - WORLD_W * s) / 2;
    this.worldY = (h - WORLD_H * s) / 2;
    this.world.position.set(this.worldX, this.worldY);
    this.frameLabel = Math.max(1, Math.min(1.7, 0.95 / s));
    // docs/SPEC-pve-run-polish.md §1: the painted ground reaches every edge of a window of any shape
    this.cover = coverScale(w, h, WORLD_W, WORLD_H);
    this.placeGround();
    this.applyLabels();
  }

  /**
   * docs/SPEC-pve-vision.md §2: names do not shrink with the ground — inside the ground layer (scaled by the camera) they are
   * scaled back up, so they are as big on screen as before the camera drew the ground at its scale (the same for my bars and
   * hints and the numbers).
   */
  private applyLabels(): void {
    const k = (this.labelScale = this.frameLabel / this.cam.scale);
    setWorldScale(this.scale * this.cam.scale);
    this.floaters.textScale = k;
    this.selfInput.scale.set(k);
    this.wizard?.setLabelScale(k, k * WIZ_LABEL);
    for (const c of this.circles.values()) c.plate.scale.set(k * NAME_K, k * NAME_K * NAME_FLAT);
    for (const m of this.monsters.values()) m.plate.scale.set(k * NAME_K);
  }

  /**
   * docs/SPEC-pve-flawless.md §4: the gem left of my HP bar — whole while the run has lost no HP, the shattered picture
   * popping out and fading for GEM_SHATTER_MS from the first HP lost (none of it with reduced motion), then gone.
   */
  private placeGem(model: DungeonModel, wv: PlayerView, now: number): void {
    const live = wv.visible && model.phase !== null && model.phase !== 'failed' && this.gemWhole.texture !== Texture.EMPTY;
    const st = gemState(model.dmgTaken, model.hurtAt, now, live, this.calm);
    this.gem.visible = st.kind !== 'none';
    if (st.kind === 'none') return;
    // in the bar's own units (whatever the label scale and the camera make of them): the bar's left end, and a unit's size
    const mid = this.fieldC.toLocal(wv.anchorPoint('hp'));
    const left = this.fieldC.toLocal(wv.anchorPoint('hpLeft'));
    const u = Math.max(0.01, (mid.x - left.x) / (SIZES.selfBarW / 2));
    this.gem.position.set(left.x - (GEM.gap + GEM.size / 2) * u, left.y);
    const tex = this.gemWhole.texture;
    const base = (GEM.size * u) / Math.max(1, tex.height);
    this.gemWhole.visible = st.kind === 'whole';
    this.gemBroken.visible = st.kind === 'shatter' && this.gemBroken.texture !== Texture.EMPTY;
    if (st.kind === 'whole') {
      this.gemWhole.scale.set(base);
      this.gemWhole.alpha = 1;
      return;
    }
    const look = shatterLook(st.k);
    this.gemBroken.scale.set(base * look.scale);
    this.gemBroken.alpha = look.alpha;
  }

  /** Forget the run on screen (a new dgWelcome). */
  private clear(): void {
    for (const c of this.circles.values()) {
      c.ring.destroy();
      c.glow.destroy();
      c.plate.destroy({ children: true });
    }
    this.circles.clear();
    for (const m of this.monsters.values()) this.dropMonster(m);
    this.monsters.clear();
    for (const f of this.fallen.splice(0)) f.v.destroy({ children: true });
    for (const s of this.scorches.values()) s.destroy();
    this.scorches.clear();
    for (const v of this.vines.values()) v.root.destroy({ children: true });
    this.vines.clear();
    for (const k of this.marks.values()) {
      k.top.destroy();
      k.ring.destroy();
    }
    this.marks.clear();
    for (const z of this.zaps.splice(0)) z.s.destroy();
    for (const sp of this.sporeMarks.values()) sp.destroy();
    this.sporeMarks.clear();
    for (const f of this.flights.values()) for (const sp of [f.head, ...f.trail]) sp.destroy();
    this.flights.clear();
    for (const l of this.lines.values()) l.root.destroy({ children: true });
    this.lines.clear();
    for (const g of this.ghosts.splice(0)) g.s.destroy();
    for (const g of this.stamps.splice(0)) g.s.destroy();
    this.shakeMs = 0;
    this.world.position.set(this.worldX, this.worldY);
    this.knock = null;
    this.prevHp = -1;
    this.healAcc = 0;
    this.rising.clear();
    this.lastSeen.clear();
    this.gonePlace.clear();
    this.wizard?.destroy({ children: true });
    this.wizard = null;
    this.inscriptionView?.destroy({ children: true });
    this.inscriptionView = null;
    this.restoreAt = 0;
    for (const r of this.purify?.rings ?? []) r.destroy();
    this.purify = null;
    this.groundLight.alpha = 0;
    this.plateLayer.visible = this.monsterPlateLayer.visible = true;
    this.projectiles.clearAll();
    this.particles.clearAll();
    this.floaters.clearAll();
  }

  /**
   * docs/SPEC-pve-monster-art.md §4: a felled monster's view stays for FALL_MS — its body (in its hit pose, if its kind has
   * one) and its shadow only; its name, bar and everything laid over it go at once.
   */
  private fell(v: MonsterView): void {
    v.plate.destroy({ children: true });
    if (!v.visible) {
      v.destroy({ children: true });
      return;
    }
    for (const s of [v.warn, v.roots, v.summonRing, v.ice, v.coat, v.stun, v.hpBack, v.hpFill]) if (s) s.visible = false;
    v.setPose(poseFor(v.kind, { ...RESTING, hitMs: 0 }) === 3 ? 3 : v.pose);
    this.fallen.push({ v, ms: 0, alpha: v.alpha, x: v.body.x, sx: v.body.scale.x, sy: v.body.scale.y });
  }

  /** The fallen: squashed about their feet, sinking, fading — the body's scale, place and alpha only. */
  private updateFallen(dt: number): void {
    for (let i = this.fallen.length - 1; i >= 0; i--) {
      const f = this.fallen[i]!;
      f.ms += dt;
      if (f.ms >= FALL_MS) {
        f.v.destroy({ children: true });
        this.fallen.splice(i, 1);
        continue;
      }
      const k = fall(f.ms);
      f.v.body.scale.set(f.sx * k.sx, f.sy * k.sy);
      f.v.body.position.set(f.x, f.v.footY + k.oy);
      f.v.body.rotation = 0;
      f.v.body.alpha = k.alpha;
      f.v.shadow.alpha = SHADOW_ALPHA * k.alpha;
      f.v.alpha = f.alpha;
    }
  }

  private dropMonster(v: MonsterView): void {
    v.plate.destroy({ children: true });
    v.destroy({ children: true });
  }

  /** The wizard as the match's PlayerView reads a player (a DungeonWizard has only the fields that mean something here). */
  private asPlayer(w: DgWizard): PlayerState & { teleportStartedAt?: number } {
    return {
      id: 'me',
      // §2.2: alone in the dungeon, the wizard wears no name
      nick: '',
      isBot: false,
      weapon: w.weapon,
      islandId: w.circleId,
      hp: w.hp,
      hpMax: w.hpMax,
      attack: w.attack,
      alive: w.hp > 0,
      rage: w.rage,
      input: '',
      inputStartedAt: 0,
      stunnedUntil: 0,
      shieldUntil: w.shieldUntil,
      shieldBroken: w.shieldBroken,
      shieldCdUntil: w.shieldCdUntil,
      frozenUntil: 0,
      frozenBy: null,
      frostStacks: 0,
      frostDecayAt: 0,
      respawnAt: 0,
      teleportTo: w.teleportTo,
      teleportAt: w.teleportAt,
      score: 0,
      kills: 0,
      deaths: 0,
      cosmetics: w.cosmetics,
      level: w.level,
      ...(w.teleportStartedAt !== undefined ? { teleportStartedAt: w.teleportStartedAt } : {}),
    };
  }

  /** Where a monster's feet are drawn now (where `moveAt` puts it, M2 §3.4), or where it was last seen (screen units). */
  private monsterFeet(model: DungeonModel, id: number, now: number): { x: number; y: number } | null {
    const p = model.monsterAt(id, now) ?? this.lastSeen.get(id) ?? null;
    return p ? this.P(p.x, p.y) : null;
  }

  /** The middle of a monster's body (screen units): where bolts aim — its own body's middle (kinds differ in size). */
  private monsterBody(model: DungeonModel, id: number, now: number): { x: number; y: number } | null {
    const p = this.monsterFeet(model, id, now);
    if (!p) return null;
    const kind = model.monsters.get(id)?.kind ?? this.gonePlace.get(id) ?? 'mossling';
    const art = this.art.kinds[kind];
    const mid = this.monsters.get(id)?.bodyMid ?? (art.sheet ? -standHeight(kind) / 2 : BODY_FOOT - art.body.height / 2) * ACTOR_K;
    return { x: p.x, y: p.y + mid };
  }

  /** Where my wizard stands on a circle (screen units). */
  /**
   * Where the wizard stands on circle `c`: its feet ring (2 of its body units under its feet, PlayerView) right on the
   * circle's middle, so the wizard and the ring are centred on the circle.
   */
  private circlePos(c: DungeonCircle): { x: number; y: number } {
    const p = this.P(c.x, c.y);
    return { x: p.x, y: p.y - FEET_RING_Y * BODY * ACTOR_K };
  }

  private monsterView(m: DgMonster, now: number): MonsterView {
    let v = this.monsters.get(m.id);
    if (v) return v;
    v = new MonsterView(m.kind, this.art.kinds[m.kind], this.art.shadow, m.name, this.cam.tilt, this.art.stunSpark);
    v.madeAt = now;
    v.ghostAt = now - GHOST_EVERY;
    v.plate.scale.set(this.labelScale * NAME_K);
    // summoned (docs/SPEC-pve-stump-summon.md): it rises out of the ground; any other comes in over APPEAR_MS
    // (docs/SPEC-pve-full-view.md §5)
    if (this.rising.delete(m.id)) {
      v.rise = RISE_MS;
      v.appearMs = APPEAR_MS;
    }
    this.actorLayer.addChild(v);
    this.monsterPlateLayer.addChild(v.plate);
    this.monsters.set(m.id, v);
    return v;
  }

  render(model: DungeonModel, inp: DungeonInput, now: number, dt: number): void {
    setWorldScale(this.scale * this.cam.scale); // shared with the match's stage (art.ts): this page's while it draws
    for (const fx of model.drainFx()) this.spawn(fx, model, now);
    this.applyShake(now);
    const w = model.wizard;
    if (!w) {
      this.particles.update(dt);
      this.floaters.update(dt);
      return;
    }
    const playing = model.phase === 'playing';
    const inscribing = model.phase === 'inscription';
    const buffer = playing ? inp.buffer : '';
    const caps = buffer.length > 0 && isAllCaps(buffer);
    const marks = playing ? marksFor(inp.targets, buffer, now) : new Map();
    const uniq = playing && buffer ? uniquePrefix(inp.targets, buffer, now) : null;
    const focusKey = uniq ? targetKey(uniq.t) : null;
    const k = this.labelScale;
    const tilt = this.cam.tilt;
    // names mean nothing during the inscription and after it (only its words do)
    this.plateLayer.visible = this.monsterPlateLayer.visible = model.phase === 'countdown' || playing || model.phase === 'failed';

    // docs/SPEC-pve-stage2.md §6: circles a sporebloom has marked (violet) and the one a greathorn's line goes through (red) —
    const spored = new Set<number>();
    const charged = new Set<number>();
    for (const sh of model.shotsAt(now)) spored.add(sh.circleId);
    for (const ch of model.chargeLines()) if (now < ch.line.dashAt) charged.add(ch.circleId);
    // docs/SPEC-pve-run-polish.md §3: the circles go gold as the rings of light leave them; the ground warms behind the light
    const restore = this.restoreAt ? span(now - this.restoreAt, PURIFY.sweepAt, RESTORE_MS) : 0;
    this.groundLight.alpha = this.restoreAt ? WARM_LIGHT * span(now - this.restoreAt, PURIFY.sweepAt + PURIFY.sweepMs * 0.3, PURIFY.sweepMs * 0.7) : 0;
    this.purifying(model, now);

    // circles: the ring flat on the ground, the name fixed right under its front rim (§2.2: it never moves)
    for (const c of model.circles) {
      let v = this.circles.get(c.id);
      const cp = this.P(c.x, c.y);
      if (!v) {
        const ring = new Sprite(this.circleTex ?? this.art.ring);
        const glow = new Sprite(this.art.glow);
        for (const s of [glow, ring]) {
          s.anchor.set(0.5);
          s.position.set(cp.x, cp.y);
          s.scale.set(1, tilt);
        }
        glow.blendMode = 'add';
        glow.alpha = 0;
        this.circleLayer.addChild(glow, ring);
        const plate = new NamePlate(c.name, 'circle');
        plate.scale.set(k * NAME_K, k * NAME_K * NAME_FLAT);
        plate.zIndex = 1_000_000;
        this.plateLayer.addChild(plate);
        this.circles.set(c.id, (v = { ring, glow, plate }));
      }
      // docs/SPEC-pve-vision.md §5: no next-name line under a circle in the dungeon (the server still sends it)
      v.plate.setName(c.name);
      const mine = c.id === w.circleId;
      const going = w.teleportTo === c.id;
      const rs = this.circleTex ? CIRCLE_ART.side / this.circleTex.width : 1;
      v.ring.scale.set(rs * ACTOR_K, rs * ACTOR_K * tilt);
      v.glow.scale.set(ACTOR_K, ACTOR_K * tilt);
      const rest = this.circleTex ? 0.95 : 0.75;
      if (restore > 0) {
        // woken: pale blue → bright gold, a glow under it
        v.ring.tint = lerpColor(0xffffff, RESTORE_GOLD, restore);
        v.ring.alpha = rest + (1 - rest) * restore;
        v.glow.alpha = 0.9 * restore;
      } else {
        v.ring.tint = mine && !this.circleTex ? COLORS.self : going ? COLORS.frost : 0xffffff;
        v.ring.alpha = mine || going ? 1 : rest;
      }
      if (charged.has(c.id)) v.ring.tint = CHARGE_RED;
      else if (spored.has(c.id)) v.ring.tint = SPORE;
      v.plate.home.x = cp.x;
      // carved in the ground right in front of the circle's front rim, flat like it
      v.plate.home.y = cp.y + DUNGEON.CIRCLE_R * ACTOR_K * tilt + (NAME_GAP + (v.plate.boxH / 2) * NAME_K) * k * NAME_FLAT;
      this.updatePlate(v.plate, { on: 'circle', id: c.id, name: c.name, graceNames: c.graceNames }, marks, focusKey, uniq, buffer, caps, now, dt);
    }

    // my wizard
    let wv = this.wizard;
    const home = model.circle(w.circleId);
    if (!wv && home) {
      // its feet ring at the circles' slant (it stands on one), not an island's
      wv = this.wizard = new PlayerView({ groundS: this.cam.tilt });
      wv.scale.set(ACTOR_K);
      wv.setLabelScale(k, k * WIZ_LABEL);
      const p = this.circlePos(home);
      wv.position.set(p.x, p.y);
      wv.faceDefault(home.x < this.cam.frame.cx ? 1 : -1);
      this.actorLayer.addChild(wv);
    }
    if (wv && home) {
      const aim = uniq && !uniq.m.old ? Math.min(1, uniq.m.len / uniq.m.total) : undefined;
      if (uniq && !(uniq.t.on === 'circle' && uniq.t.id === w.circleId)) {
        const tc = uniq.t.on === 'circle' ? model.circle(uniq.t.id) : undefined;
        const to = tc ? this.circlePos(tc) : this.monsterBody(model, uniq.t.id, now);
        if (to) wv.turnToward(to.x - wv.x, to.y - wv.y);
      }
      this.applyKnock(wv, now);
      wv.update({
        p: this.asPlayer(w),
        isSelf: true,
        input: buffer,
        now,
        dt,
        ...(aim !== undefined ? { aim } : {}),
        good: playing ? goodLetters(inp.targets, buffer, now) : buffer.length,
      });
      wv.zIndex = wv.y;
      // the bars over the hat (no name over them here); my hints (a refused word, the letters of a typo, CAPS LOCK) over the bars, as in a match
      this.selfInput.visible = wv.visible && !inscribing;
      const barsTop = this.fieldC.toLocal(wv.anchorPoint('hp')).y - (SIZES.selfBarH / 2 + 3) * k * WIZ_LABEL;
      this.selfInput.update({ x: wv.x, y: barsTop - 4, flip: false, text: buffer, frostLevel: 0, capsLock: inp.capsLock, ime: inp.ime, rageFull: w.rage >= RAGE_MAX, now, dt });
      this.placeGem(model, wv, now);
    } else this.gem.visible = false;
    const wizAt = wv ?? (home ? this.circlePos(home) : null);

    // monsters: standing on their feet, in front of one another (and of my wizard) by where the feet are
    const seen = new Set<number>();
    let boss: DgMonster | null = null;
    // a name held at the top of the window (a monster entering from the far edge) stays under the boss's bar, never behind it
    let bossOut = false;
    for (const m of model.monsters.values()) if (m.boss && model.monsterAt(m.id, now)) bossOut = true;
    // (the window's edges and the boss bar's bottom, in the ground layer's units)
    const topLeft = this.local(-this.world.x / this.scale, this.windowTopFrame() + 2);
    const windowTop = topLeft.y;
    const windowLeft = topLeft.x;
    const windowRight = this.local((this.app.screen.width - this.world.x) / this.scale, 0).x;
    const barBottom = this.local(0, BOSS_BOTTOM).y;
    const barMid = this.local(WORLD_W / 2, 0).x;
    const barHalf = (BOSS_W / 2 + 3) / this.cam.scale;
    for (const m of model.monsters.values()) {
      const pos = model.monsterAt(m.id, now);
      if (!pos) continue;
      seen.add(m.id);
      if (m.boss && !boss) boss = m;
      const v = this.monsterView(m, now);
      // docs/SPEC-pve-full-view.md §1, §5: body and bar drawn whole wherever it is; it only comes in over APPEAR_MS when it
      // enters (`appearK`). What it throws off (dust, clods, puffs, afterimages) shows once it does
      v.appearMs = Math.min(APPEAR_MS, v.appearMs + dt);
      v.alpha = appearK(v.appearMs);
      v.visible = v.alpha > 0.002;
      const shown = v.visible;
      if (!Number.isNaN(v.lastX) && Math.abs(pos.x - v.lastX) > 0.05) v.facing = pos.x < v.lastX ? -1 : 1;
      v.lastX = pos.x;
      this.lastSeen.set(m.id, pos);
      const feet = this.P(pos.x, pos.y);
      v.setArt(this.art.kinds[m.kind]);
      const walking = now < moveEnd(m.move);
      // what the body does this frame, on the screen (+x right): a shift, a scale and a turn about its feet — the motions
      // of dungeon/monsterArt.ts (drawn for a monster facing right) are mirrored for one facing left (`add`)
      let ox = 0;
      let oy = 0;
      let sx = 1;
      let sy = 1;
      let rot = 0;
      const add = (mo: Motion): void => {
        ox += v.facing * mo.ox;
        oy += mo.oy;
        sx *= mo.sx;
        sy *= mo.sy;
        rot += v.facing * mo.rot;
      };
      // docs/SPEC-pve-staffs.md §1.2: frozen or stunned, it stands (no step, no wind-up); stunned, it trembles a little
      const frozen = frozenAt(m, now);
      const stunned = stunnedAt(m, now);
      const held = frozen || stunned;
      // docs/SPEC-pve-stage2.md §6: a sporebloom's or greathorn's stance (a timed one over is none: `stanceAt`); a greathorn's
      // line while it telegraphs, and its dash (its way from `line.dashAt`: `move.charge`)
      const stance = stanceAt(m.stance, now);
      const line = m.windup?.attack === 'charge' ? m.windup.line : undefined;
      const telegraphing = !!line && now < line.dashAt;
      const dashing = !!m.move.charge && now >= m.move.at && walking;
      if (line && (telegraphing || dashing)) v.facing = line.to[0] >= line.from[0] ? 1 : -1;
      const wu = m.windup && m.windup.landsAt > now && !held ? m.windup : null;
      const summoning = summonAt(m, now);
      // the moments the view keeps itself (ms since): a hit, its blow landing, its spore leaving
      if (v.hitMs >= 0 && (v.hitMs += dt) >= Math.max(HIT_POSE_MS, RECOIL_MS)) v.hitMs = -1;
      if (v.lungeMs >= 0 && (v.lungeMs += dt) >= LUNGE_MS) v.lungeMs = -1;
      if (v.castMs >= 0 && (v.castMs += dt) >= CAST_POSE_MS) v.castMs = -1;
      // docs/SPEC-pve-monster-art.md §3: its pose for what it is doing (the texture only)
      v.setPose(
        poseFor(m.kind, {
          walking,
          frozen,
          stunned,
          windup: summoning !== null ? 'summon' : wu?.attack === 'melee' ? 'melee' : null,
          stance,
          telegraphing,
          dashing,
          castMs: v.castMs >= 0 ? v.castMs : null,
          hitMs: v.hitMs >= 0 ? v.hitMs : null,
          lunging: v.lungeMs >= 0,
        }),
      );
      if (stunned && !frozen) ox += Math.sin(now / 17 + m.id) * 1.1;
      // §4.5 the warning: raised while it winds up (the red ring on the ground, its body's size, tightens round its feet); a
      // cancelled one (docs/SPEC-pve-staffs.md §1.7) shrinks back at once. §4: it leans back and draws itself up meanwhile
      if (wu && wu.attack === 'melee') {
        const left = (wu.landsAt - now) / MONSTERS[m.kind].melee!.windupMs;
        const u = Math.max(0, Math.min(1, 1 - left));
        const ws = 1.9 - 0.9 * u;
        v.warn.visible = true;
        v.warn.scale.set(ws, ws * tilt);
        v.warn.alpha = 0.35 + 0.65 * u;
        add(windupLean(u));
      } else v.warn.visible = false;
      // docs/SPEC-pve-stump-summon.md: summoning — it crouches and trembles, glows green, a ring of runes turns round its
      // feet and green motes rise; gone at once with the wind-up (a control cancels it)
      if (v.summonRing) {
        v.summonRing.visible = summoning !== null;
        if (summoning !== null) {
          const u = summoning;
          const g = Math.min(1, u * 4);
          const rs = (0.55 + 0.45 * g) * (1 + 0.05 * Math.sin(now / 80));
          v.summonRing.scale.set(rs, rs * tilt);
          v.summonRing.rotation += dt * (0.0015 + 0.004 * u);
          v.summonRing.alpha = 0.6 + 0.4 * Math.abs(Math.sin(now / (140 - 80 * u)));
          add(crouch(u, now, m.id));
          if (shown && Math.random() < dt / 60) {
            const a = Math.random() * Math.PI * 2;
            const rr = MONSTERS[m.kind].radius * (0.8 + Math.random() * 0.7);
            this.particles.spawn({ x: feet.x + Math.cos(a) * rr, y: feet.y + Math.sin(a) * rr * tilt, vx: 0, vy: -40 - Math.random() * 40, drag: 0.5, color: SUMMON_GLOW, life: 700, size: 6, endScale: 0.3, shape: 'twinkle' });
          }
        }
      }
      // §4: on its way it steps as its kind does (with its speed now); standing with nothing to do it breathes — a
      // greathorn winded heaves instead
      const busy = held || dashing || telegraphing || summoning !== null || (wu !== null && wu.attack === 'melee') || v.lungeMs >= 0;
      if (!busy) {
        if (walking) add(walk(m.kind, m.move.speed, now, m.id));
        else if (stance === 'winded') add(heave(now, m.id));
        else if (stance !== 'uprooting') add(breathe(now, m.id));
      }
      if (m.kind === 'bloom' && v.roots) {
        // docs/SPEC-pve-stage2.md §6: rooted — its roots grow into the ground from `since`; uprooting — they draw back over
        // `since` → `until` while it shakes itself loose; its spore leaving — it shrinks back and springs open (§4)
        let g = 0;
        if (stance === 'rooted') g = Math.min(1, Math.max(0, now - m.stance!.since) / ROOT_IN_MS);
        else if (stance === 'uprooting') {
          const st = m.stance!;
          g = 1 - Math.max(0, Math.min(1, (now - st.since) / Math.max(1, st.until - st.since)));
          if (!held) {
            // it shakes itself loose: a wobble, and clods of earth thrown off its foot
            ox += Math.sin(now / 26 + m.id) * 2.6 * (0.4 + 0.6 * g);
            if (shown && Math.random() < dt / 90) this.particles.spawn({ x: feet.x + (Math.random() - 0.5) * 30, y: feet.y, vx: (Math.random() - 0.5) * 120, vy: -90 - Math.random() * 70, gravity: 420, color: 0x5a3f26, life: 500, size: 5 + Math.random() * 3, shape: 'chip', spin: 6 });
          }
        }
        v.roots.visible = g > 0;
        if (g > 0) {
          v.roots.scale.set(0.35 + 0.65 * g, (0.35 + 0.65 * g) * tilt);
          v.roots.alpha = 0.5 + 0.5 * g;
        }
        if (v.castMs >= 0 && !held) add(castRecoil(v.castMs));
      } else if (m.kind === 'stag') {
        // docs/SPEC-pve-stage2.md §6: while it telegraphs it paws the ground, trembling more as the dash comes; dashing, it
        // stretches along its way (afterimages behind it); winded, breath puffing
        if (telegraphing && !held) {
          const tele = MONSTERS.stag.charge!.telegraphMs;
          const u = Math.max(0, Math.min(1, 1 - (line!.dashAt - now) / tele));
          ox += Math.sin(now / 20 + m.id) * 1.6 * u;
          sy *= 1 - 0.05 * u;
          // CHARGE_FX: it leans back onto its haunches, more as the dash comes (eased in), and paws the ground
          const e = u * u * (3 - 2 * u);
          rot -= v.facing * CHARGE_FX.lean * e;
          ox -= v.facing * CHARGE_FX.leanBack * e;
          // each scrape: its front comes up and stamps down
          const f = this.paw(v, line!.dashAt, u, feet, shown);
          rot -= v.facing * CHARGE_FX.pawRock * Math.sin(f * Math.PI);
        }
        if (dashing) {
          // CHARGE_FX: the start (dust and clods kicked back where it stood) once per dash; it stretches along its way
          const el = now - m.move.at;
          if (v.dashSeen !== m.move.at) this.dashStart(v, m, el, shown);
          const k = Math.min(1, el / CHARGE_FX.stretchMs);
          const env = k < 0.25 ? k / 0.25 : 1 - (1 - CHARGE_FX.stretchHold) * ((k - 0.25) / 0.75);
          const s = CHARGE_FX.stretch * env;
          const along = Math.abs(v.dashX);
          sx *= 1 + s * along - 0.3 * s * (1 - along);
          sy *= 1 - 0.45 * s * along + 0.5 * s * (1 - along);
        }
        if (stance === 'winded' && v.stumbleAt >= 0 && now - v.stumbleAt < CHARGE_FX.stumbleMs) {
          // CHARGE_FX: the skid ends in a stumble — it lurches on, nose down, and settles into its winded pose
          const el = Math.max(0, now - v.stumbleAt) / CHARGE_FX.stumbleMs;
          const e = Math.sin(el * Math.PI) * (1 - el * 0.5);
          ox += v.facing * CHARGE_FX.stumble * e;
          rot += v.facing * CHARGE_FX.stumbleTilt * e;
          sy *= 1 - 0.1 * e;
        }
        if (stance === 'winded') {
          v.breathIn -= dt;
          if (v.breathIn <= 0 && shown) {
            v.breathIn = BREATH_MS;
            const hx = feet.x + v.facing * 70;
            const hy = feet.y - 22;
            for (let i = 0; i < 4; i++) this.particles.spawn({ x: hx, y: hy, vx: v.facing * (40 + Math.random() * 50), vy: -20 - Math.random() * 30, drag: 1.5, color: 0xeef4ff, life: 700, size: 9 + Math.random() * 5, endScale: 2.2, alpha: 0.8, shape: 'dot' });
          }
        } else v.breathIn = 0;
      }
      // §4: its blow lands — it lunges at the wizard's circle and springs back; a hit pushes it away from the blow, a little smaller
      if (v.lungeMs >= 0) {
        const e = lungeK(v.lungeMs);
        ox += v.lungeX * LUNGE_REACH * e;
        oy += v.lungeY * LUNGE_REACH * e;
      }
      if (v.hitMs >= 0) {
        const e = recoilK(v.hitMs);
        ox += v.hitX * RECOIL_REACH * e;
        oy += v.hitY * RECOIL_REACH * e;
        sx *= 1 - 0.06 * e;
        sy *= 1 - 0.04 * e;
      }
      // summoned: it rises out of the ground (grows up from its feet)
      let riseK = 1;
      if (v.rise > 0) {
        v.rise = Math.max(0, v.rise - dt);
        riseK = 1 - v.rise / RISE_MS;
        riseK = riseK * riseK * (3 - 2 * riseK);
        sy *= riseK;
        if (shown && Math.random() < 0.35) this.particles.spawn({ x: feet.x + (Math.random() - 0.5) * 30, y: feet.y, vx: (Math.random() - 0.5) * 80, vy: -60 - Math.random() * 60, gravity: 260, color: 0x5a3f26, life: 450, size: 5, shape: 'dot' });
      }
      v.position.set(feet.x, feet.y);
      v.zIndex = feet.y;
      v.body.position.set(ox, v.footY + oy);
      v.body.scale.set(v.facing * sx * v.unit, sy * v.unit);
      v.body.rotation = rot;
      if (dashing && shown) {
        this.dashGhosts(v, m, now);
        this.dashStreaks(v, m, now);
      }
      v.setShadow(tilt, 0.4 + 0.6 * riseK);
      // docs/SPEC-pve-staffs.md §1.7: bluish with frost stacks (two deeper than one), ice-blue frozen; summoning (it cannot be
      // frozen and summon at once), its silhouette glows green instead; a hit flashes it white for a moment (§4)
      v.body.tint = frozen ? ICE_TINT : 0xffffff;
      const flash = v.hitMs >= 0 ? flashK(v.hitMs) : 0;
      const glow = summoning !== null && flash <= 0;
      const coat = flash > 0 ? flash : glow ? 0.1 + 0.18 * summoning + 0.07 * Math.sin(now / 90) : frozen ? FROZEN_COAT_ALPHA : FROST_COAT_ALPHA[Math.max(0, Math.min(2, m.frostStacks))]!;
      v.coat.visible = coat > 0;
      if (v.coat.visible) {
        v.coat.position.copyFrom(v.body.position);
        v.coat.scale.copyFrom(v.body.scale);
        v.coat.rotation = rot;
        v.coat.alpha = coat;
        v.coat.tint = flash > 0 ? 0xffffff : glow ? SUMMON_GLOW : FROST_COAT;
        v.coat.blendMode = glow ? 'add' : 'normal';
      }
      // §2: the HP bar and the name over the head of the pose shown (gliding after it, never jumping)
      v.topH = easeHeight(v.topH, v.plateTarget(), dt);
      v.setBar(riseK);
      const topY = v.topH * ACTOR_K * riseK;
      this.drawControls(v, m, frozen, stunned, feet, riseK, now, dt);
      const hurt = m.hp < m.hpMax;
      v.headTop = feet.y - topY - (hurt ? (HP_BAR_H + HP_BAR_GAP) * ACTOR_K : 0);
      v.hpBack.visible = v.hpFill.visible = hurt;
      if (hurt) v.hpFill.scale.x = (v.barW / v.hpFill.texture.width) * Math.max(0, m.hp / m.hpMax);
      v.plate.setName(m.name);
      // docs/SPEC-pve-full-view.md §5: its name (and my letters on it) shows whenever it has one, coming in with its body
      v.plate.setShown(plateShown(m.name), v.alpha);
      if (v.plate.visible) {
        // §2.2: its name fixed right over its head (over the HP bar when that shows), moving rigidly with it; names that
        // overlap stay where they are, the one nearer the wizard on top
        v.plate.home.x = feet.x;
        // …except at the top of the window: a tall monster entering from the far edge would have its name above the picture,
        // so it is held just inside (the only target of the boss wave must be readable from the moment it appears)
        const nameY = feet.y - topY - (hurt ? (HP_BAR_H + HP_BAR_GAP) * ACTOR_K : 0) - NAME_GAP - (v.plate.boxH / 2) * k * NAME_K;
        const underBar = bossOut && Math.abs(feet.x - barMid) < barHalf + (v.plate.boxW / 2) * k;
        v.plate.home.y = Math.max((underBar ? Math.max(windowTop, barBottom) : windowTop) + (v.plate.boxH / 2) * k * NAME_K, nameY);
        // docs/SPEC-pve-stage2.md: a sporebloom or greathorn may stand at the field's side edge for good (rooted where it
        // entered, winded at a dash's end): its name is kept inside the window there
        if (m.kind === 'bloom' || m.kind === 'stag') {
          const half = (v.plate.boxW / 2) * k + 2;
          v.plate.home.x = Math.max(windowLeft + half, Math.min(windowRight - half, feet.x));
        }
        v.headTop = v.plate.home.y - (v.plate.boxH / 2) * k * NAME_K;
        v.plate.zIndex = 100_000 - (wizAt ? Math.hypot(feet.x - wizAt.x, feet.y - wizAt.y) : 0);
      }
      this.updatePlate(v.plate, { on: 'monster', id: m.id, name: m.name, graceNames: m.graceNames }, marks, focusKey, uniq, buffer, caps, now, dt);
    }
    for (const [id, v] of this.monsters) {
      if (seen.has(id)) continue;
      this.dropMonster(v);
      this.monsters.delete(id);
    }
    this.updateFallen(dt);
    this.bossBar.update(boss, dt);

    // the long inscription (M2 §4.6, §5)
    if (model.inscription && (inscribing || this.inscriptionView)) {
      if (!this.inscriptionView) {
        this.inscriptionView = new InscriptionView(model.inscription.words, i18n.t.dungeon.inscriptionHint, this.art.soft);
        if (this.scrollTex) this.inscriptionView.setScroll(this.scrollTex);
        if (this.sealTex) this.inscriptionView.setStamp(this.sealTex);
        this.hud.addChild(this.inscriptionView);
      }
      this.inscriptionView.update(model.inscription.done, inscribing ? inp.buffer : '', now, dt, !!model.end?.flawless);
    }

    this.drawShots(model, now);
    this.drawLines(model, now);
    this.updateGhosts(now);
    this.updateStamps(now);
    this.drawScorches(model, now, dt);
    this.drawVines(model, now, dt);
    this.drawMarks(model, now);
    this.updateZaps(dt);
    this.lifesteal(model, w, wv, now);
    this.drawBolts(model, now, dt, wv);
    this.particles.update(dt);
    this.floaters.update(dt);
  }

  /**
   * docs/SPEC-pve-stage2.md §6: a greathorn's dash leaves afterimages — its lowered pose where the dash was every GHOST_EVERY
   * ms of server time from `move.at` (`moveAt`: an even trail at any frame rate), each fading over GHOST_MS (sprites of the
   * texture it already has, never a redraw; `updateGhosts`) — and dust off its hooves.
   */
  private dashGhosts(v: MonsterView, m: DgMonster, now: number): void {
    const from = Math.max(m.move.at, now - GHOST_MS, v.ghostAt + GHOST_EVERY);
    let t = m.move.at + Math.ceil((from - m.move.at) / GHOST_EVERY) * GHOST_EVERY;
    for (; t <= now; t += GHOST_EVERY) {
      v.ghostAt = t;
      const p = moveAt(m.move, t);
      const q = this.P(p.x, p.y);
      const g = new Sprite(v.body.texture);
      g.anchor.copyFrom(v.body.anchor);
      g.position.set(q.x, q.y + v.footY * ACTOR_K);
      g.scale.set(v.body.scale.x * ACTOR_K, v.body.scale.y * ACTOR_K);
      g.tint = 0xffc8a8;
      g.zIndex = q.y - 0.5;
      this.actorLayer.addChild(g);
      this.ghosts.push({ s: g, at: t });
      this.particles.spawn({ x: q.x - v.facing * 20, y: q.y, vx: -v.facing * (60 + Math.random() * 60), vy: -30 - Math.random() * 40, gravity: 200, color: 0x8a7050, life: 450, size: 7, endScale: 1.6, alpha: 0.7, shape: 'dot' });
    }
  }

  /** The afterimages fade by server time (a dash seen at any frame rate leaves the same trail). */
  private updateGhosts(now: number): void {
    for (let i = this.ghosts.length - 1; i >= 0; i--) {
      const g = this.ghosts[i]!;
      const u = (now - g.at) / GHOST_MS;
      if (u >= 1 || u < 0) {
        g.s.destroy();
        this.ghosts.splice(i, 1);
      } else g.s.alpha = 0.5 * (1 - u);
    }
  }

  /**
   * docs/SPEC-pve-stage2.md §6, CHARGE_FX: a telegraphing greathorn paws the ground — a front hoof scrapes it (dust and a clod
   * thrown back) at a rhythm quickening from `pawRate[0]` to `pawRate[1]` a second. The scrapes are counted on the telegraph's
   * own clock (`u`: 0..1 by server time), so the rhythm is the same at any frame rate; the first frame of a telegraph only
   * takes the count (one seen half-way, after a resume, does not catch up). Returns how far it is from one scrape to the
   * next (0..1: the rock of its front with each).
   */
  private paw(v: MonsterView, dashAt: number, u: number, feet: { x: number; y: number }, shown: boolean): number {
    const T = MONSTERS.stag.charge!.telegraphMs / 1000;
    const t = u * T;
    const [r0, r1] = CHARGE_FX.pawRate;
    const phase = r0 * t + ((r1 - r0) * t * t) / (2 * T);
    const n = Math.floor(phase);
    if (v.pawLine !== dashAt) {
      v.pawLine = dashAt;
      v.pawN = n;
      return phase - n;
    }
    if (n <= v.pawN) return phase - n;
    v.pawN = n;
    if (!shown) return phase - n;
    // its front legs stand 20 and 30 in front of its middle (the picture); one, then the other
    const hx = feet.x + v.facing * (n % 2 ? 20 : 30);
    for (let i = 0; i < CHARGE_FX.pawPuffs; i++) {
      this.particles.spawn({ x: hx + (Math.random() - 0.5) * 10, y: feet.y - 2, vx: -v.facing * (50 + Math.random() * 90), vy: -30 - Math.random() * 40, gravity: 60, drag: 2, color: 0xa88a62, life: 620, size: 10 + Math.random() * 6, endScale: 2.2, alpha: 0.85, shape: 'dot' });
    }
    this.particles.spawn({ x: hx, y: feet.y - 3, vx: -v.facing * (70 + Math.random() * 60), vy: -120 - Math.random() * 60, gravity: 520, color: 0x4a3420, life: 450, size: 6, shape: 'chip', spin: 6 });
    return phase - n;
  }

  /**
   * docs/SPEC-pve-stage2.md §6, CHARGE_FX: the dash begins (`move.at`, there is no message for it) — its way on screen is kept
   * for what follows (the stretch, the streaks, the hit, the skid), and dust and clods are kicked back from where it stood.
   * A start first drawn more than `lateMs` after it happened (a resume, a stalled tab) is not burst out late.
   */
  private dashStart(v: MonsterView, m: DgMonster, el: number, shown: boolean): void {
    v.dashSeen = m.move.at;
    v.streakAt = Math.max(m.move.at, v.madeAt - CHARGE_FX.streakEvery);
    const path = m.move.path;
    const [ax, ay] = path[0]!;
    const [bx, by] = path[path.length - 1]!;
    const dx = bx - ax;
    const dy = (by - ay) * this.cam.tilt;
    const d = Math.hypot(dx, dy) || 1;
    v.dashX = dx / d;
    v.dashY = dy / d;
    if (el > CHARGE_FX.lateMs || !shown) return;
    const p = this.P(ax, ay);
    const back = Math.atan2(-v.dashY, -v.dashX);
    for (let i = 0; i < CHARGE_FX.kickDust; i++) {
      const a = back + (Math.random() - 0.5) * 1.4;
      const sp = 120 + Math.random() * 200;
      this.particles.spawn({ x: p.x + (Math.random() - 0.5) * 40, y: p.y - 4, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * 0.6 - 40 - Math.random() * 50, gravity: 120, drag: 2.5, color: 0x8a6c48, life: 650 + Math.random() * 200, size: 10 + Math.random() * 6, endScale: 2, alpha: 0.7, shape: 'dot' });
    }
    for (let i = 0; i < CHARGE_FX.kickClods; i++) {
      const a = back + (Math.random() - 0.5) * 1.1;
      const sp = 160 + Math.random() * 160;
      this.particles.spawn({ x: p.x + (Math.random() - 0.5) * 30, y: p.y - 4, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * 0.6 - 140 - Math.random() * 80, gravity: 560, color: 0x4a3420, life: 520, size: 6 + Math.random() * 3, shape: 'chip', spin: 8 });
    }
  }

  /**
   * docs/SPEC-pve-stage2.md §6, CHARGE_FX: speed streaks along the dash — a pair every `streakEvery` ms of server time from
   * `move.at` (as the afterimages: as many at any frame rate), each where the dash was then, beside and over its body, lying
   * along its way and fading over `streakMs` (sprites of one texture drawn once).
   */
  private dashStreaks(v: MonsterView, m: DgMonster, now: number): void {
    const every = CHARGE_FX.streakEvery;
    const from = Math.max(m.move.at, now - CHARGE_FX.streakMs, v.streakAt + every);
    const rot = Math.atan2(v.dashY, v.dashX);
    for (let t = m.move.at + Math.ceil((from - m.move.at) / every) * every; t <= now; t += every) {
      v.streakAt = t;
      const p = moveAt(m.move, t);
      const q = this.P(p.x, p.y);
      for (let i = 0; i < 2; i++) {
        // across its way (screen), and at the height of its legs and body (not its antlers: the name is over them)
        const side = (Math.random() - 0.5) * 2 * MONSTERS.stag.radius;
        const up = 12 + Math.random() * CHARGE_FX.streakUp;
        const s = new Sprite(this.art.streak);
        s.anchor.set(1, 0.5);
        s.position.set(q.x - v.dashY * side - v.dashX * 15, q.y + v.dashX * side * this.cam.tilt - v.dashY * 15 - up);
        s.rotation = rot;
        s.scale.set((CHARGE_FX.streakLen / STREAK_TEX_L) * (0.6 + Math.random() * 0.5), 1);
        s.tint = 0xfff4e0;
        s.blendMode = 'add';
        s.zIndex = q.y - 1;
        this.actorLayer.addChild(s);
        this.stamp(s, t, CHARGE_FX.streakMs, 0.7, 1);
      }
    }
  }

  /**
   * docs/SPEC-pve-run-polish.md §3: the purification's light, set up once — a ring per circle (flat on the ground, additive),
   * how far they must grow to have passed over all the window shows, and where (inside the frame) and when the motes rise.
   */
  private startPurify(model: DungeonModel): void {
    for (const r of this.purify?.rings ?? []) r.destroy();
    const f = this.cam.frame;
    // the world the window shows: the frame's, grown as the painted ground is
    const hw = ((f.x1 - f.x0) / 2) * this.cover;
    const hh = ((f.y1 - f.y0) / 2) * this.cover;
    const mx = (f.x0 + f.x1) / 2;
    const my = (f.y0 + f.y1) / 2;
    const box = { x0: mx - hw, x1: mx + hw, y0: my - hh, y1: my + hh };
    const r = Math.max(1, sweepRadius(model.circles, box));
    const rings = model.circles.map((c) => {
      const s = new Sprite(this.art.sweep);
      const p = this.P(c.x, c.y);
      s.anchor.set(0.5);
      s.position.set(p.x, p.y);
      s.tint = SWEEP_TINT;
      s.blendMode = 'add';
      s.visible = false;
      this.groundFx.addChild(s);
      return s;
    });
    this.purify = { rings, r, motes: moteSchedule(model.circles, f, PURIFY.motes, r / PURIFY.sweepMs, Math.random), next: 0, gold: 0, left: false, flashed: false };
  }

  /** The purification by server time since the stage was cleared (PURIFY): the rings grow and fade, the motes rise as the light reaches them, my circle flashes last. */
  private purifying(model: DungeonModel, now: number): void {
    const pu = this.purify;
    if (!pu) return;
    const t = now - this.restoreAt;
    const tilt = this.cam.tilt;
    const u = span(t, PURIFY.sweepAt, PURIFY.sweepMs);
    if (t >= PURIFY.sweepAt && !pu.left) {
      pu.left = true;
      for (const c of model.circles) {
        const p = this.P(c.x, c.y);
        this.particles.burst(p.x, p.y - 10, 14, RESTORE_GOLD, 170, { life: 900, size: 8, shape: 'twinkle' });
      }
    }
    for (const s of pu.rings) {
      s.visible = u > 0 && u < 1;
      const k = (DUNGEON.CIRCLE_R + (pu.r * 1.04 - DUNGEON.CIRCLE_R) * u) / SWEEP_TEX_R;
      s.scale.set(k, k * tilt);
      s.alpha = 0.8 * (1 - u * u);
    }
    // the dull motes: up off the ground as the light passes, violet-grey turning gold (one sprite each: its tint and place) —
    // and where each has risen to, MOTE_GOLD_MS later, a gold star that goes on up and fades
    const mt = t - PURIFY.sweepAt;
    while (pu.next < pu.motes.length && pu.motes[pu.next]!.at <= mt) {
      const m = pu.motes[pu.next++]!;
      const p = this.P(m.x, m.y);
      this.particles.spawn({ x: p.x, y: p.y, vx: 0, vy: -MOTE_RISE, color: MURK, endColor: RESTORE_GOLD, life: MOTE_GOLD_MS + 350, size: 18 + Math.random() * 10, endScale: 0.45, alpha: 0.95, shape: 'dot' });
    }
    while (pu.gold < pu.motes.length && pu.motes[pu.gold]!.at + MOTE_GOLD_MS <= mt) {
      const m = pu.motes[pu.gold++]!;
      const p = this.P(m.x, m.y);
      this.particles.spawn({ x: p.x, y: p.y - (MOTE_RISE * MOTE_GOLD_MS) / 1000, vx: (Math.random() - 0.5) * 20, vy: -MOTE_RISE, drag: 0.6, color: MOTE_GOLD, life: 650 + Math.random() * 200, size: 22 + Math.random() * 10, endScale: 0.3, shape: 'twinkle', spin: (Math.random() - 0.5) * 3 });
    }
    if (t >= PURIFY.flashAt && !pu.flashed) {
      pu.flashed = true;
      // my circle flashes last: a soft light and a ring off it, a few stars
      const c = model.wizard ? model.circle(model.wizard.circleId) : undefined;
      if (c && t < PURIFY.flashAt + PURIFY.flashMs) {
        const p = this.P(c.x, c.y);
        const at = this.restoreAt + PURIFY.flashAt;
        const R = DUNGEON.CIRCLE_R * ACTOR_K;
        const fl = new Sprite(this.art.flare);
        const ring = new Sprite(this.art.shock);
        for (const [s, texR, k] of [[fl, FLARE_TEX_R, 1.5], [ring, SHOCK_TEX_R, 0.9]] as const) {
          s.anchor.set(0.5);
          s.position.set(p.x, p.y);
          s.scale.set((R * k) / texR, ((R * k) / texR) * tilt);
          s.tint = SWEEP_TINT;
          s.blendMode = 'add';
          this.groundFx.addChild(s);
        }
        this.stamp(fl, at, PURIFY.flashMs, 0.95, 1.5);
        this.stamp(ring, at, PURIFY.flashMs, 1, 2.2);
        this.particles.burst(p.x, p.y - 10, 12, 0xffffff, 150, { life: 600, size: 9, shape: 'twinkle' });
      }
    }
    if (t >= PURIFY.totalMs && pu.flashed) {
      for (const s of pu.rings) s.destroy();
      this.purify = null;
    }
  }

  /** A sprite already placed in its layer that grows `grow` times and fades from alpha `a` over `ms` from server time `at`. */
  private stamp(s: Sprite, at: number, ms: number, a: number, grow: number): void {
    s.alpha = a;
    this.stamps.push({ s, at, ms, a, sx: s.scale.x, sy: s.scale.y, grow });
  }

  /** The stamps by server time (a moment seen at any frame rate looks the same; one already over goes at once). */
  private updateStamps(now: number): void {
    for (let i = this.stamps.length - 1; i >= 0; i--) {
      const st = this.stamps[i]!;
      const u = (now - st.at) / st.ms;
      if (u >= 1) {
        st.s.destroy();
        this.stamps.splice(i, 1);
        continue;
      }
      const k = Math.max(0, u);
      const g = 1 + (st.grow - 1) * (1 - (1 - k) * (1 - k));
      st.s.scale.set(st.sx * g, st.sy * g);
      st.s.alpha = st.a * (1 - k);
    }
  }

  /** CHARGE_FX: shake the frame `px` (window pixels) for `ms` from server time `now`; a weaker one never cuts a stronger short. */
  private shake(px: number, ms: number, now: number): void {
    const left = this.shakeAt + this.shakeMs - now;
    if (left > 0 && this.shakeAmp * (left / this.shakeMs) > px) return;
    this.shakeAt = now;
    this.shakeMs = ms;
    this.shakeAmp = px;
  }

  /** The frame jitters (as the match's, GameScene.shakeScreen: random, falling off linearly) by server time. */
  private applyShake(now: number): void {
    if (this.shakeMs <= 0) return;
    const u = (now - this.shakeAt) / this.shakeMs;
    if (u >= 1 || u < 0) {
      this.shakeMs = 0;
      this.world.position.set(this.worldX, this.worldY);
      return;
    }
    const k = (1 - u) * this.shakeAmp;
    this.world.position.set(this.worldX + (Math.random() * 2 - 1) * k, this.worldY + (Math.random() * 2 - 1) * k);
  }

  /**
   * CHARGE_FX: my wizard knocked along the dash that hit it — out `knock` screen units in `knockOutMs`, eased back onto its
   * circle by `knockMs` (server time). Only the picture moves: where it stands is its circle.
   */
  private applyKnock(wv: PlayerView, now: number): void {
    const kn = this.knock;
    if (!kn) return;
    const el = now - kn.at;
    if (el >= CHARGE_FX.knockMs || el < 0) {
      wv.position.set(kn.x, kn.y);
      this.knock = null;
      return;
    }
    let k: number;
    if (el < CHARGE_FX.knockOutMs) k = 1 - (1 - el / CHARGE_FX.knockOutMs) ** 2;
    else {
      const b = (el - CHARGE_FX.knockOutMs) / (CHARGE_FX.knockMs - CHARGE_FX.knockOutMs);
      k = 1 - b * b * (3 - 2 * b);
    }
    wv.position.set(kn.x + kn.dx * CHARGE_FX.knock * k, kn.y + kn.dy * CHARGE_FX.knock * k);
  }

  /**
   * docs/SPEC-pve-stage2.md §6: each sporebloom's mark on the circle it aims at — its own violet ring of spores (two blooms on
   * one circle: two rings, the second a little wider), starting wide and tightening onto the circle by the landing, turning
   * slowly. docs/SPEC-pve-vision.md §1: and its spore in the air — leaving the bloom's head as it casts and arcing onto the
   * circle's centre at the landing, a trail behind it (from the `dgWindup`'s `from`).
   * docs/SPEC-pve-spore-flies.md: both stay until the spore lands, whatever becomes of the bloom (felled, frozen, stunned,
   * uprooting): `model.shotsAt` lists every spore in flight, by the id of the bloom that cast it.
   */
  private drawShots(model: DungeonModel, now: number): void {
    const live = new Set<number>();
    const onCircle = new Map<number, number>();
    const tele = MONSTERS.bloom.shot!.telegraphMs;
    for (const sh of model.shotsAt(now)) {
      const c = model.circle(sh.circleId);
      if (!c) continue;
      live.add(sh.id);
      const nth = onCircle.get(c.id) ?? 0;
      onCircle.set(c.id, nth + 1);
      let sp = this.sporeMarks.get(sh.id);
      if (!sp) {
        sp = new Sprite(this.art.sporeMark);
        sp.anchor.set(0.5);
        sp.rotation = sh.id;
        this.groundFlat.addChild(sp);
        this.sporeMarks.set(sh.id, sp);
      }
      const u = Math.max(0, Math.min(1, 1 - (sh.landsAt - now) / tele));
      sp.position.set(c.x, c.y);
      sp.scale.set(1 + SPORE_MARK_WIDE * (1 - u) + nth * SPORE_MARK_STEP);
      sp.rotation += 0.002 + 0.01 * u;
      // (rings after the first a little fainter: four on one circle stay violet rings, not one solid blot)
      sp.alpha = (0.5 + 0.5 * u) * (0.85 + 0.15 * Math.sin(now / (90 - 50 * u))) * (nth ? 0.7 : 1);
      let f = this.flights.get(sh.id);
      if (!f) {
        const make = () => {
          const d = new Sprite(this.art.spore);
          d.anchor.set(0.5);
          this.flightLayer.addChild(d);
          return d;
        };
        const trail = Array.from({ length: SPORE_TRAIL }, make);
        f = { head: make(), trail };
        this.flights.set(sh.id, f);
      }
      const a = this.P(sh.from.x, sh.from.y);
      // (the spore forms just over the painted bloom's head: its cast pose's top)
      a.y -= this.art.kinds.bloom.sheet ? poseHeight('bloom', 2) * ACTOR_K * 0.92 : BLOOM_HEAD;
      const b = this.P(c.x, c.y);
      const lift = sporeLift(Math.hypot(b.x - a.x, b.y - a.y));
      const hp = sporeArc(a, b, u, lift);
      f.head.position.set(hp.x, hp.y);
      f.head.scale.set(1.35 + 0.2 * Math.sin(now / 70));
      for (const [i, d] of f.trail.entries()) {
        const ui = u - (i + 1) * SPORE_TRAIL_STEP;
        d.visible = ui > 0;
        if (!d.visible) continue;
        const q = sporeArc(a, b, ui, lift);
        const k = 1 - (i + 1) / (SPORE_TRAIL + 1);
        d.position.set(q.x, q.y);
        d.scale.set(0.25 + 0.45 * k);
        d.alpha = 0.75 * k;
      }
    }
    for (const [id, sp] of this.sporeMarks) {
      if (live.has(id)) continue;
      sp.destroy();
      this.sporeMarks.delete(id);
    }
    for (const [id, f] of this.flights) {
      if (live.has(id)) continue;
      for (const d of [f.head, ...f.trail]) d.destroy();
      this.flights.delete(id);
    }
  }

  /**
   * docs/SPEC-pve-stage2.md §6: a greathorn's line from the moment it telegraphs — a red strip as wide as its body from where it
   * stands, through the marked circle, to the dash's end (an X in a ring there); arrows march along it towards the end and
   * a brighter fill runs up it as the dash comes. It fades out right after `line.dashAt` (the dash itself shows the way);
   * a control's cancel (the wind-up gone) takes it at once.
   */
  private drawLines(model: DungeonModel, now: number): void {
    const live = new Set<number>();
    const tele = MONSTERS.stag.charge!.telegraphMs;
    for (const ch of model.chargeLines()) {
      const line = ch.line;
      if (now >= line.dashAt + LINE_FADE_MS) continue;
      live.add(ch.id);
      let lv = this.lines.get(ch.id);
      if (lv && lv.dashAt !== line.dashAt) {
        lv.root.destroy({ children: true });
        lv = undefined;
      }
      const [fx, fy] = line.from;
      const [tx, ty] = line.to;
      const len = Math.max(1, Math.hypot(tx - fx, ty - fy));
      const half = ch.radius;
      if (!lv) {
        const root = new Container();
        root.position.set(fx, fy);
        root.rotation = Math.atan2(ty - fy, tx - fx);
        const strip = new Sprite(this.art.chargeStrip);
        strip.anchor.set(0, 0.5);
        strip.scale.set(len / LINE_TEX_L, half / LINE_TEX_H);
        const fill = new Sprite(Texture.WHITE);
        fill.anchor.set(0, 0.5);
        fill.tint = CHARGE_RED;
        fill.height = half * 0.9;
        const arrows: Sprite[] = [];
        for (let i = 0; i < Math.max(1, Math.floor(len / ARROW_EVERY)); i++) {
          const a = new Sprite(this.art.chargeArrow);
          a.anchor.set(0.5);
          a.scale.set(1.5);
          arrows.push(a);
        }
        const end = new Sprite(this.art.chargeEnd);
        end.anchor.set(0.5);
        end.position.set(len, 0);
        root.addChild(strip, fill, ...arrows, end);
        this.groundFlat.addChild(root);
        this.lines.set(ch.id, (lv = { root, strip, fill, arrows, end, dashAt: line.dashAt }));
      }
      const u = Math.max(0, Math.min(1, 1 - (line.dashAt - now) / tele));
      const fade = now < line.dashAt ? 1 : 1 - (now - line.dashAt) / LINE_FADE_MS;
      lv.root.alpha = fade * (0.8 + 0.2 * Math.sin(now / (110 - 70 * u)));
      lv.fill.width = len * u;
      lv.fill.alpha = 0.3 + 0.25 * u;
      // the arrows march towards the end, faster as the dash comes
      const step = len / lv.arrows.length;
      const shift = ((now - (line.dashAt - tele)) * (0.06 + 0.16 * u)) % step;
      for (const [i, a] of lv.arrows.entries()) {
        const x = (i * step + shift) % len;
        a.position.set(x, 0);
        a.alpha = Math.min(1, x / 40, (len - x) / 40);
      }
      const pulse = 1 + 0.12 * Math.sin(now / (90 - 50 * u));
      lv.end.scale.set(pulse);
    }
    for (const [id, lv] of this.lines) {
      if (live.has(id)) continue;
      lv.root.destroy({ children: true });
      this.lines.delete(id);
    }
  }

  /**
   * docs/SPEC-pve-staffs.md §1.7, a monster's controls: frozen — the ice frame round the body (forming in ICE_IN_MS; running out,
   * a few drops fall off it; a shatter bursts it, `spawn`); stunned — a ring of yellow sparks going round at the top of its
   * head (under its HP bar and name: they never move for it).
   */
  private drawControls(v: MonsterView, m: DgMonster, frozen: boolean, stunned: boolean, feet: { x: number; y: number }, riseK: number, now: number, dt: number): void {
    if (frozen && !v.frozen) {
      v.iceIn = ICE_IN_MS;
      if (v.visible) this.particles.burst(feet.x, feet.y + v.bodyMid, 8, COLORS.ice, 90, { life: 380, size: 7, shape: 'twinkle' });
    } else if (!frozen && v.frozen && v.visible) {
      for (let i = 0; i < 6; i++) {
        this.particles.spawn({ x: feet.x + (Math.random() - 0.5) * v.barW, y: feet.y - Math.random() * v.bodyH, vx: (Math.random() - 0.5) * 30, vy: 20, gravity: 300, color: COLORS.ice, life: 450, size: 4, shape: 'dot' });
      }
    }
    v.frozen = frozen;
    v.ice.visible = frozen;
    if (frozen) {
      v.iceIn = Math.max(0, v.iceIn - dt);
      const u = 1 - v.iceIn / ICE_IN_MS;
      const sc = 1.15 - 0.15 * u;
      v.ice.position.set(v.body.x, v.body.y);
      v.ice.scale.set(sc, sc * riseK);
      v.ice.alpha = u;
    }
    v.stun.visible = stunned;
    if (stunned) {
      const rx = MONSTERS[m.kind].radius * 0.9;
      const ry = rx * 0.3;
      const cy = -v.poseTop() * riseK + 4;
      const t0 = (now / STUN_TURN_MS) * Math.PI * 2;
      for (const [i, sp] of v.stun.children.entries()) {
        const a = t0 + (i / STUN_SPARKS) * Math.PI * 2;
        // the near half of the ring brighter and bigger than the far half
        const near = (Math.sin(a) + 1) / 2;
        sp.position.set(Math.cos(a) * rx, cy + Math.sin(a) * ry);
        sp.alpha = 0.5 + 0.5 * near;
        sp.scale.set(0.65 + 0.3 * near + 0.1 * Math.sin(now / 60 + i));
      }
    }
  }

  /**
   * docs/SPEC-pve-staffs.md §1.5, §1.7: the vine patches, flat on the ground as a scorch (as wide as the server's r). Asleep:
   * dark and dull; awake (`vinesAwake`, the shared answer): bright, breathing, the stems turning, leaves drifting off, and a leaf
   * off every monster they bite now and then. Gone at `until` (no message).
   */
  private drawVines(model: DungeonModel, now: number, dt: number): void {
    const tilt = this.cam.tilt;
    const awake = model.vinesAwake(now);
    const live = new Set<number>();
    for (const z of model.vines) {
      if (z.until <= now) continue;
      live.add(z.id);
      let v = this.vines.get(z.id);
      if (!v) {
        const root = new Container();
        const p = this.P(z.x, z.y);
        root.position.set(p.x, p.y);
        const base = new Sprite(this.art.vine);
        base.anchor.set(0.5);
        const stems = new Sprite(this.art.vineStems);
        stems.anchor.set(0.5);
        stems.rotation = z.id;
        root.addChild(base, stems);
        this.vineLayer.addChild(root);
        this.vines.set(z.id, (v = { root, base, stems, awake, swell: 0 }));
      }
      // waking: a little swell
      if (awake && !v.awake) v.swell = 1;
      v.awake = awake;
      v.swell = Math.max(0, v.swell - dt / 300);
      const grow = Math.min(1, Math.max(0, now - z.from) / 220);
      const breathe = awake ? 1 + 0.025 * Math.sin(now / 260 + z.id) + 0.08 * v.swell : 1;
      const sc = (z.r / VINE_TEX_R) * (0.55 + 0.45 * grow) * breathe;
      v.root.scale.set(sc, sc * tilt);
      const fade = Math.min(1, (z.until - now) / 500);
      v.base.tint = v.stems.tint = awake ? 0xffffff : 0x5b6b55;
      v.base.alpha = (awake ? 0.95 : 0.5) * fade;
      v.stems.alpha = (awake ? 0.75 + 0.25 * Math.sin(now / 200 + z.id) : 0.35) * fade;
      if (awake) {
        v.stems.rotation += dt * 0.0004;
        this.leafAcc += (dt / 1000) * VINE_LEAVES * (z.r / 100);
      }
    }
    for (const [id, v] of this.vines) {
      if (live.has(id)) continue;
      v.root.destroy({ children: true });
      this.vines.delete(id);
    }
    if (!awake || !live.size) {
      this.leafAcc = 0;
      return;
    }
    while (this.leafAcc >= 1) {
      this.leafAcc -= 1;
      const z = model.vines[Math.floor(Math.random() * model.vines.length)]!;
      if (z.until <= now) continue;
      const a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * z.r;
      const p = this.P(z.x + Math.cos(a) * r, z.y + Math.sin(a) * r);
      this.particles.spawn({ x: p.x, y: p.y, vx: (Math.random() - 0.5) * 20, vy: -18 - Math.random() * 14, drag: 0.3, color: 0xffffff, life: 900 + Math.random() * 300, size: 10, endScale: 0.3, shape: 'leaf', spin: (Math.random() - 0.5) * 3 });
    }
    for (const m of model.monsters.values()) {
      if (Math.random() > dt / 260) continue;
      const p = model.monsterAt(m.id, now);
      if (!p || !this.monsters.get(m.id)?.visible || !model.vines.some((z) => z.from <= now && z.until > now && Math.hypot(z.x - p.x, z.y - p.y) <= z.r)) continue;
      const q = this.P(p.x, p.y);
      this.particles.spawn({ x: q.x + (Math.random() - 0.5) * 20, y: q.y - 6, vx: (Math.random() - 0.5) * 40, vy: -50 - Math.random() * 30, gravity: 60, color: COLORS.vineDmg, life: 600, size: 6, shape: 'dot' });
    }
  }

  /**
   * docs/SPEC-pve-staffs.md §1.4, §1.7: a thunder ultimate in the air (its bolt between dgBolt and dgBoltResult) — a mark over
   * the marked monster's head that follows it (over its name; at the top of the window, where there is no room over the name,
   * beside it), and a ring on the ground closing on its feet as the strike comes.
   */
  private drawMarks(model: DungeonModel, now: number): void {
    const live = new Set<number>();
    const k = this.labelScale;
    const tilt = this.cam.tilt;
    const top = this.local(0, this.windowTopFrame()).y;
    for (const b of model.bolts.values()) {
      if (b.weapon !== 'thunder' || !b.ult || b.monsterId === null) continue;
      const m = model.monsters.get(b.monsterId);
      const v = this.monsters.get(b.monsterId);
      if (!m || !v) continue;
      live.add(b.id);
      let mk = this.marks.get(b.id);
      if (!mk) {
        const t = new Sprite(this.art.thunderMark);
        t.anchor.set(0.5);
        const ring = new Sprite(this.art.thunderRing);
        ring.anchor.set(0.5);
        this.markLayer.addChild(t);
        this.groundFx.addChild(ring);
        this.marks.set(b.id, (mk = { top: t, ring }));
      }
      const u = Math.max(0, Math.min(1, (now - b.launchAt) / Math.max(1, b.arriveAt - b.launchAt)));
      const half = (this.art.thunderMark.height / 2) * k;
      let x = v.x;
      let y = v.headTop - 4 - half;
      if (y - half < top + 2) {
        if (v.plate.visible) {
          x = v.plate.home.x + (v.plate.boxW / 2) * k + 6 + half;
          y = v.plate.home.y;
        } else y = top + 2 + half;
      }
      const pulse = 1 + 0.12 * Math.sin(now / (90 - 50 * u));
      mk.top.position.set(x, y);
      mk.top.scale.set(k * pulse);
      mk.top.alpha = 0.7 + 0.3 * u;
      const rs = ((MONSTERS[m.kind].radius + 14) * (2.2 - 1.2 * u)) / RING_TEX_R;
      mk.ring.position.set(v.x, v.y);
      mk.ring.scale.set(rs, rs * tilt);
      mk.ring.alpha = 0.35 + 0.6 * u;
    }
    for (const [id, mk] of this.marks) {
      if (live.has(id)) continue;
      mk.top.destroy();
      mk.ring.destroy();
      this.marks.delete(id);
    }
  }

  /** A lightning from `from` to `to` (screen units) for `ms`, `width` times its texture's thickness. */
  private zap(from: { x: number; y: number }, to: { x: number; y: number }, ms: number, width: number): void {
    const s = new Sprite(this.art.zap0);
    s.anchor.set(0, 0.5);
    s.position.set(from.x, from.y);
    const d = Math.max(1, Math.hypot(to.x - from.x, to.y - from.y));
    s.rotation = Math.atan2(to.y - from.y, to.x - from.x);
    s.scale.set(d / ZAP_L, width);
    this.zapLayer.addChild(s);
    this.zaps.push({ s, age: 0, ms, bolt: true, sx: d / ZAP_L, sy: width, grow: 1, a: 1 });
  }

  /** A picture that grows `grow` times and fades from its alpha over `ms`, already placed in its layer. */
  private fadeOut(s: Sprite, ms: number, grow: number): void {
    this.zaps.push({ s, age: 0, ms, bolt: false, sx: s.scale.x, sy: s.scale.y, grow, a: s.alpha });
  }

  private updateZaps(dt: number): void {
    const shapes = [this.art.zap0, this.art.zap1, this.art.zap2];
    for (let i = this.zaps.length - 1; i >= 0; i--) {
      const z = this.zaps[i]!;
      z.age += dt;
      const u = z.age / z.ms;
      if (u >= 1) {
        z.s.destroy();
        this.zaps.splice(i, 1);
        continue;
      }
      if (z.bolt) {
        z.s.texture = shapes[Math.floor(z.age / FLICKER_MS) % ZAPS]!;
        z.s.alpha = 1 - u * u;
      } else {
        const g = 1 + (z.grow - 1) * (1 - (1 - u) * (1 - u));
        z.s.scale.set(z.sx * g, z.sy * g);
        z.s.alpha = z.a * (1 - u);
      }
    }
  }

  /** docs/SPEC-pve-staffs.md §1.5: the vines' lifesteal as my HP comes back while they are awake — a green +n now and then. */
  private lifesteal(model: DungeonModel, w: DgWizard, wv: PlayerView | null, now: number): void {
    const hp = w.hp;
    // (a cheat's jump is not a bite)
    if (this.prevHp >= 0 && hp > this.prevHp && hp - this.prevHp < 200 && model.vines.length && model.vinesAwake(now)) this.healAcc += hp - this.prevHp;
    this.prevHp = hp;
    if (this.healAcc >= 1 && now - this.healShownAt >= 700 && wv) {
      this.floaters.spawn(wv.x - 50, wv.y - 30, `+${Math.round(this.healAcc)}`, { color: COLORS.vineDmg, size: 18, life: 800, rise: 40, smooth: true });
      this.healAcc = 0;
      this.healShownAt = now;
    }
  }

  /**
   * docs/SPEC-pve-staffs.md §1.4, §1.7: the thunder staff's bolt arrived (it never flies) — a normal one is a flash from my staff
   * to the monster; the ultimate is a strike from the top of the window onto where the monster stands now, a flash ring on the
   * ground and sparks.
   */
  private thunderLands(model: DungeonModel, m: Extract<DgFx, { kind: 'boltResult' }>['msg'], ult: boolean, at: { x: number; y: number }, bolt: Extract<DgFx, { kind: 'boltResult' }>['bolt'], now: number): void {
    if (!ult) {
      const c = bolt ? model.circle(bolt.fromCircle) : undefined;
      const from = this.wizard ? this.wizard.tipWorld(this.tmpP) : c ? this.circlePos(c) : null;
      if (from) this.zap({ x: from.x, y: from.y }, at, FLASH_ZAP_MS, 1);
      return;
    }
    const feet = (m.monsterId !== null ? this.monsterFeet(model, m.monsterId, now) : null) ?? this.P(m.x, m.y);
    const top = this.local(0, this.windowTopFrame()).y - 10;
    this.zap({ x: feet.x + 10, y: top }, feet, STRIKE_MS, 2.2);
    const kind = m.monsterId !== null ? (model.monsters.get(m.monsterId)?.kind ?? this.gonePlace.get(m.monsterId)) : undefined;
    const r = (kind ? MONSTERS[kind].radius : 30) * 1.6;
    const ring = new Sprite(this.art.thunderRing);
    ring.anchor.set(0.5);
    ring.position.set(feet.x, feet.y);
    ring.scale.set(r / RING_TEX_R, (r / RING_TEX_R) * this.cam.tilt);
    this.groundFx.addChild(ring);
    this.fadeOut(ring, 360, 1.8);
    this.particles.burst(feet.x, feet.y - 10, 22, COLORS.thunder, 260, { life: 450, size: 9, shape: 'spark' });
    this.particles.burst(feet.x, feet.y - 10, 8, 0xffffff, 120, { life: 500, size: 10, shape: 'twinkle' });
  }

  /** docs/SPEC-pve-staffs.md §1.7: a shatter — the ice frame bursts off where the monster stands (and chips fly). */
  private iceBurst(v: MonsterView): void {
    const s = new Sprite(v.ice.texture);
    s.anchor.set(0.5, 1);
    s.position.set(v.x + v.body.x * ACTOR_K, v.y + v.body.y * ACTOR_K);
    s.scale.set(ACTOR_K);
    s.zIndex = v.zIndex + 0.5;
    this.actorLayer.addChild(s);
    this.fadeOut(s, ICE_BURST_MS, 1.4);
    const y = v.y + v.bodyMid;
    this.particles.burst(v.x, y, 14, 0xffffff, 180, { life: 520, size: 12, shape: 'chip', gravity: 320, spin: 6 });
    this.particles.burst(v.x, y, 10, COLORS.ice, 140, { life: 420, size: 6, shape: 'dot' });
  }

  private updatePlate(
    plate: NamePlate,
    t: Target,
    marks: Map<string, readonly (0 | 1 | 2)[]>,
    focusKey: string | null,
    uniq: ReturnType<typeof uniquePrefix>,
    buffer: string,
    caps: boolean,
    now: number,
    dt: number,
  ): void {
    const key = targetKey(t);
    const old = uniq && focusKey === key && uniq.m.old ? uniq.m.len / uniq.m.total : 0;
    plate.update({
      marks: marks.get(key) ?? null,
      over: buffer.charAt(t.name.length),
      caps,
      dim: !!focusKey && focusKey !== key,
      old,
      now,
      dt,
    });
  }

  /**
   * docs/SPEC-pve-stage2.md §1.2, §6, CHARGE_FX: the dash passes the marked circle (`dgStrike charge`). Hit: the frame shakes,
   * a white shock ring spreads over the circle with a flash on my wizard, sparks burst out of it, dust rings out over the
   * ground, clods are carried on along the dash, and my wizard is knocked along it (back by `knockMs`; the white flash and
   * bigger number are the strike's, `spawn`). Blocked: a smaller shake and sparks thrown on along the dash off the shield
   * (its break is PlayerView's). Missed: no shake — a gust of dust and leaves swept along the line through the empty circle.
   * Nothing red: the line stays the only red on the ground.
   */
  private chargeThrough(c: DungeonCircle, result: 'hit' | 'blocked' | 'missed', v: MonsterView | undefined, line: ChargeLine | undefined, now: number): void {
    // its way on screen: as its dash was drawn, else (never drawn: a run taken back) its line's
    let dx = 1;
    let dy = 0;
    if (v && v.dashSeen >= 0) {
      dx = v.dashX;
      dy = v.dashY;
    } else if (line) {
      const lx = line.to[0] - line.from[0];
      const ly = (line.to[1] - line.from[1]) * this.cam.tilt;
      const d = Math.hypot(lx, ly) || 1;
      dx = lx / d;
      dy = ly / d;
    }
    const way = Math.atan2(dy, dx);
    const tilt = this.cam.tilt;
    const R = DUNGEON.CIRCLE_R;
    const p = this.P(c.x, c.y);
    const wv = this.wizard;
    const body = wv ? { x: wv.x, y: wv.y - 40 * ACTOR_K } : { x: p.x, y: p.y - 40 * ACTOR_K };
    if (result === 'hit') {
      this.shake(CHARGE_FX.hitShake[0], CHARGE_FX.hitShake[1], now);
      const ring = new Sprite(this.art.shock);
      ring.anchor.set(0.5);
      ring.position.set(p.x, p.y);
      ring.scale.set((R * 0.55) / SHOCK_TEX_R, ((R * 0.55) / SHOCK_TEX_R) * tilt);
      ring.tint = 0xfff2d6;
      ring.blendMode = 'add';
      this.groundFx.addChild(ring);
      this.stamp(ring, now, CHARGE_FX.ringMs, 1, CHARGE_FX.ringGrow);
      const fl = new Sprite(this.art.flare);
      fl.anchor.set(0.5);
      fl.position.set(body.x, body.y);
      fl.blendMode = 'add';
      this.zapLayer.addChild(fl);
      this.stamp(fl, now, CHARGE_FX.flareMs, 0.9, 1.8);
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2 + Math.random() * 0.3;
        const sp = 260 + Math.random() * 200;
        this.particles.spawn({ x: body.x, y: body.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * 0.7, drag: 3, color: i % 3 ? 0xfff2d6 : 0xffffff, life: 360, size: 11, shape: 'spark' });
      }
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * Math.PI * 2 + Math.random() * 0.4;
        const sp = 150 + Math.random() * 110;
        this.particles.spawn({ x: p.x + Math.cos(a) * R * 0.4, y: p.y + Math.sin(a) * R * 0.4 * tilt, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * tilt - 20, drag: 3, color: 0x8a6c48, life: 600, size: 10, endScale: 1.8, alpha: 0.7, shape: 'dot' });
      }
      for (let i = 0; i < 8; i++) {
        const a = way + (Math.random() - 0.5) * 0.9;
        const sp = 200 + Math.random() * 160;
        this.particles.spawn({ x: p.x, y: p.y - 6, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * 0.6 - 160 - Math.random() * 60, gravity: 600, color: 0x4a3420, life: 520, size: 6 + Math.random() * 3, shape: 'chip', spin: 8 });
      }
      if (wv) {
        // a knock still under way keeps the place the wizard really stands
        const base = this.knock ?? { x: wv.x, y: wv.y };
        this.knock = { at: now, dx, dy, x: base.x, y: base.y };
      }
    } else if (result === 'blocked') {
      this.shake(CHARGE_FX.blockShake[0], CHARGE_FX.blockShake[1], now);
      for (let i = 0; i < CHARGE_FX.blockSparks; i++) {
        const a = way + (Math.random() - 0.5) * 1.2;
        const sp = 240 + Math.random() * 240;
        this.particles.spawn({ x: body.x - dx * 20, y: body.y - dy * 20, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 60, drag: 3, color: i % 3 ? COLORS.shield : 0xffffff, life: 380, size: 9, shape: 'spark' });
      }
      this.particles.burst(p.x, p.y, 10, 0x8a6c48, 140, { life: 500, size: 8, endScale: 1.6, alpha: 0.7, shape: 'dot' });
    } else {
      // spread along the line from a little before the circle to a little past it, carried on along it
      for (let i = 0; i < CHARGE_FX.gustDust + CHARGE_FX.gustLeaves; i++) {
        const leaf = i >= CHARGE_FX.gustDust;
        const along = (Math.random() * 1.8 - 1.2) * R;
        const across = (Math.random() - 0.5) * R * 1.2;
        const x = p.x + dx * along - dy * across;
        const y = p.y + dy * along + dx * across * tilt - Math.random() * 30;
        const sp = 260 + Math.random() * 260;
        // (leaves: tumbling green diamonds — drawn with the pool, not the vine staff's sheet, which may not be loaded)
        if (leaf) this.particles.spawn({ x, y: y - 20, vx: dx * sp, vy: dy * sp - 40 - Math.random() * 40, gravity: 60, drag: 1.6, color: i % 2 ? MOSS : MOSS_LIGHT, life: 900, size: 11, endScale: 0.7, shape: 'diamond', spin: (Math.random() - 0.5) * 14 });
        else this.particles.spawn({ x, y, vx: dx * sp, vy: dy * sp - 20 - Math.random() * 40, drag: 2, color: 0x9a8060, life: 700, size: 10 + Math.random() * 6, endScale: 2, alpha: 0.65, shape: 'dot' });
      }
    }
  }

  /**
   * docs/SPEC-pve-stage2.md §6, CHARGE_FX: the dash ends (`dgStance winded`, `since` its end) — a skid: dust thrown on forward,
   * two skid marks behind its hooves on the ground fading over `skidMs` from `since`, and a stumble into the winded pose
   * (`render`). One seen late (a resume) shows only what is left of it.
   */
  private skid(v: MonsterView, m: DgMonster | undefined, since: number, now: number): void {
    if (now - since >= CHARGE_FX.skidMs) return;
    v.stumbleAt = since;
    const tilt = this.cam.tilt;
    // its way on the ground (world units): the dash's route, else the way it was drawn going
    let wx = v.dashX;
    let wy = v.dashY / tilt;
    const path = m?.move.charge ? m.move.path : null;
    if (path && path.length > 1) {
      wx = path[path.length - 1]![0] - path[0]![0];
      wy = path[path.length - 1]![1] - path[0]![1];
    }
    const wl = Math.hypot(wx, wy) || 1;
    wx /= wl;
    wy /= wl;
    const end = path ? { x: path[path.length - 1]![0], y: path[path.length - 1]![1] } : (this.lastSeen.get(m?.id ?? -1) ?? null);
    if (now - since < CHARGE_FX.lateMs) {
      const way = Math.atan2(v.dashY, v.dashX);
      for (let i = 0; i < CHARGE_FX.skidDust; i++) {
        const a = way + (Math.random() - 0.5) * 1.3;
        const sp = 140 + Math.random() * 180;
        this.particles.spawn({ x: v.x + v.dashX * 30 + (Math.random() - 0.5) * 30, y: v.y - 4, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * 0.6 - 30 - Math.random() * 50, gravity: 100, drag: 2.5, color: 0x9a8060, life: 700, size: 9 + Math.random() * 5, endScale: 1.9, alpha: 0.75, shape: 'dot' });
      }
      this.particles.burst(v.x, v.y, 8, 0x9a8060, 110, { life: 600, size: 9, endScale: 1.8, alpha: 0.6, shape: 'dot', drag: 3 });
    }
    if (!end) return;
    const r = MONSTERS.stag.radius;
    for (const side of [-1, 1]) {
      const s = new Sprite(this.art.skid);
      s.anchor.set(1, 0.5);
      // its fresh end under the front hooves, a little past the middle; the two a hoof-width either side of its way
      s.position.set(end.x + wx * r * 0.3 - wy * side * r * 0.45, end.y + wy * r * 0.3 + wx * side * r * 0.45);
      s.rotation = Math.atan2(wy, wx);
      s.scale.set(CHARGE_FX.skidLen / SKID_TEX_L, 1.2);
      this.groundFlat.addChild(s);
      this.stamp(s, since, CHARGE_FX.skidMs, 1, 1);
    }
  }

  /**
   * docs/SPEC-pve-stage2.md §6: the spore lands — a cloud of spores falls onto the circle it marked, a violet ring bursts out
   * flat over it (pale blue on a shield).
   */
  private sporeFall(c: DungeonCircle, result: 'hit' | 'blocked' | 'missed'): void {
    const p = this.P(c.x, c.y);
    const color = result === 'blocked' ? 0xbfd8ff : SPORE;
    for (let i = 0; i < 34; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * DUNGEON.CIRCLE_R;
      const q = this.P(c.x + Math.cos(a) * r, c.y + Math.sin(a) * r);
      this.particles.spawn({ x: q.x, y: q.y - 110 - Math.random() * 60, vx: (Math.random() - 0.5) * 20, vy: 300 + Math.random() * 80, gravity: 200, color, life: 400, size: 11 + Math.random() * 5, shape: 'dot' });
    }
    this.particles.burst(p.x, p.y, 22, SPORE_LIGHT, 170, { life: 800, size: 9, shape: 'dot', gravity: -40, endScale: 1.6, alpha: 0.85 });
    const ring = new Sprite(this.art.sporeMark);
    ring.anchor.set(0.5);
    ring.position.set(c.x, c.y);
    ring.tint = result === 'blocked' ? 0xbfd8ff : 0xffffff;
    this.groundFlat.addChild(ring);
    this.fadeOut(ring, 420, 1.35);
  }

  private drawScorches(model: DungeonModel, now: number, dt: number): void {
    const tilt = this.cam.tilt;
    const live = new Set<number>();
    for (const z of model.scorches) {
      if (z.until <= now) continue;
      live.add(z.id);
      let s = this.scorches.get(z.id);
      if (!s) {
        s = new Sprite(this.art.scorch);
        s.anchor.set(0.5);
        const p = this.P(z.x, z.y);
        s.position.set(p.x, p.y);
        s.blendMode = 'add';
        this.scorchLayer.addChild(s);
        this.scorches.set(z.id, s);
      }
      const age = now - z.from;
      const left = z.until - now;
      const grow = Math.min(1, Math.max(0, age) / 150);
      // flat on the ground: as wide as the server's circle (r), r × tilt deep
      const sc = (z.r / SCORCH_TEX_R) * (0.6 + 0.4 * grow);
      s.scale.set(sc, sc * tilt);
      s.alpha = Math.min(1, left / 400) * (0.75 + 0.25 * Math.sin(now / 120 + z.id));
      // a few embers rising out of it
      this.emberAcc += (dt * z.r) / 9000;
    }
    for (const [id, s] of this.scorches) {
      if (live.has(id)) continue;
      s.destroy();
      this.scorches.delete(id);
    }
    if (!model.scorches.length) {
      this.emberAcc = 0;
      return;
    }
    while (this.emberAcc >= 1) {
      this.emberAcc -= 1;
      const z = model.scorches[Math.floor(Math.random() * model.scorches.length)]!;
      if (z.until <= now) continue;
      const a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * z.r;
      const p = this.P(z.x + Math.cos(a) * r, z.y + Math.sin(a) * r);
      this.particles.spawn({ x: p.x, y: p.y, vx: (Math.random() - 0.5) * 14, vy: -22 - Math.random() * 16, drag: 0.3, color: 0xffffff, life: 900 + Math.random() * 400, size: 12 + Math.random() * 4, endScale: 0.2, shape: 'ember' });
    }
  }

  /**
   * The match's bolt layer, flying from my circle to a monster's drawn position each frame (it chases it), or to a point. The bolt
   * layer lands SHOT_Y above an "island"'s point, so a monster's is put that much under the middle of its body, and a point's
   * that much under the ground (the bolt lands on it).
   */
  private drawBolts(model: DungeonModel, now: number, dt: number, wv: PlayerView | null): void {
    const shots: Shot[] = [];
    const places = this.tmpIsland;
    const place = (id: number, x: number, y: number) => {
      let i = places.get(id);
      if (!i) places.set(id, (i = { id, x, y, name: '', nextName: '', graceNames: [], ownerId: null, vacatedAt: 0, vacatedBy: null, scorches: [], vines: [], renamedAt: 0 }));
      i.x = x;
      i.y = y;
      return i;
    };
    for (const c of model.circles) {
      const p = this.P(c.x, c.y);
      place(c.id, p.x, p.y);
    }
    for (const b of model.bolts.values()) {
      let to: number;
      if (b.monsterId !== null) {
        to = MONSTER_ID + b.monsterId;
        const p = this.monsterBody(model, b.monsterId, now) ?? this.P(b.x, b.y);
        place(to, p.x, p.y - SHOT_Y);
      } else {
        to = POINT_ID + b.id;
        const p = this.P(b.x, b.y);
        place(to, p.x, p.y - SHOT_Y);
      }
      shots.push({ id: b.id, pid: 'me', from: b.fromCircle, to, word: b.word, dmg: 0, weapon: b.weapon, ult: b.ult, launchAt: b.launchAt, arriveAt: b.arriveAt });
    }
    this.projectiles.update(shots, (id) => places.get(id), now, dt, () => null, (_s, out) => (wv ? wv.tipWorld(out) : null));
    for (const id of places.keys()) if (id >= MONSTER_ID && !shots.some((s) => s.to === id)) places.delete(id);
  }

  // ---------------------------------------------------------------- one-shot moments

  private spawn(fx: DgFx, model: DungeonModel, now: number): void {
    const wv = this.wizard;
    switch (fx.kind) {
      case 'welcome':
        // docs/SPEC-pve-stage2.md (appendix, who does what 5): the run's own stage's ground; and its camera (its circles)
        if (model.stage) this.setRun(model.stage, model.circles);
        this.clear();
        // the outfit, staff skin and effects my wizard wears (as a match's welcome starts them; the default is drawn until in)
        if (model.wizard) void loadPlayersArt([{ weapon: model.wizard.weapon, cosmetics: model.wizard.cosmetics }]);
        break;
      case 'phase':
        if (fx.phase === 'inscription') {
          // M2 §3.2: every bolt and scorch is gone (vine patches and thunder marks too: they follow the model's lists)
          this.projectiles.clearAll();
          for (const s of this.scorches.values()) s.destroy();
          this.scorches.clear();
        } else if (fx.phase === 'cleared' && inscribed(model.inscription)) {
          // M2 §5, docs/SPEC-pve-run-polish.md §3: the purification — the scroll rolls shut, then the light (`purifying`)
          this.restoreAt = now;
          this.inscriptionView?.finish();
          this.startPurify(model);
        }
        break;
      case 'spawn': {
        // summoned: it rises out of the ground beside its summoner (any other just comes in, docs/SPEC-pve-full-view.md §5)
        const p = model.monsterAt(fx.id, now);
        if (fx.from !== undefined && p) {
          this.rising.add(fx.id);
          const q = this.P(p.x, p.y);
          this.particles.burst(q.x, q.y, 12, 0x5a3f26, 140, { life: 500, size: 6, shape: 'dot', gravity: 300 });
          this.particles.burst(q.x, q.y - 10, 6, SUMMON_GLOW, 90, { life: 500, size: 6, shape: 'twinkle' });
        }
        break;
      }
      case 'bolt': {
        const b = fx.bolt;
        const from = model.circle(b.fromCircle);
        const to = b.monsterId !== null ? this.monsterBody(model, b.monsterId, now) : this.P(b.x, b.y);
        if (wv && from && to) {
          const f = this.circlePos(from);
          wv.fire(to.x - f.x, to.y - f.y, b.weapon, b.ult);
        }
        break;
      }
      case 'boltResult': {
        const m = fx.msg;
        const weapon = fx.bolt?.weapon ?? model.wizard?.weapon ?? 'wand';
        const ult = fx.bolt?.ult ?? false;
        // on a monster: the middle of its body; on a point: the ground there
        const at = (m.monsterId !== null ? this.monsterBody(model, m.monsterId, now) : null) ?? this.P(m.x, m.y);
        const to = m.monsterId !== null ? MONSTER_ID + m.monsterId : POINT_ID + m.boltId;
        const dir = fx.bolt ? (this.projectiles.endDir(fx.bolt.fromCircle, to) ?? 0) : 0;
        if (!this.projectiles.flare(weapon, at.x, at.y, dir, ult, now)) this.particles.burst(at.x, at.y, 10, WEAPON_COLOR[weapon], 160);
        if (weapon === 'thunder') this.thunderLands(model, m, ult, at, fx.bolt, now);
        if (m.result === 'hit') {
          const v = m.monsterId !== null ? this.monsters.get(m.monsterId) : undefined;
          if (v) {
            // §4: the white flash, the hit pose, and a flinch away from where the blow came from (my wizard)
            v.hitMs = 0;
            const dx = wv ? v.x - wv.x : 0;
            const dy = wv ? v.y - wv.y : 0;
            const d = Math.hypot(dx, dy) || 1;
            v.hitX = dx / d;
            v.hitY = dy / d;
          }
          this.floaters.spawn(at.x + (Math.random() - 0.5) * 30, at.y - 14, String(m.dmg), { color: COLORS.damage, size: dmgSize(m.dmg), pop: ult ? 0.6 : 0.25, life: 700, rise: 45, smooth: true });
          if (m.shatter) {
            // docs/SPEC-pve-staffs.md §1.7: the ice frame bursts (a frost ultimate freezes it again at once: the frame forms anew)
            if (v) {
              this.iceBurst(v);
              v.frozen = false;
            }
            this.floaters.spawn(at.x + 26, at.y - 40, String(m.shatter), { color: COLORS.ice, size: dmgSize(m.shatter), pop: 0.4, life: 800, rise: 50, smooth: true });
          }
        }
        break;
      }
      case 'vine': {
        // docs/SPEC-pve-staffs.md §1.7: the seed landed — leaves and earth thrown up where the patch grows
        const p = this.P(fx.vine.x, fx.vine.y);
        this.particles.burst(p.x, p.y, 10, 0xffffff, 120, { life: 600, size: 11, shape: 'leaf', spin: 4 });
        this.particles.burst(p.x, p.y, 8, 0x7a5a3a, 110, { life: 450, size: 5, shape: 'dot', gravity: 300 });
        break;
      }
      case 'status': {
        const st = fx.msg;
        const v = this.monsters.get(st.monsterId);
        // a cancelled charge: its line goes at once (drawLines follows the wind-up). docs/SPEC-pve-stump-summon.md: a cancelled
        // summon — its ring goes, the green glow puffs off it. (docs/SPEC-pve-spore-flies.md: a spore is never cancelled)
        if (st.cancelled === 'summon' && v?.visible) this.particles.burst(v.x, v.y - v.bodyH / 2, 12, SUMMON_GLOW, 110, { life: 450, size: 6, shape: 'twinkle' });
        // stunned now: sparks off its head
        if (st.stunnedUntil > fx.was.stunnedUntil && st.stunnedUntil > now && v?.visible) this.particles.burst(v.x, v.y - v.bodyH, 12, COLORS.thunder, 150, { life: 420, size: 8, shape: 'spark' });
        break;
      }
      case 'gone': {
        const g = this.lastSeen.get(fx.id) ?? { x: fx.x, y: fx.y };
        const v = this.monsters.get(fx.id);
        const kind = v?.kind ?? 'mossling';
        this.gonePlace.set(fx.id, kind);
        // (docs/SPEC-pve-full-view.md §1: the same burst wherever it was felled)
        const p = this.P(g.x, g.y);
        const y = p.y + (v?.bodyMid ?? -18);
        const big = kind === 'stump' || kind === 'stag';
        // docs/SPEC-pve-monster-art.md §4: it falls — squashed flat, sinking, fading (`updateFallen`) — in place of the old
        // burst; only a few bits fly off it (the fire's or the vines' colour says what felled it)
        if (v) {
          this.monsters.delete(fx.id);
          this.fell(v);
        }
        this.particles.burst(p.x, y, big ? 12 : 5, fx.cause === 'scorch' ? COLORS.fire : fx.cause === 'vine' ? COLORS.vine : GONE_COLOR[kind], big ? 160 : 100, { life: big ? 600 : 420, size: big ? 8 : 6, shape: 'dot' });
        break;
      }
      case 'strike': {
        const s = fx.msg;
        const c = model.circle(s.circleId);
        const v = this.monsters.get(s.monsterId);
        if (!c) break;
        const cp = this.circlePos(c);
        if (s.attack === 'shot') this.sporeFall(c, s.result);
        else if (s.attack === 'charge') this.chargeThrough(c, s.result, v, fx.line, now);
        else if (v) {
          // the lunge, towards the circle as it is drawn
          const d = Math.hypot(cp.x - v.x, cp.y - v.y) || 1;
          v.lungeMs = 0;
          v.lungeX = (cp.x - v.x) / d;
          v.lungeY = (cp.y - v.y) / d;
        }
        // docs/SPEC-pve-stage2.md §6, CHARGE_FX: the charge's blow is heavier — a longer white flash, a bigger number
        const charge = s.attack === 'charge';
        // the way a dash went across the screen (+ right): as drawn, else (never drawn) its line's
        const dashX = v && v.dashSeen >= 0 ? v.dashX : fx.line ? Math.sign(fx.line.to[0] - fx.line.from[0]) : 0;
        if (s.result === 'hit') {
          wv?.hurt(undefined, undefined, charge ? CHARGE_FX.hitWhiteMs : undefined);
          const size = charge ? Math.min(CHARGE_FX.dmgMax, Math.round(dmgSize(s.dmg) * CHARGE_FX.dmgK)) : dmgSize(s.dmg);
          // (a charge's number on the side it came from: the greathorn, and its name, go on the other way)
          const nx = charge && dashX > 0.2 ? cp.x - 55 : cp.x + 50 + (charge ? 5 : 0);
          this.floaters.spawn(nx + (Math.random() - 0.5) * 30, cp.y - 20, String(s.dmg), { color: COLORS.damage, size, pop: charge ? 0.45 : 0.25, life: charge ? 900 : 700, rise: 45, smooth: true });
        } else if (s.result === 'blocked') {
          // (a dash's side is where it came from, not where the greathorn is now: on the circle)
          wv?.shieldBlock(charge && dashX !== 0 ? (dashX > 0 ? -1 : 1) : v && v.x < cp.x ? -1 : 1);
          this.floaters.spawn(cp.x + 40, cp.y - 40, 'BLOCKED', { color: COLORS.shield, size: 24, pop: 0.3 });
        } else if (s.attack !== 'melee') {
          const p = this.P(c.x, c.y);
          this.floaters.spawn(p.x, p.y - 40, 'MISS', { color: COLORS.muted, size: 22 });
        } else if (v) this.floaters.spawn(v.x, v.y - v.bodyH - 14, 'MISS', { color: COLORS.muted, size: 20 });
        break;
      }
      case 'windup': {
        // docs/SPEC-pve-stage2.md §6: a sporebloom casts — a squash and spores puffed up out of its head; a greathorn lowers
        // its head with a snort of dust; docs/SPEC-pve-stump-summon.md: a stumpback's summon starts with green motes. Only
        // once it shows
        const v = this.monsters.get(fx.id);
        if (!v) break;
        if (fx.attack === 'shot') v.castMs = 0;
        if (!v.visible) break;
        if (fx.attack === 'shot') this.particles.burst(v.x, v.y - v.bodyH + 14, 12, SPORE, 120, { life: 650, size: 6, shape: 'pollen', gravity: -40 });
        else if (fx.attack === 'charge') this.particles.burst(v.x + v.facing * 60, v.y - 40, 6, 0xeef4ff, 50, { life: 500, size: 7, endScale: 1.8, alpha: 0.7, shape: 'dot' });
        else if (fx.attack === 'summon') this.particles.burst(v.x, v.y - 10, 14, SUMMON_GLOW, 120, { life: 600, size: 7, shape: 'twinkle', gravity: -60 });
        break;
      }
      case 'stance': {
        // rooting: earth and spores at its foot; pulling up: clods thrown off; winded at the dash's end: a skid (CHARGE_FX)
        const v = this.monsters.get(fx.id);
        if (!v?.visible) break;
        if (fx.stance.kind === 'rooted') {
          this.particles.burst(v.x, v.y, 10, 0x5a3f26, 110, { life: 450, size: 5, shape: 'dot', gravity: 300 });
          this.particles.burst(v.x, v.y - 10, 6, SPORE, 60, { life: 600, size: 5, shape: 'pollen' });
        } else if (fx.stance.kind === 'uprooting') this.particles.burst(v.x, v.y, 14, 0x5a3f26, 160, { life: 550, size: 6, shape: 'chip', gravity: 360, spin: 5 });
        else this.skid(v, model.monsters.get(fx.id), fx.stance.since, now);
        break;
      }
      case 'shield':
        wv?.castSpell();
        break;
      case 'teleport': {
        const to = model.circle(fx.to);
        if (wv && to) {
          // (a knock from a dash still under way ends here: the wizard is on its new circle)
          if (this.knock) wv.position.set(this.knock.x, this.knock.y);
          this.knock = null;
          const p = this.circlePos(to);
          const ox = wv.x;
          const oy = wv.y;
          wv.position.set(p.x, p.y);
          wv.landed(ox - p.x, oy - p.y);
        }
        break;
      }
      case 'ult': {
        const c = model.circle(fx.from);
        if (c) {
          const p = this.circlePos(c);
          this.floaters.spawn(p.x, p.y - 150, 'ULTIMATE!', { color: COLORS.rage, size: 26, pop: 0.4, life: 900 });
        }
        if (wv && fx.to === fx.from) wv.castSpell();
        break;
      }
      case 'miss':
        if (fx.inscription) this.inscriptionView?.wrong();
        else this.selfInput.miss(now);
        break;
      case 'inscribe': {
        // the word just typed lights up: a few sparks off the sentence
        if (wv) this.particles.burst(wv.x, wv.y - 60, 8, COLORS.gold, 90, { life: 420, size: 6, shape: 'twinkle' });
        break;
      }
      case 'feedback':
        this.selfInput.feedback(fx.feedback);
        break;
      case 'waveCleared': {
        // the heal is shown here, not as vine lifesteal
        this.prevHp = model.wizard?.hp ?? -1;
        const c = model.wizard ? model.circle(model.wizard.circleId) : undefined;
        if (c && fx.heal > 0) {
          const p = this.circlePos(c);
          this.floaters.spawn(p.x - 50, p.y - 20, `+${fx.heal}`, { color: COLORS.self, size: dmgSize(fx.heal), life: 900, rise: 45, smooth: true });
        }
        break;
      }
      case 'rename': {
        // the old letters shatter off a renamed circle's name (the islands do it with sparks)
        if (fx.on === 'circle') {
          const v = this.circles.get(fx.id);
          if (v) this.particles.burst(v.plate.home.x, v.plate.home.y, 8, COLORS.gold, 90, { life: 380, size: 5, shape: 'twinkle' });
        }
        break;
      }
      default:
        break;
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.stop?.();
    this.stop = null;
    if (starRenderer() === this.app.renderer) setStarRenderer(this.prevStar);
    this.clear();
    const { kinds, sheetArt: _cut, ...rest } = this.art ?? { kinds: {}, sheetArt: null };
    for (const t of Object.values(rest)) t.destroy(true);
    for (const k of Object.values(kinds)) {
      for (const t of Object.values(k).flat()) if (t instanceof Texture) t.destroy(true);
      // a painted sheet: its poses are cuts of the loaded picture (the loader's: kept), its silhouettes cuts of one drawn here
      if (!k.sheet) continue;
      for (const t of k.sheet.poses) t.destroy(false);
      for (const [i, t] of k.sheet.coats.entries()) t.destroy(i === 0);
      k.sheet.ice.destroy(true);
    }
    this.app.destroy({ removeView: true }, { children: true });
  }
}

/** a → b by k (0..1), per channel. */
function lerpColor(a: number, b: number, k: number): number {
  const ch = (s: number) => {
    const x = (a >> s) & 0xff;
    const y = (b >> s) & 0xff;
    return Math.round(x + (y - x) * k) << s;
  };
  return ch(16) | ch(8) | ch(0);
}
