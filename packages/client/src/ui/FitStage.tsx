import { cn } from 'cn';
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { type FitSize, fitScale } from './fit.js';

/** the id of the stage every page and overlay is on (app.tsx) */
export const UI_STAGE_ID = 'uiStage';

/**
 * docs/SPEC-small-window-fit.md §1.1: the stage the interface is laid out on. It covers the box an `absolute inset-0`
 * element would (measured by an invisible probe of that box); when that box is smaller than `base`, the stage becomes
 * W/k × H/k and is scaled by k from its top-left corner, so what is on it always sees a box at least as big as `base`.
 * At k = 1 it is a plain `absolute inset-0` box: no transform, no z-index, no stacking context — everything on it stacks
 * with the rest of the page exactly as before. `layer` (a z-index class) is put on only while scaled, when the transform
 * makes the stage a layer of its own. `pass`: the stage lets clicks through (a stage over the main one; what is on it
 * takes them back with `pointer-events-auto`).
 * `data-fit` holds k and `--fit-k` the same for CSS (`calc(100vw / var(--fit-k))` is the window's width in stage px).
 */
export function FitStage({ base, id, layer, pass, children }: { base: FitSize; id?: string; layer?: string; pass?: boolean; children: ComponentChildren }) {
  const probe = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<FitSize | null>(null);
  useLayoutEffect(() => {
    const el = probe.current;
    if (!el) return;
    const read = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      setBox((b) => (b && b.w === w && b.h === h ? b : { w, h }));
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const k = box ? fitScale(box.w, box.h, base) : 1;
  const scaled = k < 1 && box;
  return (
    <>
      <div ref={probe} class="pointer-events-none invisible absolute inset-0" aria-hidden="true" />
      {/* one element either way (switching never remounts what is on it) */}
      <div
        id={id}
        data-fit={k}
        class={cn(scaled ? cn('absolute top-0 left-0 origin-top-left', layer) : 'absolute inset-0', pass && 'pointer-events-none')}
        style={scaled ? { width: `${box.w / k}px`, height: `${box.h / k}px`, transform: `scale(${k})`, '--fit-k': String(k) } : { '--fit-k': '1' }}
      >
        {children}
      </div>
    </>
  );
}

const stageOf = (el?: Element | null): HTMLElement | null => el?.closest<HTMLElement>('[data-fit]') ?? document.getElementById(UI_STAGE_ID);

/** The scale of the stage `el` is on (the interface's stage if none): screen px = stage px × this. */
export function fitScaleOf(el?: Element | null): number {
  const k = Number(stageOf(el)?.dataset.fit);
  return k > 0 ? k : 1;
}

/** A point in screen (viewport) px → the same point in px on the stage `el` is on (the interface's stage if none). */
export function toStage(p: { x: number; y: number }, el?: Element | null): { x: number; y: number } {
  const s = stageOf(el);
  const k = fitScaleOf(s);
  if (!s || k === 1) return p;
  const r = s.getBoundingClientRect();
  return { x: (p.x - r.left) / k, y: (p.y - r.top) / k };
}

/** The window's size in px of the stage `el` is on (the interface's stage if none): innerWidth / innerHeight at k = 1. */
export function stageSize(el?: Element | null): { w: number; h: number } {
  const s = stageOf(el);
  if (!s || fitScaleOf(s) === 1) return { w: innerWidth, h: innerHeight };
  return { w: s.offsetWidth, h: s.offsetHeight };
}
