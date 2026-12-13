import { CanvasSource, ColorMatrixFilter, Container, ImageSource, Mesh, MeshGeometry, Rectangle, RenderTexture, Sprite, Texture, type ColorMatrix, type Renderer, type TilingSprite } from 'pixi.js';
import { spriteUrl } from '../assets/load.js';
import { FLASH_RECTS, SHELL_MARKS, SHELL_RECT, SHIELD_STARWEAVER_FILE } from '../assets/shieldStarweaverArt.js';
import { placeSky, skyLayers, starRenderer, type StarFlow } from './starFlow.js';

/**
 * docs/SPEC-shield-starweaver.md: the starweaver shield — a cut diamond shell round the wizard, an octagonal gem turning slowly about
 * its upright axis. Every face is the painted front face (`sprites/shield_starweaver.webp`, the shell seen from the front) laid onto
 * it, shaded by how it faces the light, with a glint; the faces behind show faintly through. A flowing starry sky (starFlow) is laid
 * over it; a break cuts the front faces into triangle shards that fly off, with the painted crescent flash on the side hit.
 *
 * docs/SPEC-star-flow-gpu.md §3: put together by the GPU (it was drawn on a canvas every frame and uploaded: about 36 ms of the page's
 * main thread each time its sky was repainted). The faces are meshes of the painting, the shards too, the stars and ridges sprites;
 * each frame they are drawn into a render texture the size of the old canvas (W × H: the shell's px with room round it), shown as one
 * sprite whose anchor is the middle of the shell's flat bottom. The pictures are uploaded once. Sizes in the shell picture's px until
 * `size()`.
 */

const SIDES = 8;
/** One turn while it holds (ms). */
const SPIN_MS = 6000;
/** The light (towards the viewer, from the upper left) and the shading — gentle, as the star core's (SPEC-starry-staff §9). */
const LIGHT = norm([-0.45, -0.5, 0.74]);
const AMBIENT = 0.72;
const DIFFUSE = 0.34;
const GLINT = 0.35;
const GLINT_POW = 12;
/** The painted shell is nearly opaque: the front faces are laid at FRONT_A (the wizard shows through), the faces behind at BACK_A. */
const FRONT_A = 0.95;
const BACK_A = 0.3;
/** The ridges, drawn over the faces (the shell's outline stays clear while its faces are see-through). */
const RIDGE_A = 0.85;
/** The starry sky laid over the shell (added light). */
const SKY: StarFlow = { opacity: 0.45, vx: 5, vy: -2 };
/** Room round the shell on the canvas for the shards and the flash (shell px). */
const PAD_X = 130;
const PAD_TOP = 140;
const PAD_BOTTOM = 40;
/** Narrower than painted, so it hugs the wizard. Its size against the default dome's `h`: 0.9 first (the apex level with the dome's
 *  top), then 20% larger (owner 2026-11-13): 0.9 × 1.2. */
const SQUEEZE = 0.9;
const HEIGHT = 1.08;
/** How far below the default dome's base it sits (share of `h`; owner 2026-11-13: lower — its faded bottom reads as floating). */
const DROP = 0.1;
/** The shell's bottom fades out over this share of its height (no hard edge on the ground), down to BOTTOM_LEFT of its opacity. */
const BOTTOM_FADE = 0.3;
const BOTTOM_LEFT = 0.1;
/**
 * The break (owner 2026-11-13: slower, with stars, lingering): the shell flares and cracks (CRACK of the break), then the shards drift
 * out, slowing down and hanging there (how far: shell px; how far they sink; how much they turn), fading from SHARD_FADE; at most
 * SHARDS (with the stars, within the epic budget of 24 pieces, docs/SPEC-theme-bundles.md §1.4).
 */
const CRACK = 0.08;
const SHARD_FLY = 105;
const SHARD_FALL = 22;
const SHARD_TURN = 1.3;
const SHARD_FADE = 0.55;
const SHARDS = 16;
/** Stars bursting from the hit, twinkling and drifting up (count, how far, size range in shell px), fading from STAR_FADE. */
const STARS = 8;
const STAR_FLY = 130;
const STAR_R: readonly [number, number] = [18, 30];
const STAR_FADE = 0.5;
/** The flash plays over this share of the break (its last frame fading). */
const FLASH_SPAN = 0.6;
/** The flash: its width against the shell's, and where its middle sits (shares of the shell's width / height, the hit side). */
const FLASH_W = 0.85;
const FLASH_AT: readonly [number, number] = [0.3, 0.68];

function norm(v: number[]): [number, number, number] {
  const l = Math.hypot(v[0]!, v[1]!, v[2]!);
  return [v[0]! / l, v[1]! / l, v[2]! / l];
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (t: number) => t * t * (3 - 2 * t);

/**
 * A four-point star, `r` px to its points: a warm gold glow and a gold star with a white core, painted over (not added light: on the
 * bright sky added light washes out).
 */
function star4(g: CanvasRenderingContext2D, x: number, y: number, r: number, a: number): void {
  if (a <= 0.01 || r <= 0.3) return;
  g.save();
  g.globalAlpha = Math.min(1, a);
  const glow = g.createRadialGradient(x, y, 0, x, y, r * 1.5);
  glow.addColorStop(0, 'rgba(255,214,120,0.6)');
  glow.addColorStop(1, 'rgba(255,214,120,0)');
  g.fillStyle = glow;
  g.fillRect(x - r * 1.5, y - r * 1.5, r * 3, r * 3);
  const path = (k: number) => {
    const R = r * k;
    const w = R * 0.2;
    g.beginPath();
    g.moveTo(x, y - R);
    g.quadraticCurveTo(x + w, y - w, x + R, y);
    g.quadraticCurveTo(x + w, y + w, x, y + R);
    g.quadraticCurveTo(x - w, y + w, x - R, y);
    g.quadraticCurveTo(x - w, y - w, x, y - R);
  };
  path(1);
  g.fillStyle = '#f6c65b';
  g.fill();
  path(0.62);
  g.fillStyle = '#fffaf0';
  g.fill();
  g.restore();
}


/** The picture the shell is put together on: the shell's px with room round it. */
const W = SHELL_RECT.w + 2 * PAD_X;
const H = SHELL_RECT.h + PAD_TOP + PAD_BOTTOM;
/** Colours: a face's shade, its glint, its ridges, the flare of a crack. */
const SHADE = 0x28286e;
const GLINT_C = 0xfff8eb;
const RIDGE_C = 0xffe4a0;
const RIDGE_W = 1.8;
const FLARE: readonly [number, number, number] = [1, 250 / 255, 235 / 255];
/** The four-point star is painted once at this radius and scaled. */
const STAR_REF = 32;

type P3 = [number, number, number];
interface Face {
  /** Screen points (picture px). */
  pts: number[];
  /** The painting's points (source px) in the same order. */
  src: number[];
  n: P3;
  z: number;
  /** Pavilion (lower) or crown. */
  low: boolean;
}
interface Shard {
  src: number[];
  pts: number[];
  cx: number;
  cy: number;
  vx: number;
  vy: number;
  turn: number;
  /** Its glint's twinkle phase (radians). */
  tw: number;
}
interface Star {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  tw: number;
}

/** The sheet, loaded once on first use. */
let sheet: HTMLImageElement | null = null;
let sheetReady = false;
let sheetLoad: Promise<void> | null = null;
function loadSheet(): Promise<void> {
  if (sheetLoad) return sheetLoad;
  if (typeof Image === 'undefined') return Promise.resolve();
  const img = (sheet = new Image());
  sheetLoad = new Promise((done) => {
    img.onload = () => {
      sheetReady = true;
      done();
    };
    // a sheet that does not come leaves the shield undrawn (as before); nothing waits on it for ever
    img.onerror = () => done();
  });
  img.src = spriteUrl(SHIELD_STARWEAVER_FILE);
  return sheetLoad;
}

/** docs/SPEC-shop-fx-preview.md §7: the shell's sheet is in (or failed); a preview waits for it before its first round. */
export const diamondSheetReady = (): Promise<void> => loadSheet();

const canvasOf = (w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
};
const textureOf = (c: HTMLCanvasElement) => new Texture({ source: new CanvasSource({ resource: c, scaleMode: 'linear' }) });

/**
 * The pictures every shield shares, made once the sheet is in: the shell, the shell as a white shape (a face's shade is laid with it,
 * so it colours only what is painted), the flash's frames, a four-point star, a soft line (the ridges) and the bottom's fade.
 */
interface Art {
  shell: Texture;
  solid: Texture;
  flash: Texture[];
  star: Texture;
  line: Texture;
  fade: Texture;
}
let art: Art | null = null;
function shieldArt(): Art | null {
  if (art || !sheet || !sheetReady) return art;
  const [shell, sg] = canvasOf(SHELL_RECT.w, SHELL_RECT.h);
  sg.drawImage(sheet, SHELL_RECT.x, SHELL_RECT.y, SHELL_RECT.w, SHELL_RECT.h, 0, 0, SHELL_RECT.w, SHELL_RECT.h);
  const [solid, og] = canvasOf(SHELL_RECT.w, SHELL_RECT.h);
  og.drawImage(shell, 0, 0);
  og.globalCompositeOperation = 'source-in';
  og.fillStyle = '#fff';
  og.fillRect(0, 0, solid.width, solid.height);
  const source = new ImageSource({ resource: sheet });
  const [star, tg] = canvasOf(STAR_REF * 3, STAR_REF * 3);
  star4(tg, STAR_REF * 1.5, STAR_REF * 1.5, STAR_REF, 1);
  // a line two px thick with a clear px above and below: stretched, its long edges come out soft
  const [line, lg] = canvasOf(1, 4);
  lg.fillStyle = '#fff';
  lg.fillRect(0, 1, 1, 2);
  // the shell's lower part fading out towards the ground (owner 2026-11-13): what is rubbed out, from FADE_Y0 down
  const [fade, fg] = canvasOf(1, H - FADE_Y0);
  const grad = fg.createLinearGradient(0, 0, 0, FADE_Y1 - FADE_Y0);
  grad.addColorStop(0, 'rgba(0,0,0,0)');
  grad.addColorStop(1, `rgba(0,0,0,${1 - BOTTOM_LEFT})`);
  fg.fillStyle = grad;
  fg.fillRect(0, 0, 1, fade.height);
  art = {
    shell: textureOf(shell),
    solid: textureOf(solid),
    flash: FLASH_RECTS.map((r) => new Texture({ source, frame: new Rectangle(r.x, r.y, r.w, r.h) })),
    star: textureOf(star),
    line: textureOf(line),
    fade: textureOf(fade),
  };
  return art;
}
const FADE_Y1 = PAD_TOP + SHELL_MARKS.bottomY;
const FADE_Y0 = FADE_Y1 - SHELL_RECT.h * BOTTOM_FADE;

/** A triangle or quad of the painting as a mesh: `src` (the painting's px) fixed, the screen points written every frame. */
function patch(n: 3 | 4): { geometry: MeshGeometry; pos: Float32Array; uvs: Float32Array } {
  const pos = new Float32Array(n * 2);
  const uvs = new Float32Array(n * 2);
  const geometry = new MeshGeometry({ positions: pos, uvs, indices: new Uint32Array(n === 3 ? [0, 1, 2] : [0, 1, 2, 0, 2, 3]) });
  return { geometry, pos, uvs };
}
function setPatch(p: { geometry: MeshGeometry; pos: Float32Array; uvs: Float32Array }, pts: readonly number[], src?: readonly number[]): void {
  p.pos.set(pts);
  p.geometry.getBuffer('aPosition').update();
  if (!src) return;
  for (let i = 0; i < src.length; i += 2) {
    p.uvs[i] = src[i]! / SHELL_RECT.w;
    p.uvs[i + 1] = src[i + 1]! / SHELL_RECT.h;
  }
  p.geometry.getBuffer('aUV').update();
}

/** One face: its painting, its shade and glint over it (the same shape), its ridges; drawn together, back to front by `zIndex`. */
interface FaceArt {
  group: Container;
  patch: ReturnType<typeof patch>;
  paint: Mesh;
  shade: Mesh;
  glint: Mesh;
  ridges: Sprite[];
}
/** One shard of a break: its piece of the painting and its twinkling glint. */
interface ShardArt {
  patch: ReturnType<typeof patch>;
  mesh: Mesh;
  glint: Sprite;
}

/**
 * A triangle of the painting a hair (0.6 px) larger, as the canvas drew it (starCore `tri`: each corner pushed out from the middle,
 * the painting carried on past its edge), so the shards keep their size.
 */
function grown(pts: readonly number[], src: readonly number[]): { pts: number[]; src: number[] } {
  const mx = (pts[0]! + pts[2]! + pts[4]!) / 3;
  const my = (pts[1]! + pts[3]! + pts[5]!) / 3;
  const det = (pts[2]! - pts[0]!) * (pts[5]! - pts[1]!) - (pts[4]! - pts[0]!) * (pts[3]! - pts[1]!);
  if (Math.abs(det) < 1e-6) return { pts: [...pts], src: [...src] };
  const out = { pts: [] as number[], src: [] as number[] };
  for (let i = 0; i < 6; i += 2) {
    const l = Math.hypot(pts[i]! - mx, pts[i + 1]! - my) || 1;
    const x = pts[i]! + ((pts[i]! - mx) / l) * 0.6;
    const y = pts[i + 1]! + ((pts[i + 1]! - my) / l) * 0.6;
    // where that point is in the triangle (shares of its corners), and so in the painting
    const b = ((x - pts[0]!) * (pts[5]! - pts[1]!) - (pts[4]! - pts[0]!) * (y - pts[1]!)) / det;
    const c = ((pts[2]! - pts[0]!) * (y - pts[1]!) - (x - pts[0]!) * (pts[3]! - pts[1]!)) / det;
    const a = 1 - b - c;
    out.pts.push(x, y);
    out.src.push(a * src[0]! + b * src[2]! + c * src[4]!, a * src[1]! + b * src[3]! + c * src[5]!);
  }
  return out;
}

/** A four-point star sprite at (x, y), `r` px to its points (star4 painted once, scaled). */
function placeStar(sp: Sprite, x: number, y: number, r: number, a: number): void {
  sp.visible = a > 0.01 && r > 0.3;
  if (!sp.visible) return;
  sp.position.set(x, y);
  sp.scale.set(r / STAR_REF);
  sp.alpha = Math.min(1, a);
}

export type DiamondState = 'off' | 'form' | 'hold' | 'break';

export class DiamondShield extends Container {
  /** The four pictures of a frame: the shell; what is outside it; the sky cut to it; all of it together (the one shown). */
  private readonly rtShell = RenderTexture.create({ width: W, height: H, resolution: 1, scaleMode: 'linear', antialias: true });
  private readonly rtOutside = RenderTexture.create({ width: W, height: H, resolution: 1, scaleMode: 'linear' });
  private readonly rtSky = RenderTexture.create({ width: W, height: H, resolution: 1, scaleMode: 'linear' });
  private readonly rtOut = RenderTexture.create({ width: W, height: H, resolution: 1, scaleMode: 'linear', antialias: true });
  private readonly shellRoot = new Container();
  private readonly outsideRoot = new Container();
  private readonly skyRoot = new Container();
  private readonly outRoot = new Container();
  private readonly sprite = new Sprite(this.rtOut);
  private readonly skyTiles: TilingSprite[] = skyLayers(W, H);
  private readonly shellPic = new Sprite(this.rtShell);
  private readonly skyPic = new Sprite(this.rtSky);
  private readonly fadePic = new Sprite();
  private readonly breakLayer = new Container();
  private readonly flashPic = new Sprite();
  private readonly flare = new ColorMatrixFilter();
  private faceArt: FaceArt[] = [];
  private shardArt: ShardArt[] = [];
  private starArt: Sprite[] = [];
  private built = false;
  private shards: Shard[] = [];
  private stars: Star[] = [];
  private breakSpin = 0;
  private k = 1;

  /** docs/SPEC-shop-fx-preview.md §1: `renderer` puts it together (the page's figures give theirs); by default the match's stage. */
  constructor(private readonly renderer: Renderer | null = null) {
    super();
    void loadSheet();
    this.sprite.anchor.set(0.5, (PAD_TOP + SHELL_RECT.h) / H);
    this.addChild(this.sprite);
    // what is outside the shell: white, less the shell (drawn over a white clear)
    const cut = new Sprite(this.rtShell);
    cut.blendMode = 'erase';
    this.outsideRoot.addChild(cut);
    // the sky, less what is outside the shell
    const outside = new Sprite(this.rtOutside);
    outside.blendMode = 'erase';
    this.skyRoot.addChild(...this.skyTiles, outside);
    // all of it: the shell, the sky added over it, the bottom rubbed out; a break's shards and stars, its flash added
    this.skyPic.blendMode = 'add';
    this.skyPic.alpha = SKY.opacity;
    this.fadePic.blendMode = 'erase';
    this.fadePic.position.set(0, FADE_Y0);
    this.flashPic.blendMode = 'add';
    this.flashPic.anchor.set(0.5);
    this.outRoot.addChild(this.shellPic, this.skyPic, this.fadePic, this.breakLayer, this.flashPic);
  }

  /** The meshes and sprites, once the pictures are in. */
  private build(a: Art): void {
    this.built = true;
    this.fadePic.texture = a.fade;
    this.fadePic.width = W;
    for (let i = 0; i < SIDES * 2; i++) {
      const p = patch(i % 2 ? 4 : 3);
      const group = new Container();
      const paint = new Mesh({ geometry: p.geometry, texture: a.shell });
      const shade = new Mesh({ geometry: p.geometry, texture: a.solid });
      shade.tint = SHADE;
      const glint = new Mesh({ geometry: p.geometry, texture: Texture.WHITE });
      glint.tint = GLINT_C;
      glint.blendMode = 'add';
      const ridges = Array.from({ length: i % 2 ? 4 : 3 }, () => {
        const sp = new Sprite(a.line);
        sp.anchor.set(0, 0.5);
        sp.tint = RIDGE_C;
        return sp;
      });
      group.addChild(paint, shade, glint, ...ridges);
      this.shellRoot.addChild(group);
      this.faceArt.push({ group, patch: p, paint, shade, glint, ridges });
    }
    for (let i = 0; i < SHARDS; i++) {
      const p = patch(3);
      const mesh = new Mesh({ geometry: p.geometry, texture: a.shell });
      const glint = new Sprite(a.star);
      glint.anchor.set(0.5);
      this.breakLayer.addChild(mesh, glint);
      this.shardArt.push({ patch: p, mesh, glint });
    }
    for (let i = 0; i < STARS; i++) {
      const sp = new Sprite(a.star);
      sp.anchor.set(0.5);
      this.breakLayer.addChild(sp);
      this.starArt.push(sp);
    }
  }

  /** The shell `h` tall above its base (parent units). */
  size(h: number): void {
    this.k = (h * HEIGHT) / SHELL_RECT.h;
    this.sprite.y = h * DROP;
  }

  /**
   * Draw one moment: `state` and `t` (ms into it, `dur` its length for form and break), `side` (+1: hit from the right), `alpha`
   * (the shell's opacity), `now` (ms: the turn and the sky).
   */
  render(state: DiamondState, t: number, dur: number, side: number, alpha: number, grow: number, now: number): void {
    const stage = this.renderer ?? starRenderer();
    const a = shieldArt();
    this.visible = state !== 'off' && alpha > 0.01 && !!stage && !!a;
    if (!this.visible || !stage || !a) return;
    if (!this.built) this.build(a);
    const spin = (now / SPIN_MS) * Math.PI * 2;
    const u = state === 'break' ? Math.min(1, t / dur) : 0;
    const cracking = state === 'break' && u < CRACK;
    const whole = state !== 'break' || cracking;
    // the shell (whole until a break has cracked it), its sky while it holds or forms
    this.shellPic.visible = whole;
    this.fadePic.visible = whole;
    this.skyPic.visible = state !== 'break';
    if (state === 'break' && !this.shards.length) {
      this.shards = this.makeShards(spin, side);
      this.stars = this.makeStars(side);
      this.breakSpin = spin;
      this.shards.forEach((sh, i) => setPatch(this.shardArt[i]!.patch, sh.pts, sh.src));
    }
    if (whole) {
      this.drawShell(state === 'break' ? this.breakSpin : spin, state === 'form' ? t / dur : 1);
      stage.render({ container: this.shellRoot, target: this.rtShell, clear: true, clearColor: [0, 0, 0, 0] });
    }
    if (this.skyPic.visible) {
      stage.render({ container: this.outsideRoot, target: this.rtOutside, clear: true, clearColor: [1, 1, 1, 1] });
      placeSky(this.skyTiles, now, SKY);
      stage.render({ container: this.skyRoot, target: this.rtSky, clear: true, clearColor: [0, 0, 0, 0] });
    }
    // a crack: the whole shell flaring white (what is painted only)
    const flare = cracking ? 0.55 * Math.sin((Math.PI * u) / CRACK) : 0;
    if (flare > 0.001) {
      const m = 1 - flare;
      this.flare.matrix = [m, 0, 0, 0, flare * FLARE[0], 0, m, 0, 0, flare * FLARE[1], 0, 0, m, 0, flare * FLARE[2], 0, 0, 0, 1, 0] as ColorMatrix;
      this.shellPic.filters = [this.flare];
    } else this.shellPic.filters = null;
    this.breakLayer.visible = state === 'break';
    this.flashPic.visible = false;
    if (state === 'break') this.drawBreak(a, u, side, now);
    stage.render({ container: this.outRoot, target: this.rtOut, clear: true, clearColor: [0, 0, 0, 0] });
    this.sprite.alpha = Math.min(1, alpha);
    this.sprite.scale.set(this.k * SQUEEZE * grow, this.k * grow);
  }

  /** The gem's faces turned `spin`, each with its share of the painting (screen order: left, right). */
  private faces(spin: number): Face[] {
    const m = SHELL_MARKS;
    const cx = W / 2;
    const top = PAD_TOP + m.apex[1];
    const gy = PAD_TOP + m.girdleY;
    const by = PAD_TOP + m.bottomY;
    // an octagon seen face on is cos(22.5°) of its corners' radius wide
    const rg = m.girdleHalf / Math.cos(Math.PI / SIDES);
    const rb = m.bottomHalf / Math.cos(Math.PI / SIDES);
    const ring = (r: number, y: number): P3[] =>
      Array.from({ length: SIDES }, (_, k) => {
        const a = spin + ((k - 0.5) / SIDES) * Math.PI * 2;
        return [cx + r * Math.sin(a), y, r * Math.cos(a)] as P3;
      });
    const G = ring(rg, gy);
    const B = ring(rb, by);
    const apex: P3 = [cx, top, 0];
    const out: Face[] = [];
    const normal = (p0: P3, p1: P3, p2: P3): P3 => {
      const u = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
      const v = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
      // screen y is down: flip it for a right-handed normal pointing out of the gem
      return norm([-(u[1]! * v[2]! - u[2]! * v[1]!), -(u[2]! * v[0]! - u[0]! * v[2]!), -(u[0]! * v[1]! - u[1]! * v[0]!)]);
    };
    for (let k = 0; k < SIDES; k++) {
      const l = G[k]!;
      const r = G[(k + 1) % SIDES]!;
      const bl = B[k]!;
      const br = B[(k + 1) % SIDES]!;
      let nc = normal(apex, l, r);
      if (nc[2] * (l[2] + r[2]) < 0) nc = [-nc[0], -nc[1], -nc[2]];
      out.push({ pts: [apex[0], apex[1], l[0], l[1], r[0], r[1]], src: [...m.crown], n: nc, z: (l[2] + r[2]) / 2, low: false });
      let np = normal(l, r, br);
      if (np[2] * (l[2] + r[2]) < 0) np = [-np[0], -np[1], -np[2]];
      out.push({ pts: [l[0], l[1], r[0], r[1], br[0], br[1], bl[0], bl[1]], src: [...m.pavilion], n: np, z: (l[2] + r[2]) / 2, low: true });
    }
    return out;
  }

  /** The shell: the faces behind faintly, then the front ones back to front, shaded, with ridges. `u`: how far it has formed. */
  private drawShell(spin: number, u: number): void {
    // the ridges flash as it finishes forming
    const flash = u < 1 ? Math.sin(Math.PI * clamp01((u - 0.6) / 0.4)) : 0;
    this.faces(spin).forEach((f, i) => {
      const fa = this.faceArt[i]!;
      const front = f.z > 0;
      // form: the lower faces first, then the crown (each fading in)
      const appear = clamp01((u - (f.low ? 0 : 0.4)) / 0.45);
      fa.group.visible = appear > 0;
      if (!fa.group.visible) return;
      fa.group.zIndex = f.z;
      setPatch(fa.patch, f.pts, f.src);
      fa.paint.alpha = appear * (front ? FRONT_A : BACK_A);
      const ndl = front ? Math.max(0, f.n[0] * LIGHT[0] + f.n[1] * LIGHT[1] + f.n[2] * LIGHT[2]) : 0;
      const light = AMBIENT + DIFFUSE * ndl;
      fa.shade.visible = front && light < 1;
      fa.shade.alpha = 0.7 * (1 - light) * appear;
      const spec = front ? GLINT * Math.max(0, 2 * ndl * f.n[2] - LIGHT[2]) ** GLINT_POW : 0;
      fa.glint.visible = spec > 0.01;
      fa.glint.alpha = Math.min(1, spec * appear);
      const ridgeA = Math.min(1, appear * RIDGE_A * (0.45 + 0.55 * f.n[2]) + 0.6 * flash);
      const n = f.pts.length / 2;
      fa.ridges.forEach((sp, e) => {
        sp.visible = front;
        if (!front) return;
        const x0 = f.pts[2 * e]!;
        const y0 = f.pts[2 * e + 1]!;
        const dx = f.pts[2 * ((e + 1) % n)]! - x0;
        const dy = f.pts[2 * ((e + 1) % n) + 1]! - y0;
        const len = Math.hypot(dx, dy) || 1;
        // half the width longer at each end: the corners close (the canvas's round joins)
        sp.position.set(x0 - (dx / len) * (RIDGE_W / 2), y0 - (dy / len) * (RIDGE_W / 2));
        sp.rotation = Math.atan2(dy, dx);
        sp.width = len + RIDGE_W;
        sp.height = RIDGE_W * 2;
        sp.alpha = ridgeA;
      });
    });
    this.shellRoot.sortChildren();
  }

  /**
   * The break at `u` (0–1): the shell flashes and cracks; then the front faces drift off as triangle shards (away from the hit),
   * slowing and hanging, each with a twinkling glint; stars burst from the hit and drift up; the crescent flash on the side hit.
   */
  private drawBreak(a: Art, u: number, side: number, now: number): void {
    const flying = u >= CRACK;
    const v = (u - CRACK) / (1 - CRACK);
    const e = 1 - (1 - v) ** 3;
    const fade = 1 - smooth(clamp01((u - SHARD_FADE) / (1 - SHARD_FADE)));
    this.shardArt.forEach((sa, i) => {
      const s = this.shards[i];
      sa.mesh.visible = flying && !!s;
      if (!sa.mesh.visible || !s) {
        sa.glint.visible = false;
        return;
      }
      const ang = s.turn * e;
      const ca = Math.cos(ang);
      const sn = Math.sin(ang);
      const dx = s.vx * e;
      const dy = s.vy * e + SHARD_FALL * v * v;
      const d: number[] = [];
      for (let k = 0; k < 6; k += 2) {
        const x = s.pts[k]! - s.cx;
        const y = s.pts[k + 1]! - s.cy;
        d.push(s.cx + dx + x * ca - y * sn, s.cy + dy + x * sn + y * ca);
      }
      setPatch(sa.patch, d);
      sa.mesh.alpha = fade;
      // its glint, twinkling
      const tw = 0.5 + 0.5 * Math.sin(now / 90 + s.tw);
      placeStar(sa.glint, s.cx + dx, s.cy + dy, 8 + 6 * tw, fade * (0.5 + 0.5 * tw));
    });
    // the stars bursting from the hit, drifting up
    const sv = clamp01(u / 0.85);
    const se = 1 - (1 - sv) ** 3;
    const sf = 1 - smooth(clamp01((u - STAR_FADE) / (1 - STAR_FADE)));
    const born = clamp01(u / 0.1);
    this.starArt.forEach((sp, i) => {
      const st = this.stars[i];
      if (!st) return void (sp.visible = false);
      const tw = 0.6 + 0.4 * Math.sin(now / 70 + st.tw);
      placeStar(sp, st.x + st.vx * se, st.y + st.vy * se - 30 * u, st.r * tw * born, sf * born);
    });
    // the crescent flash (painted on the right; mirrored for a hit from the left)
    const fu = u / FLASH_SPAN;
    if (fu < 1) {
      const fi = Math.min(3, Math.floor(fu * 4));
      const r = FLASH_RECTS[fi]!;
      const w = SHELL_RECT.w * FLASH_W;
      this.flashPic.visible = true;
      this.flashPic.texture = a.flash[fi]!;
      this.flashPic.position.set(W / 2 + side * SHELL_RECT.w * FLASH_AT[0], PAD_TOP + SHELL_RECT.h * (1 - FLASH_AT[1]));
      this.flashPic.scale.set((side * w) / r.w, w / r.w);
      this.flashPic.alpha = fi < 3 ? 1 : Math.max(0, 1 - (fu - 0.75) / 0.25);
    }
  }

  /** The front faces cut into triangles (a quad into two; the largest split again on their longest side), each with its flight. */
  private makeShards(spin: number, side: number): Shard[] {
    const cx = W / 2;
    const cy = PAD_TOP + SHELL_RECT.h * 0.55;
    let tris: { src: number[]; pts: number[] }[] = [];
    for (const f of this.faces(spin)) {
      if (f.z <= 0) continue;
      const s = f.src;
      const d = f.pts;
      if (d.length === 6) tris.push({ src: s, pts: d });
      else {
        tris.push({ src: [s[0]!, s[1]!, s[2]!, s[3]!, s[4]!, s[5]!], pts: [d[0]!, d[1]!, d[2]!, d[3]!, d[4]!, d[5]!] });
        tris.push({ src: [s[0]!, s[1]!, s[4]!, s[5]!, s[6]!, s[7]!], pts: [d[0]!, d[1]!, d[4]!, d[5]!, d[6]!, d[7]!] });
      }
    }
    const area = (t: { pts: number[] }) => Math.abs((t.pts[2]! - t.pts[0]!) * (t.pts[5]! - t.pts[1]!) - (t.pts[4]! - t.pts[0]!) * (t.pts[3]! - t.pts[1]!));
    while (tris.length < SHARDS && tris.length) {
      tris.sort((x, y) => area(y) - area(x));
      const t = tris.shift()!;
      const P = [0, 1, 2].map((i) => [t.pts[2 * i]!, t.pts[2 * i + 1]!, t.src[2 * i]!, t.src[2 * i + 1]!]);
      const len = (i: number) => Math.hypot(P[(i + 1) % 3]![0]! - P[i]![0]!, P[(i + 1) % 3]![1]! - P[i]![1]!);
      const i = [0, 1, 2].sort((x, y) => len(y) - len(x))[0]!;
      const A = P[i]!;
      const B = P[(i + 1) % 3]!;
      const C = P[(i + 2) % 3]!;
      const M = A.map((v, k) => (v + B[k]!) / 2);
      for (const [p, q, r] of [
        [A, M, C],
        [M, B, C],
      ]) tris.push({ pts: [p![0]!, p![1]!, q![0]!, q![1]!, r![0]!, r![1]!], src: [p![2]!, p![3]!, q![2]!, q![3]!, r![2]!, r![3]!] });
    }
    tris = tris.slice(0, SHARDS);
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    return tris.map((t) => {
      const { pts, src } = grown(t.pts, t.src);
      const sx = (pts[0]! + pts[2]! + pts[4]!) / 3;
      const sy = (pts[1]! + pts[3]! + pts[5]!) / 3;
      const ox = sx - cx;
      const oy = sy - cy;
      const l = Math.hypot(ox, oy) || 1;
      // outwards, and away from the side hit
      const fly = SHARD_FLY * (0.6 + 0.6 * rnd());
      return { src, pts, cx: sx, cy: sy, vx: (ox / l) * fly - side * SHARD_FLY * 0.4, vy: (oy / l) * fly - 15, turn: (rnd() - 0.5) * 2 * SHARD_TURN, tw: rnd() * Math.PI * 2 };
    });
  }

  /** The stars bursting from the hit (the flash's side, upper part of the shell): a fan opening away from the hit, a little upwards. */
  private makeStars(side: number): Star[] {
    const x = W / 2 + side * SHELL_RECT.w * 0.25;
    const y = PAD_TOP + SHELL_RECT.h * 0.38;
    let seed = 11;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    return Array.from({ length: STARS }, (_, i) => {
      // around the direction away from the hit (−side), spread over 270°
      const a = (side > 0 ? Math.PI : 0) + (i / (STARS - 1) - 0.5) * Math.PI * 1.5;
      const d = STAR_FLY * (0.45 + 0.55 * rnd());
      return { x, y, vx: Math.cos(a) * d, vy: Math.sin(a) * d * 0.8 - 10, r: STAR_R[0] + (STAR_R[1] - STAR_R[0]) * rnd(), tw: rnd() * Math.PI * 2 };
    });
  }

  /** Forget the last break's shards (a new shield). */
  reset(): void {
    this.shards = [];
    this.stars = [];
  }

  override destroy(options?: Parameters<Container['destroy']>[0]): void {
    for (const c of [this.shellRoot, this.outsideRoot, this.skyRoot, this.outRoot]) c.destroy({ children: true });
    for (const t of [this.rtShell, this.rtOutside, this.rtSky, this.rtOut]) t.destroy(true);
    super.destroy(options);
  }
}
