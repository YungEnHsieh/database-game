import { useEffect, useRef, useState } from 'preact/hooks';
import { cn } from 'cn';
import { figureRenderer, type FxShow } from '../scene/figureRenderer.js';
import { IDLE_FPS, onFrame } from '../ui/frameClock.js';

/**
 * docs/SPEC-shop-fx-preview.md §2: a hovered (or focused) card's effect playing on its own over its still picture, in a `size` css-px
 * square (scene/fxPreview.ts FxPicture: the match's code, the page figures' renderer). Shown once its first moment is drawn (until
 * then the still picture shows; `onShown` tells the card to hide it); every frame while an effect is on screen, IDLE_FPS between
 * rounds, asleep in the background. Unmounting stops it and drops everything it made.
 */
export function FxCanvas({ show, size, onShown }: { show: FxShow; size: number; onShown?: (on: boolean) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    let gone = false;
    let stop = () => {};
    let pic: { destroy(): void } | null = null;
    void Promise.all([import('../scene/fxPreview.js'), figureRenderer()]).then(async ([m, renderer]) => {
      await m.fxArtReady(show);
      if (gone) return;
      const side = Math.round(size * Math.min(window.devicePixelRatio || 1, 2));
      c.width = side;
      c.height = side;
      const p = (pic = new m.FxPicture(renderer, c, show));
      let first = true;
      stop = onFrame(
        (now) => {
          p.draw(now);
          if (first) {
            first = false;
            setDrawn(true);
            onShown?.(true);
          }
        },
        (focused) => (!focused ? 0 : p.fx.busy(performance.now()) ? Infinity : IDLE_FPS),
      );
    }, () => {
      // no WebGL (figureRenderer): the still picture stays
    });
    return () => {
      gone = true;
      stop();
      pic?.destroy();
      onShown?.(false);
    };
  }, [show.kind, show.id, size]);
  return <canvas ref={ref} class={cn('pointer-events-none absolute inset-0', !drawn && 'invisible')} style={{ width: `${size}px`, height: `${size}px` }} aria-hidden="true" />;
}
