import { Container, type Renderer, type Texture } from 'pixi.js';
import { loadSkinFx } from '../assets/load.js';
import { DiamondShield } from './diamondShield.js';
import { SHIELD_ART, shieldArtOf, type ShieldArt } from './fxSkins.js';
import { FrameLoop } from './frameLoop.js';

/**
 * v2.28.5 the shield dome round a wizard (sprites/shield_dome.webp, the owner's violet hexagon sheet): `form` plays
 * once when the shield goes up, `hold` loops slowly while it lasts, `break` plays once when it blocks a shot. The game
 * decides everything (scene/PlayerView passes the server's shield state); this only shows it, by time:
 *  - form: FORM_MS (the four frames evenly) — short, since the game's shield lasts at most SHIELD_MS (3 s, v2.35.0) and is up
 *    from the cast; it starts with the staff going up (the shield event), so it overlaps the cast's second half;
 *  - hold: frames 5–8 back and forth (5 6 7 8 7 6 …), HOLD_STEP_MS each: a slow change of brightness, no flicker;
 *    the last END_FADE_MS of a shield that times out fade it away (no break: nothing hit it);
 *  - break: BREAK_MS (four frames evenly; the last fades out), the dome a little larger as its pieces spread
 *    (BREAK_GROW). The painted flash is on the dome's upper right: the dome is mirrored for a shot from the left.
 * One canvas and one anchor (the middle of the dome's base) for every frame, so the dome never shifts. Sizes in the
 * parent's units: `size(h)` makes the dome h tall above its base and SQUEEZE × its painted width.
 */
const FORM_MS = 240;
const HOLD_STEP_MS = 330;
const END_FADE_MS = 250;
const BREAK_MS = 320;
const BREAK_GROW = 0.08;
/** The painted dome is opaque in the middle: it is shown at this opacity, a see-through veil over the wizard. */
const DOME_A = 0.65;
/** Width of the dome against its painted proportions (narrower, so it hugs the wizard rather than the island). */
const SQUEEZE = 0.8;
const HOLD_ORDER = [0, 1, 2, 3, 2, 1] as const;

type State = 'off' | 'form' | 'hold' | 'break';

export class ShieldFx extends Container {
  private form!: FrameLoop;
  private hold!: FrameLoop;
  private brk!: FrameLoop;
  /** docs/SPEC-fx-slots.md: the art drawn (the worn shield effect's), and the height last asked for (0: none yet). */
  private look: ShieldArt | null = null;
  private diamond: DiamondShield | null = null;
  private h = 0;
  private state: State = 'off';
  private t = 0;
  /** +1: the shot came from the right (the painted flash side), -1: from the left. */
  private side = 1;
  private k = 1;

  /** docs/SPEC-shop-fx-preview.md §1: `renderer` puts the diamond shell together (the page's figures give theirs; by default the match's stage). */
  constructor(
    look: ShieldArt = shieldArtOf(null),
    private readonly renderer: Renderer | null = null,
  ) {
    super();
    this.dress(look);
    this.clear();
  }

  /** docs/SPEC-fx-slots.md: draw with `look` (a shield effect's art); the same art again changes nothing. Keeps the size asked for. */
  dress(look: ShieldArt): void {
    if (look === this.look) return;
    this.look = look;
    if (look.sheet) void loadSkinFx(look.sheet);
    this.removeChildren().forEach((c) => c.destroy());
    // docs/SPEC-shield-starweaver.md: the diamond shell is drawn in code (it plays the same form, hold and break)
    this.diamond = look.diamond ? new DiamondShield(this.renderer) : null;
    const s = (look.frames ?? SHIELD_ART.default!.frames!)();
    this.form = new FrameLoop(s.form, 1, 1);
    this.hold = new FrameLoop(s.hold, 1, 1);
    this.brk = new FrameLoop(s.break, 1, 1);
    this.addChild(this.form, this.hold, this.brk);
    if (this.diamond) this.addChild(this.diamond);
    this.form.visible = this.hold.visible = this.brk.visible = false;
    if (this.diamond) this.diamond.visible = false;
    if (this.h > 0) this.size(this.h);
  }

  /** The dome `h` tall above its base (parent units). */
  size(h: number): void {
    this.h = h;
    const t: Texture = (this.look?.frames ?? SHIELD_ART.default!.frames!)().hold[0]!;
    this.k = h / (t.height * (t.defaultAnchor?.y ?? 1));
    this.diamond?.size(h);
  }

  /** Gone at once (death, a new match). */
  clear(): void {
    this.state = 'off';
    this.form.visible = this.hold.visible = this.brk.visible = false;
    if (this.diamond) this.diamond.visible = false;
  }

  /** A shot hit the dome from `side` (+1 right, -1 left): it breaks, once. */
  block(side: number): void {
    if (this.state !== 'form' && this.state !== 'hold') return;
    this.side = side < 0 ? -1 : 1;
    this.state = 'break';
    this.t = 0;
  }

  /**
   * One frame. `up`: the game's shield is up and unbroken; `broken`: it broke (if no block came first, it breaks from
   * the right); `left`: ms the shield still lasts; `tint` / `alpha`: the fx colour and the wizard's own opacity.
   */
  update(dt: number, up: boolean, broken: boolean, left: number, tint: number, alpha: number): void {
    if (up && (this.state === 'off' || this.state === 'break')) {
      this.state = 'form';
      this.t = 0;
      this.diamond?.reset();
    } else if (!up && (this.state === 'form' || this.state === 'hold')) {
      if (broken) this.block(this.side);
      else this.state = 'off';
    }
    this.t += dt;
    if (this.state === 'form' && this.t >= FORM_MS) {
      this.state = 'hold';
      this.t -= FORM_MS;
    }
    if (this.state === 'break' && this.t >= (this.look?.breakMs ?? BREAK_MS)) this.state = 'off';
    if (this.diamond) {
      // docs/SPEC-shield-starweaver.md: the same states and times, drawn as the diamond shell
      this.form.visible = this.hold.visible = this.brk.visible = false;
      const fade = this.state === 'hold' ? Math.min(1, Math.max(0, left / END_FADE_MS)) : 1;
      const brk = this.look?.breakMs ?? BREAK_MS;
      const dur = this.state === 'form' ? FORM_MS : brk;
      const grow = this.state === 'break' ? 1 + BREAK_GROW * Math.min(1, this.t / brk) : 1;
      this.diamond.render(this.state, this.t, dur, this.side, DOME_A * alpha * fade * (this.state === 'break' ? 1.25 : 1), grow, performance.now());
      this.diamond.tint = tint;
      return;
    }
    this.form.visible = this.state === 'form';
    this.hold.visible = this.state === 'hold';
    this.brk.visible = this.state === 'break';
    const sx = this.k * SQUEEZE;
    if (this.state === 'form') {
      this.form.show(Math.min(3, Math.floor((this.t / FORM_MS) * 4)));
      this.place(this.form, sx, this.k, DOME_A * alpha, tint);
    } else if (this.state === 'hold') {
      this.hold.show(HOLD_ORDER[Math.floor(this.t / HOLD_STEP_MS) % HOLD_ORDER.length]!);
      this.place(this.hold, sx, this.k, DOME_A * alpha * Math.min(1, Math.max(0, left / END_FADE_MS)), tint);
    } else if (this.state === 'break') {
      const u = this.t / BREAK_MS;
      const f = Math.min(3, Math.floor(u * 4));
      this.brk.show(f);
      const g = 1 + BREAK_GROW * u;
      // The last frame (the pieces) fades out over its quarter.
      const a = f < 3 ? 1 : 1 - (u - 0.75) / 0.25;
      this.place(this.brk, sx * g * this.side, this.k * g, DOME_A * 1.25 * alpha * Math.max(0, a), tint);
    }
  }

  private place(o: FrameLoop, sx: number, sy: number, a: number, tint: number): void {
    o.scale.set(sx, sy);
    o.alpha = Math.min(1, a);
    o.tint = tint;
  }
}
