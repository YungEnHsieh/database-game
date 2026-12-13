/**
 * docs/SPEC-share-menu.md §1.2: the share picture — a 1200×630 PNG drawn in the player's browser (never sent anywhere): the
 * lobby's art darkened, the logo, the player's wizard in their outfit with their staff (one still frame of the match's rig,
 * scene/figureRenderer.ts), a big line and a small line, and the site and the keyboard line at the bottom. No names.
 * Loaded on demand (the share menu imports it when it opens: its files are fetched then, not before).
 */
import type { WeaponId } from '@typewizard/shared';
import { assetUrl } from './assets/loader.js';
import { BACKGROUND_DIR } from './assets/manifest.js';
import { FigurePicture, figureRenderer } from './scene/figureRenderer.js';
import { ensureWizardArt, loadWizardRig } from './scene/wizardRig.js';
import { RIG_X0, RIG_X1 } from './scene/wizardRigData.js';
import { OUTFIT_TOP, OUTFIT_X0, OUTFIT_X1, outfitKey, type Outfit } from './scene/outfits/index.js';

export const SHARE_W = 1200;
export const SHARE_H = 630;

/** What one picture shows: its two lines (English, from `t.share.image`), the bottom two lines, and the wizard. */
export interface ShareImageSpec {
  big: string;
  small: string;
  site: string;
  tagline: string;
  weapon: WeaponId;
  outfit: Outfit;
}

const FONT = "'Nunito', system-ui, sans-serif";

/** The wizard's box (figure px around its feet): the widest and tallest any outfit draws, with room for the staff. */
const FIG_X0 = Math.min(RIG_X0, OUTFIT_X0) - 12;
const FIG_X1 = Math.max(RIG_X1, OUTFIT_X1) + 12;
const FIG_TOP = OUTFIT_TOP - 12;
/** On the picture: the box's height, and where the feet stand. */
const FIG_H = 500;
const FEET_X = 905;
const FEET_Y = 598;
/** The figure is drawn at this many times its size on the picture, then scaled down (smoother edges). */
const FIG_SS = 2;

function image(path: string, versioned = true): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = versioned ? assetUrl(path) : path;
  return img.decode().then(() => img);
}

/** Draw `img` to cover the whole picture, pinned to its top (as the lobby's backdrop is). */
function cover(ctx: CanvasRenderingContext2D, img: HTMLImageElement): void {
  const k = Math.max(SHARE_W / img.naturalWidth, SHARE_H / img.naturalHeight);
  const w = img.naturalWidth * k;
  ctx.drawImage(img, (SHARE_W - w) / 2, 0, w, img.naturalHeight * k);
}

/** The wizard as one still frame on a canvas of its own (null without WebGL: the picture goes without it). */
async function wizard(weapon: WeaponId, outfit: Outfit): Promise<{ canvas: HTMLCanvasElement; k: number } | null> {
  try {
    await Promise.all([loadWizardRig(), ensureWizardArt(weapon, outfit)]);
    const renderer = await figureRenderer();
    const k = (FIG_H / -FIG_TOP) * FIG_SS; // canvas px per figure px
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil((FIG_X1 - FIG_X0) * k);
    canvas.height = Math.ceil(-FIG_TOP * k);
    const p = new FigurePicture(renderer, canvas, weapon, outfit);
    p.rig.bends = false;
    p.draw({ t: 0, phase: 0, hurt: 0, cast: 0 }, k, -FIG_X0 * k, -FIG_TOP * k);
    p.destroy();
    return { canvas, k };
  } catch {
    return null;
  }
}

/** `text` in the largest size up to `max` px (bold) that fits `width`. */
function fit(ctx: CanvasRenderingContext2D, text: string, max: number, width: number, weight = 900): number {
  let size = max;
  for (;;) {
    ctx.font = `${weight} ${size}px ${FONT}`;
    if (ctx.measureText(text).width <= width || size <= 24) return size;
    size -= 2;
  }
}

/** docs/SPEC-share-menu.md §1.2: draw the picture; resolves to the PNG. */
export async function drawShareImage(spec: ShareImageSpec): Promise<Blob> {
  const [sky, plaza, logo, fig] = await Promise.all([
    image(`${BACKGROUND_DIR}lobby_sky.webp`),
    image(`${BACKGROUND_DIR}lobby_plaza.webp`),
    // the lobby's own URL for it (LobbyPage), so it comes from the cache
    image('/assets/logo.svg', false),
    wizard(spec.weapon, spec.outfit),
    document.fonts?.load(`900 64px Nunito`).catch(() => {}),
  ]);
  const c = document.createElement('canvas');
  c.width = SHARE_W;
  c.height = SHARE_H;
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';

  // the lobby's sky and plaza, darkened: most on the left, where the words are
  cover(ctx, sky);
  cover(ctx, plaza);
  ctx.fillStyle = 'rgb(8 4 22 / 0.55)';
  ctx.fillRect(0, 0, SHARE_W, SHARE_H);
  const shade = ctx.createLinearGradient(0, 0, SHARE_W, 0);
  shade.addColorStop(0, 'rgb(8 4 22 / 0.7)');
  shade.addColorStop(0.55, 'rgb(8 4 22 / 0.35)');
  shade.addColorStop(1, 'rgb(8 4 22 / 0)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, SHARE_W, SHARE_H);

  // the wizard on a soft light
  const glow = ctx.createRadialGradient(FEET_X, FEET_Y - FIG_H * 0.42, 10, FEET_X, FEET_Y - FIG_H * 0.42, 300);
  glow.addColorStop(0, 'rgb(255 214 130 / 0.45)');
  glow.addColorStop(0.5, 'rgb(180 140 255 / 0.18)');
  glow.addColorStop(1, 'rgb(180 140 255 / 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, SHARE_W, SHARE_H);
  if (fig) {
    const s = 1 / FIG_SS;
    ctx.drawImage(fig.canvas, FEET_X + (FIG_X0 * fig.k) * s, FEET_Y + (FIG_TOP * fig.k) * s, fig.canvas.width * s, fig.canvas.height * s);
  }

  // the logo (3:1)
  const logoW = 440;
  ctx.drawImage(logo, 56, 34, logoW, (logoW * logo.naturalHeight) / logo.naturalWidth);

  // the two lines
  const textW = 620;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  const bigSize = fit(ctx, spec.big, 112, textW);
  ctx.shadowColor = 'rgb(0 0 0 / 0.6)';
  ctx.shadowOffsetY = 5;
  ctx.shadowBlur = 0;
  ctx.fillStyle = '#ffd76a';
  ctx.fillText(spec.big, 64, 330);
  fit(ctx, spec.small, 40, textW, 700);
  ctx.shadowOffsetY = 3;
  ctx.fillStyle = '#f3e3b5';
  ctx.fillText(spec.small, 66, 330 + Math.round(bigSize * 0.2) + 46);

  // the bottom two lines
  ctx.font = `900 38px ${FONT}`;
  ctx.fillStyle = '#ffffff';
  ctx.fillText(spec.site, 64, 548);
  ctx.font = `600 26px ${FONT}`;
  ctx.fillStyle = '#d8cff0';
  ctx.fillText(spec.tagline, 64, 590);
  ctx.shadowColor = 'transparent';

  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png'));
}

/** §1.2 "圖一張畫一次": the pictures drawn so far, by what they show. */
const made = new Map<string, Promise<Blob>>();

/** The picture for `spec`, drawn once (a failed one is drawn again next time). */
export function shareImage(spec: ShareImageSpec): Promise<Blob> {
  const key = JSON.stringify([spec.big, spec.small, spec.site, spec.tagline, spec.weapon, outfitKey(spec.outfit)]);
  let p = made.get(key);
  if (!p) {
    p = drawShareImage(spec);
    made.set(key, p);
    p.catch(() => made.delete(key));
  }
  return p;
}
