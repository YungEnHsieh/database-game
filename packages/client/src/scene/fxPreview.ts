/**
 * docs/SPEC-shop-fx-preview.md: the teleport and shield effects played on the page — round the item page's and /wizard's wizard
 * (FigurePicture, scene/figureRenderer.ts), or on their own on a hovered card (FxPicture). The match's own code (TeleportFx,
 * ShieldFx, DiamondShield, the timelines of scene/fxTimeline.ts), drawn by the page figures' renderer. Loaded only when an effect is
 * asked for (components/WizardFigure.tsx, components/FxCanvas.tsx import it dynamically), so the lobby's first screen does not carry
 * the effects' code.
 */
import { Container, getCanvasTexture, hasCachedCanvasTexture, type Renderer } from 'pixi.js';
import { loadArt, loadSkinFx } from '../assets/load.js';
import { loader } from '../assets/loader.js';
import { SPRITE_DIR } from '../assets/manifest.js';
import { SHIELD_FILE } from '../assets/shieldArt.js';
import { SHIELD_STARWEAVER_FILE } from '../assets/shieldStarweaverArt.js';
import { TELEPORT_FILE } from '../assets/teleportArt.js';
import { diamondSheetReady } from './diamondShield.js';
import { BODY, ISLAND_PX } from './feetRing.js';
import type { FigureFx, FxShow } from './figureRenderer.js';
import { shieldArtOf, teleportArtOf, type TeleportArt } from './fxSkins.js';
import { FIG_Y, PREVIEW_FIRST_MS, PREVIEW_ROUND_MS, SHIELD_DOME_H, SHIELD_DOME_LIFT, TP_GHOST_WHITE, cuesBetween, roundAt, shieldMoment, teleportMoment, teleportRound, type FxCue } from './fxTimeline.js';
import { ShieldFx } from './shieldFx.js';
import { TeleportFx } from './teleportFx.js';
import { RIG_K, WIZARD_H, WizardRig, type RigInput } from './wizardRig.js';
import type { Outfit } from './outfits/index.js';

/** Body units per art px: PlayerView's sprite scale at the scene's nominal pixel target (no snapping to whole screen pixels). */
const SPRITE_K = ISLAND_PX / BODY;
/** The wizard's height in body units (PlayerView wizH()). */
const WIZ_H = WIZARD_H * SPRITE_K;
/** Figure px per body unit: the effects' units inside a FigurePicture, whose root is in figure px. */
const FIG_PER_BODY = 1 / (RIG_K * SPRITE_K);
/** The next round counts as on screen this early (ms), so a figure drawn at 30 fps switches to every frame in time for it. */
const BUSY_AHEAD_MS = 50;
/** The longest step between two drawn moments (ms): after a pause (the window in the background) the effects do not leap. */
const MAX_DT = 100;

/**
 * Everything the effect `show` needs is in (or failed): the art table, its sheet (the default's are the shared tier-3 sheets, the
 * skins' tier-4 ones), the diamond shell's own picture. Never rejects. docs/SPEC-shop-fx-preview.md §7.
 */
export async function fxArtReady(show: FxShow): Promise<void> {
  try {
    await loadArt();
    if (show.kind === 'teleport') await loadSkinFx(teleportArtOf(show.id).sheet ?? TELEPORT_FILE);
    else {
      const look = shieldArtOf(show.id);
      if (look.diamond) {
        // scene/diamondShield.ts draws from its own <img> of this sheet: the same URL, so it comes from the cache
        await loader.need([SPRITE_DIR + SHIELD_STARWEAVER_FILE]).catch(() => {});
        await diamondSheetReady();
      } else await loadSkinFx(look.sheet ?? SHIELD_FILE);
    }
  } catch {
    // the effect stays undrawn, as in the match
  }
}

/**
 * One effect played in rounds (docs/SPEC-shop-fx-preview.md §1), laid out as PlayerView lays it: body units, the origin the island's
 * feet point (the wizard's feet FIG_Y lower), the teleport's back layers under the wizard, its front layers over it, the shield over
 * everything. With a wizard (`hold`), it moves the wizard as the match does (the jump, the landing, the staff raised for the shield)
 * and leaves the ghost; without one it is the effect alone (a card).
 */
export class FxPlayer implements FigureFx {
  readonly view = new Container();
  /** The wizard: at FIG_Y + its lift, squashed and stretched about its feet; art px → body units inside. */
  private readonly fig = new Container();
  private readonly art = new Container();
  private rig: WizardRig | null = null;
  private readonly ghostArt = new Container();
  private ghost: WizardRig | null = null;
  private readonly tpOut: TeleportFx | null = null;
  private readonly tpIn: TeleportFx | null = null;
  private readonly shield: ShieldFx | null = null;
  private readonly look: TeleportArt;
  private readonly round: number;
  private start = NaN;
  private last = NaN;
  private on = false;

  private readonly firstMs: number;
  private readonly cue: ((c: FxCue) => void) | null;
  /** What the ghost wears (the wizard's outfit). */
  private readonly outfit: Outfit | undefined;

  /**
   * `firstMs`: before the first round (the item page waits a moment; a hovered card starts at once); `cue`: the first round's sounds
   * (docs/SPEC-shop-fx-preview.md §3: only the item page passes it); `outfit`: what the ghost wears.
   */
  constructor(
    private readonly renderer: Renderer,
    readonly show: FxShow,
    o: { firstMs?: number; cue?: (c: FxCue) => void; outfit?: Outfit } = {},
  ) {
    this.firstMs = o.firstMs ?? PREVIEW_FIRST_MS;
    this.cue = o.cue ?? null;
    this.outfit = o.outfit;
    this.look = teleportArtOf(show.kind === 'teleport' ? show.id : null);
    this.round = show.kind === 'teleport' ? teleportRound(this.look.tailMs, this.look.inMs).round : PREVIEW_ROUND_MS;
    this.art.scale.set(SPRITE_K);
    this.fig.addChild(this.art);
    this.fig.y = FIG_Y;
    if (show.kind === 'teleport') {
      this.tpOut = new TeleportFx(this.look, renderer);
      this.tpIn = new TeleportFx(this.look, renderer);
      this.tpOut.place(0, 0, 1);
      this.tpIn.place(0, 0, 1);
      this.view.addChild(this.tpOut.back, this.tpIn.back, this.ghostArt, this.fig, this.tpOut.front, this.tpIn.front);
    } else {
      this.shield = new ShieldFx(shieldArtOf(show.id), renderer);
      this.shield.size(WIZ_H * SHIELD_DOME_H);
      this.shield.y = FIG_Y + 1 - WIZ_H * SHIELD_DOME_LIFT;
      this.view.addChild(this.fig, this.shield);
    }
    this.ghostArt.visible = false;
  }

  /** Placed inside a FigurePicture's root (figure px, the origin at the feet). */
  get figureScale(): number {
    return FIG_PER_BODY;
  }

  get feetY(): number {
    return FIG_Y;
  }

  hold(rig: WizardRig): void {
    this.rig = rig;
    rig.scale.set(RIG_K);
    rig.position.set(0, 0);
    this.art.addChild(rig);
  }

  release(): WizardRig | null {
    const rig = this.rig;
    if (rig) {
      this.art.removeChild(rig);
      rig.scale.set(1);
    }
    this.rig = null;
    return rig;
  }

  /** An effect is on screen at `now`, or starts within BUSY_AHEAD_MS (the page draws every frame then). */
  busy(now: number): boolean {
    if (Number.isNaN(this.start)) return false;
    return this.on || this.activeAt(now + BUSY_AHEAD_MS - this.start);
  }

  private activeAt(ms: number): boolean {
    const { n, u } = roundAt(ms, this.round, this.firstMs);
    if (n < 0) return false;
    return this.show.kind === 'teleport' ? teleportMoment(u, this.look.tailMs, this.look.inMs).busy : shieldMoment(u).up;
  }

  /** Pose the wizard (as `input`, moved by the effect) and the effect for `now` (ms, the page's clock). */
  step(now: number, input: RigInput): void {
    if (Number.isNaN(this.start)) this.start = this.last = now;
    const dt = Math.max(0, Math.min(MAX_DT, now - this.last));
    const before = this.last - this.start;
    this.last = now;
    const ms = now - this.start;
    const { n, u } = roundAt(ms, this.round, this.firstMs);
    // §3: the first round's sounds, once each
    if (this.cue && n <= 0) for (const c of cuesBetween(this.show.kind, before, ms, this.look.tailMs, this.look.inMs, this.firstMs)) this.cue(c);
    let cast = 0;
    if (this.show.kind === 'teleport') {
      const m = teleportMoment(n < 0 ? -1 : u, this.look.tailMs, this.look.inMs);
      this.on = m.busy;
      if (m.out) this.tpOut!.set(m.out, now);
      else this.tpOut!.hide();
      if (m.inn) this.tpIn!.set(m.inn, now);
      else this.tpIn!.hide();
      const [sx, sy, lift, alpha] = m.move;
      this.fig.scale.set(sx, sy);
      this.fig.y = FIG_Y + lift;
      this.fig.alpha = alpha;
      this.poseGhost(m.ghostA, m.ghostFollows, input);
    } else {
      const m = shieldMoment(n < 0 ? -1 : u);
      this.on = m.up;
      cast = m.cast;
      this.shield!.update(dt, m.up, false, m.left, 0xffffff, 1);
    }
    this.rig?.update(cast > input.cast ? { ...input, cast } : input);
  }

  /** PlayerView updateGhost: a second wizard, washed and see-through, following the pose while the channel runs, then left where it vanished. */
  private poseGhost(a: number, follows: boolean, input: RigInput): void {
    if (!this.rig || a <= 0.01) {
      this.ghostArt.visible = false;
      return;
    }
    if (!this.ghost) {
      this.ghost = new WizardRig('wand', this.outfit, this.renderer);
      this.ghost.scale.set(RIG_K);
      this.ghost.tint = this.look.ghostTint;
      this.ghost.white(TP_GHOST_WHITE);
      this.ghostArt.addChild(this.ghost);
    }
    if (follows) {
      this.ghost.update(input);
      this.ghostArt.scale.set(SPRITE_K * this.fig.scale.x, SPRITE_K * this.fig.scale.y);
      this.ghostArt.position.set(0, this.fig.y);
    }
    this.ghostArt.alpha = a;
    this.ghostArt.visible = true;
  }

  /** Gives the wizard back (FigurePicture keeps it), then drops the effects, their render textures and the ghost. */
  destroy(): void {
    this.release();
    this.view.destroy({ children: true });
  }
}

/**
 * docs/SPEC-shop-fx-preview.md §2: a hovered card's effect on its own, in a square canvas (the caller sizes it in device px), framed
 * as the card's still picture: the whole effect, standing on the square's bottom. Body units round the effect's origin: the box
 * every moment of the effect fits in, measured on the real effects (half its width, its top, its bottom) — the starweaver teleport's
 * constellation rises far above its swirl, the starweaver shell reaches lower than the dome.
 */
const CARD_BOX = {
  teleport: { half: 39, top: -68, bottom: 18 },
  teleStarweaver: { half: 47, top: -109, bottom: 13 },
  shield: { half: 42, top: -72, bottom: 1 },
  shieldDiamond: { half: 42, top: -72, bottom: 9 },
} as const;
const cardBox = (show: FxShow) =>
  show.kind === 'teleport' ? (teleportArtOf(show.id).constellation ? CARD_BOX.teleStarweaver : CARD_BOX.teleport) : shieldArtOf(show.id).diamond ? CARD_BOX.shieldDiamond : CARD_BOX.shield;

export class FxPicture {
  private readonly root = new Container();
  readonly fx: FxPlayer;

  constructor(
    private readonly renderer: Renderer,
    private readonly canvas: HTMLCanvasElement,
    show: FxShow,
  ) {
    this.fx = new FxPlayer(renderer, show, { firstMs: 0 });
    this.root.addChild(this.fx.view);
  }

  draw(now: number): void {
    const b = cardBox(this.fx.show);
    const side = Math.max(2 * b.half, b.bottom - b.top);
    const k = this.canvas.width / side;
    this.root.scale.set(k);
    this.root.position.set(this.canvas.width / 2, this.canvas.height - b.bottom * k);
    this.fx.step(now, { t: now, phase: 0, hurt: 0, cast: 0, attack: 0 });
    this.canvas.getContext('2d')!.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.renderer.render({ container: this.root, target: this.canvas, clear: true, clearColor: [0, 0, 0, 0] });
  }

  destroy(): void {
    this.root.removeChildren();
    this.fx.destroy();
    this.root.destroy();
    if (hasCachedCanvasTexture(this.canvas)) getCanvasTexture(this.canvas).destroy(true);
  }
}
