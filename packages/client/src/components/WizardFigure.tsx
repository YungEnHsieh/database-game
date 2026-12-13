import { useEffect, useRef, useState } from 'preact/hooks';
import type { Renderer } from 'pixi.js';
import { cn } from 'cn';
import type { WeaponId } from '@typewizard/shared';
import { RIG_K, WIZARD_H, ensureWizardArt, loadWizardRig, onWizardArt, wizardArtReady } from '../scene/wizardRig.js';
import { FigurePicture, figureRenderer, figureResolution, type FigureFx, type FxShow } from '../scene/figureRenderer.js';
import type { FxCue } from '../scene/fxTimeline.js';
import { RIG_X0, RIG_X1 } from '../scene/wizardRigData.js';
import { NO_OUTFIT, OUTFIT_TOP, OUTFIT_X0, OUTFIT_X1, outfitKey, type Outfit } from '../scene/outfits/index.js';
import { IDLE_FPS, onFrame } from '../ui/frameClock.js';

/** Art-pixel box the figure is drawn in: the whole wizard in any outfit (docs/SPEC-outfit-art.md) plus a pixel of room on each side for the idle motion. */
const FIG_X0 = Math.min(RIG_X0, OUTFIT_X0);
const FIG_X1 = Math.max(RIG_X1, OUTFIT_X1);
const ART_W = Math.ceil((FIG_X1 - FIG_X0) * RIG_K) + 2;
const ART_H = Math.max(WIZARD_H, -OUTFIT_TOP * RIG_K) + 2;
/** Where the wizard's feet are inside that box (PlayerView anchors the wizard at its feet). */
const FEET_X = 1 - FIG_X0 * RIG_K;
const FEET_Y = ART_H - 1;
/** Where the feet are, for things laid out around a WizardFigure (art px): `dx` right of the canvas's centre, `up` above
 *  its bottom edge. Multiply by the figure's `scale` for css px. */
export const FIGURE_FEET = { dx: FEET_X - ART_W / 2, up: ART_H - FEET_Y } as const;

/** Where a figure's feet are in its box (the canvas has room under them), as `left`/`bottom` for a mark centred on them by
 *  `-translate-x-1/2 translate-y-1/2`; `mirrored` for a figure flipped with `-scale-x-100`. */
export function feetStyle(scale: number, mirrored: boolean): string {
  return `left:calc(50% + ${((mirrored ? -1 : 1) * FIGURE_FEET.dx * scale).toFixed(1)}px);bottom:${(FIGURE_FEET.up * scale).toFixed(1)}px`;
}
/** docs/SPEC-outfit-art.md: how much the box grew for outfit art beyond the plain wizard's (art px): `top` more room above,
 *  `dx` how far the feet moved from the box's middle. Pictures framed on the plain wizard (the avatar's bust) take it back. */
export const FIGURE_GROW = {
  top: ART_H - (WIZARD_H + 2),
  dx: FEET_X - ART_W / 2 - (1 - RIG_X0 * RIG_K - (Math.ceil((RIG_X1 - RIG_X0) * RIG_K) + 2) / 2),
} as const;

export const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * docs/SPEC-shop-fx-preview.md §4: the room round the wizard (art px) a figure keeps for the effects it may play (`fxRoom`): the
 * teleport's ring and swirls, the wizard rising out of the box as it jumps, the shield's dome and the starweaver's shell. Measured on
 * the largest of them (2026-11-23, every frame of a round: 4.4 to a side (the starweaver's constellation), 9 above (the wizard
 * rising as it fades), 3.2 below (the ring)), with a little to spare.
 */
const FX_ROOM = { x: 5, top: 11, bottom: 4 } as const;
const NO_ROOM = { x: 0, top: 0, bottom: 0 } as const;

/**
 * v2.18.5: the in-game wizard as a DOM picture. `tint` is the rig's Pixi tint, `alpha` the canvas's opacity (the room's empty
 * seat; the tint cosmetics are gone, docs/SPEC-wizard-locker.md). `scale` is screen pixels per art pixel.
 */
/** v2.35.1 a staff swing (`swing`: its start, rAF / performance.now ms) runs this long, as a shot does in the scene */
const SWING_MS = 320;
/** v2.35.1 room (art px, each side) for the staff when the figure can swing: the swing throws the staff tip past the
 *  idle box, which would cut it off at the canvas edge. Symmetric, so the feet stay where FIGURE_FEET says. */
const SWING_PAD = 6;

/**
 * How often an animated figure redraws (ui/frameClock.ts): the idle float at IDLE_FPS, asleep while the window is in the
 * background, every frame during a staff swing. Exported so things that move with the figure (the lobby's floating
 * island) use the same rate and stay on the same frames.
 */
export function figureRate(swing?: { current: number }): (focused: boolean) => number {
  return (focused) => (swing && performance.now() - swing.current < SWING_MS ? Infinity : focused ? IDLE_FPS : 0);
}

/**
 * docs/SPEC-pacing-blend-figures.md §3: drawn by the match's own `WizardRig` (scene/figureRenderer.ts), so the outfit's motion, the
 * starry skies and the staff's core look as in the match. `bend` (docs/SPEC-figure-bends.md): the hat's tip, the cape's tail, a cape's
 * curls and a hat's charm move as in the scene; without it they stay at rest. `alpha` is the canvas's opacity (the whole figure at
 * once, not part by part).
 */
/**
 * docs/SPEC-shop-fx-preview.md: `fx` plays a teleport or shield effect round the wizard, in rounds, with the match's own code (not
 * when still or with reduced motion); `fxFirst` ms before the first round; `onFxCue` hears the first round's sounds. `fxRoom` grows
 * the canvas by FX_ROOM on every side and takes it back with negative margins, so the wizard keeps its place and size in the layout.
 */
export function WizardFigure({ weapon, outfit = NO_OUTFIT, tint = 0xffffff, alpha = 1, scale = 3, animate = true, phase: phaseIn, speed = 1, swing, bend = false, staff = true, fx = null, fxFirst, fxRoom = false, onFxCue }: { weapon: WeaponId; outfit?: Outfit; tint?: number; alpha?: number; scale?: number; animate?: boolean; phase?: number; speed?: number; swing?: { current: number }; bend?: boolean; staff?: boolean; fx?: FxShow | null; fxFirst?: number; fxRoom?: boolean; onFxCue?: (c: FxCue) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const padX = swing ? SWING_PAD : 0;
  const room = fxRoom ? FX_ROOM : NO_ROOM;
  const wear = outfitKey(outfit);
  // the effect to play, made once its code and pictures are in (the draw loop puts it on the picture it draws)
  const fxKey = fx && animate && !reducedMotion() ? `${fx.kind}:${fx.id ?? ''}` : '';
  const fxMake = useRef<{ key: string; make: (r: Renderer) => FigureFx } | null>(null);
  const cue = useRef(onFxCue);
  cue.current = onFxCue;
  const worn = useRef(outfit);
  worn.current = outfit;
  useEffect(() => {
    fxMake.current = null;
    if (!fx || !fxKey) return;
    let live = true;
    const show: FxShow = { kind: fx.kind, id: fx.id };
    void import('../scene/fxPreview.js').then(async (m) => {
      await m.fxArtReady(show);
      if (live) fxMake.current = { key: fxKey, make: (r) => new m.FxPlayer(r, show, { firstMs: fxFirst, cue: (c) => cue.current?.(c), outfit: worn.current }) };
    });
    return () => {
      live = false;
    };
  }, [fxKey]);
  // docs/SPEC-asset-tiers.md §1.6: what this figure wears is loaded when it shows; until then the default look on a faint
  // loading tint, redrawn when it arrives
  const [ready, setReady] = useState(() => wizardArtReady(weapon, outfit));
  useEffect(() => {
    const check = () => setReady(wizardArtReady(weapon, outfit));
    check();
    void ensureWizardArt(weapon, outfit).then(check);
    return onWizardArt(check);
  }, [weapon, wear]);

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    let stop = () => {};
    let pic: FigurePicture | null = null;
    let gone = false;
    // v2.34.6: the lobby renders before the rig's sheets are in (v2.34.4) — wait for them, then draw.
    void Promise.all([loadWizardRig(), figureRenderer()]).then(([, renderer]) => {
      if (gone) return;
      const k = figureResolution(scale);
      c.width = Math.round((ART_W + 2 * padX + 2 * room.x) * k);
      c.height = Math.round((ART_H + room.top + room.bottom) * k);
      const p = (pic = new FigurePicture(renderer, c, weapon, outfit));
      const still = !animate || reducedMotion();
      p.rig.bends = bend && !still;
      // docs/SPEC-room-spectate.md §1.7: another player's outfit is shown in the room before their weapon is (empty hands)
      p.rig.showStaff(staff);
      p.rig.tint = tint;
      // `phase`: the idle beat's offset (random unless given — the lobby fixes it to float its island in step);
      // `speed`: how fast the idle runs (1 = as in the scene)
      const phase = phaseIn ?? Math.random() * Math.PI * 2;
      const draw = (now: number) => {
        // docs/SPEC-shop-fx-preview.md: the effect asked for (none: stop the one playing)
        const want = still ? null : fxMake.current;
        if ((want?.key ?? '') !== (p.fx ? `${p.fx.show.kind}:${p.fx.show.id ?? ''}` : '')) p.setFx(want ? want.make(renderer) : null);
        // v2.35.1 a staff swing in progress (`swing`), as a shot in the scene
        const sw = swing ? (now - swing.current) / SWING_MS : 0;
        const attack = sw > 0 && sw < 1 ? sw : 0;
        p.draw({ t: now * speed, phase, hurt: 0, cast: 0, attack }, k * RIG_K, (FEET_X + padX + room.x) * k, (FEET_Y + room.top) * k, now);
      };
      if (still) {
        // drawn once; the picture stays on the canvas
        draw(0);
        p.destroy();
        pic = null;
        return;
      }
      // an effect on screen is drawn every frame, as a staff swing is
      const rate = figureRate(swing);
      stop = onFrame(draw, (focused) => (focused && p.fx?.busy(performance.now()) ? Infinity : rate(focused)));
    }, () => {
      // no WebGL (figureRenderer): the canvas stays empty
    });
    return () => {
      gone = true;
      stop();
      pic?.destroy();
    };
  }, [weapon, wear, tint, scale, animate, speed, bend, staff, ready, fxRoom]);

  // §4: the room for the effects is taken back by negative margins (the layout box stays the wizard's) and lets clicks through
  const margin = fxRoom ? `;margin:${-room.top * scale}px ${-room.x * scale}px ${-room.bottom * scale}px` : '';
  return (
    <canvas
      ref={ref}
      class={cn('block', !ready && 'rounded-md bg-fg/8', fxRoom && 'pointer-events-none')}
      style={`width:${(ART_W + 2 * padX + 2 * room.x) * scale}px;height:${(ART_H + room.top + room.bottom) * scale}px${margin}${alpha === 1 ? '' : `;opacity:${alpha}`}`}
      aria-hidden="true"
    />
  );
}
