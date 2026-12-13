/**
 * docs/SPEC-starry-staff.md §9: the starry staff's core as a solid, faceted gem turning about its long axis — drawn here every frame on
 * a small canvas from the painted gem (upright). The gem is a bipyramid: an apex up, an apex down, and SIDES corners round its waist
 * (seen face-on, the outline is the painted rhombus). Orthographic: each face turned towards the viewer is drawn as two-dimensional
 * triangle pieces of the painting (its upper half on the upper faces, its lower half on the lower ones, so the starry inside turns
 * with the facets), shaded by how it faces the light, with a glint as it faces the light square on, and its edges drawn as thin light
 * ridges. The canvas is RES × the gem's size (texture px) and the gem's middle is the canvas's middle.
 */

const SIDES = 4;
/** The light (towards the viewer, from the upper left) and the shading: ambient + diffuse, a specular glint — gentle (§9: the owner
 *  found the first, strong shading out of keeping with the soft painted art). */
const LIGHT = norm([-0.45, -0.55, 0.7]);
const AMBIENT = 0.68;
const DIFFUSE = 0.38;
const GLINT = 0.28;
const GLINT_POW = 10;
/** The ridges along the edges: colour and opacity; the waist sits WAIST of the way down. */
const RIDGE = 'rgba(235,220,255,';
const RIDGE_A = 0.4;
const WAIST = 0.5;
export const CORE_RES = 2;
/** docs/SPEC-star-flow-gpu.md: the match's stage shows the turning gem as this many kept pictures a quarter turn (wizardRig gemTexture). */
export const CORE_FRAMES = 60;

function norm(v: number[]): [number, number, number] {
  const l = Math.hypot(v[0]!, v[1]!, v[2]!);
  return [v[0]! / l, v[1]! / l, v[2]! / l];
}

/** Draw source triangle (s0, s1, s2) of `img` onto destination triangle (d0, d1, d2) (an affine map, clipped, grown a hair).
 *  docs/SPEC-shield-starweaver.md: shared with the diamond shield. */
export function tri(g: CanvasRenderingContext2D, img: CanvasImageSource, s: number[], d: number[]): void {
  const [x0, y0, x1, y1, x2, y2] = s as [number, number, number, number, number, number];
  const [X0, Y0, X1, Y1, X2, Y2] = d as [number, number, number, number, number, number];
  const det = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
  if (Math.abs(det) < 1e-6) return;
  const a = ((X1 - X0) * (y2 - y0) - (X2 - X0) * (y1 - y0)) / det;
  const c = ((X2 - X0) * (x1 - x0) - (X1 - X0) * (x2 - x0)) / det;
  const b = ((Y1 - Y0) * (y2 - y0) - (Y2 - Y0) * (y1 - y0)) / det;
  const dd = ((Y2 - Y0) * (x1 - x0) - (Y1 - Y0) * (x2 - x0)) / det;
  const e = X0 - a * x0 - c * y0;
  const f = Y0 - b * x0 - dd * y0;
  const mx = (X0 + X1 + X2) / 3;
  const my = (Y0 + Y1 + Y2) / 3;
  const grow = (X: number, Y: number): [number, number] => {
    const l = Math.hypot(X - mx, Y - my) || 1;
    return [X + ((X - mx) / l) * 0.6, Y + ((Y - my) / l) * 0.6];
  };
  g.save();
  g.beginPath();
  g.moveTo(...grow(X0, Y0));
  g.lineTo(...grow(X1, Y1));
  g.lineTo(...grow(X2, Y2));
  g.closePath();
  g.clip();
  g.transform(a, b, c, dd, e, f);
  g.drawImage(img, 0, 0);
  g.restore();
}

/** The gem turned `spin` radians about its long axis, drawn on `out` (resized to RES × the gem). */
export function paintCore(gem: HTMLCanvasElement | HTMLImageElement, spin: number, out: HTMLCanvasElement): void {
  const gw = gem.width;
  const gh = gem.height;
  const W = gw * CORE_RES;
  const H = gh * CORE_RES;
  if (out.width !== W || out.height !== H) {
    out.width = W;
    out.height = H;
  }
  const g = out.getContext('2d')!;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, W, H);
  const cx = W / 2;
  const rx = W / 2;
  const top = [cx, 0, 0];
  const waistY = H * WAIST;
  const bottom = [cx, H, 0];
  // the waist's corners (x, y, z: z towards the viewer), as far out as the painting's half-width: at spin 0 a corner faces the viewer
  // and the outline is the painted rhombus; turned 45° the gem is a face on (√½ as wide) — its width changes as a solid's does
  const ring: number[][] = [];
  for (let k = 0; k < SIDES; k++) {
    const a = spin + (k / SIDES) * Math.PI * 2 + Math.PI / 2;
    ring.push([cx + Math.cos(a) * rx, waistY, Math.sin(a) * rx]);
  }
  // the painting's halves (source px): its upper triangle top–left–right, its lower one left–right–bottom
  const S = { top: [gw / 2, 0], left: [0, gh * WAIST], right: [gw, gh * WAIST], bottom: [gw / 2, gh] };
  const faces: { pts: number[][]; src: number[]; n: [number, number, number]; z: number }[] = [];
  for (let k = 0; k < SIDES; k++) {
    const a = ring[k]!;
    const b = ring[(k + 1) % SIDES]!;
    for (const [apex, up] of [[top, true], [bottom, false]] as const) {
      const p0 = apex;
      const p1 = up ? a : b;
      const p2 = up ? b : a;
      // normal (screen y down, z towards the viewer)
      const ux = p1[0]! - p0[0]!, uy = p1[1]! - p0[1]!, uz = p1[2]! - p0[2]!;
      const vx = p2[0]! - p0[0]!, vy = p2[1]! - p0[1]!, vz = p2[2]! - p0[2]!;
      const n = norm([uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]);
      if (n[2] <= 0.02) continue;
      const src = up ? [...S.top, ...S.left, ...S.right] : [...S.left, ...S.right, ...S.bottom];
      faces.push({ pts: [p0, p1, p2], src, n, z: (p0[2]! + p1[2]! + p2[2]!) / 3 });
    }
  }
  faces.sort((p, q) => p.z - q.z);
  for (const f of faces) {
    const d = f.pts.flatMap((p) => [p[0]!, p[1]!]);
    // the painting stretched onto the face, in the face's own left-to-right order
    const src = f.src;
    tri(g, gem, src, d);
    const ndl = Math.max(0, f.n[0] * LIGHT[0] + f.n[1] * LIGHT[1] + f.n[2] * LIGHT[2]);
    const light = AMBIENT + DIFFUSE * ndl;
    const path = () => {
      g.beginPath();
      g.moveTo(d[0]!, d[1]!);
      g.lineTo(d[2]!, d[3]!);
      g.lineTo(d[4]!, d[5]!);
      g.closePath();
    };
    if (light < 1) {
      path();
      // a soft violet shade, not black (docs/SPEC-starry-staff.md §9: the light kept gentle, in the painting's own colours)
      g.fillStyle = `rgba(60,30,110,${(0.85 * (1 - light)).toFixed(3)})`;
      g.fill();
    }
    // the glint: reflection of the light towards the viewer
    const r = 2 * ndl * f.n[2] - LIGHT[2];
    const spec = GLINT * Math.max(0, r) ** GLINT_POW + (light > 1 ? (light - 1) * 0.5 : 0);
    if (spec > 0.01) {
      g.save();
      g.globalCompositeOperation = 'lighter';
      path();
      g.fillStyle = `rgba(255,245,255,${Math.min(1, spec).toFixed(3)})`;
      g.fill();
      g.restore();
    }
    // ridges
    g.strokeStyle = `${RIDGE}${(RIDGE_A * (0.5 + 0.5 * f.n[2])).toFixed(3)})`;
    g.lineWidth = CORE_RES * 0.9;
    g.lineJoin = 'round';
    path();
    g.stroke();
  }
}
