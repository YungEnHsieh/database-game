import { CanvasSource, Texture } from 'pixi.js';
import { weaponSkinOf, type Cosmetics, type WeaponId } from '@typewizard/shared';

/**
 * docs/SPEC-starry-staff.md: the effects a staff skin brings (docs/SPEC-theme-bundles.md §1.4: an epic staff has its own charge,
 * cast, trail and hit ring; the bolt itself stays the staff's). Only the starry wand (`wskin_voidstar`, the starweaver set's) so far.
 * Every effect keeps the staff's own timing and colour family (the wand's violet), so the shot still reads as the wand's.
 */
export type SkinFxStyle = 'stars';

export interface StaffSkinFx {
  /** chargeFx.ts: little four-point stars gather to the tip (no streaks) and a constellation lights up round it. */
  charge?: SkinFxStyle;
  /** castFx.ts: the swing's arc is a crescent moon; the scattering shards are little stars. */
  cast?: SkinFxStyle;
  /** trailFx.ts: a violet nebula ribbon behind the bolt, leaving twinkling stars. */
  trail?: { color: number; style: SkinFxStyle };
  /** PlayerView hit ring: a ring of little stars spreading out on the ground and a crescent flash, over the painted ring. */
  hit?: SkinFxStyle;
}

export const STAFF_SKIN_FX: Readonly<Record<string, StaffSkinFx>> = {
  wskin_voidstar: { charge: 'stars', cast: 'stars', trail: { color: 0xa985f0, style: 'stars' }, hit: 'stars' },
};

/** The effects of the skin worn on weapon `w` (null: the staff's own). */
export function skinFxOf(c: Cosmetics | null | undefined, w: WeaponId): StaffSkinFx | null {
  const id = c ? weaponSkinOf(c, w) : null;
  return id && Object.hasOwn(STAFF_SKIN_FX, id) ? STAFF_SKIN_FX[id]! : null;
}

let starTex: Texture | null = null;
/** A white four-point star with a soft glow (64 px; tinted where used). */
export function starTexture(): Texture {
  if (starTex) return starTex;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const glow = g.createRadialGradient(32, 32, 0, 32, 32, 30);
  glow.addColorStop(0, 'rgba(255,255,255,0.75)');
  glow.addColorStop(0.3, 'rgba(255,255,255,0.22)');
  glow.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = glow;
  g.fillRect(0, 0, 64, 64);
  g.fillStyle = '#fff';
  g.beginPath();
  const R = 28;
  const w = 5;
  g.moveTo(32, 32 - R);
  g.quadraticCurveTo(32 + w * 0.4, 32 - w * 0.4, 32 + R, 32);
  g.quadraticCurveTo(32 + w * 0.4, 32 + w * 0.4, 32, 32 + R);
  g.quadraticCurveTo(32 - w * 0.4, 32 + w * 0.4, 32 - R, 32);
  g.quadraticCurveTo(32 - w * 0.4, 32 - w * 0.4, 32, 32 - R);
  g.fill();
  starTex = new Texture({ source: new CanvasSource({ resource: c, scaleMode: 'linear' }) });
  return starTex;
}

let moonTex: Texture | null = null;
/** A white crescent moon opening to the right, with a soft glow (128 px; tinted where used). */
export function crescentTexture(): Texture {
  if (moonTex) return moonTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const draw = (blur: number, alpha: number) => {
    g.save();
    g.filter = blur ? `blur(${blur}px)` : 'none';
    g.globalAlpha = alpha;
    g.fillStyle = '#fff';
    g.beginPath();
    g.arc(64, 64, 46, 0, Math.PI * 2);
    g.fill();
    g.globalCompositeOperation = 'destination-out';
    g.beginPath();
    g.arc(84, 56, 40, 0, Math.PI * 2);
    g.fill();
    g.restore();
  };
  draw(8, 0.6);
  draw(0, 1);
  moonTex = new Texture({ source: new CanvasSource({ resource: c, scaleMode: 'linear' }) });
  return moonTex;
}
