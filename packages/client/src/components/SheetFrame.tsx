import { spriteUrl } from '../assets/load.js';

/** A frame rect inside a packed sheet (the tables in assets/*Art.ts). */
export interface SheetRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * One frame of a painted, packed sheet (`public/assets/sprites`, rects from assets/*Art.ts), fitted into a `size`
 * CSS px square and drawn smooth. The sheet's own size is not needed: the image is scaled and shifted inside a
 * clipping box. Replaces v2.18.5's SpriteCell, which drew a frame of the old pixel strips.
 */
export function SheetFrame({ file, f, size }: { file: string; f: SheetRect; size: number }) {
  const s = size / Math.max(f.w, f.h);
  return (
    <span class="relative inline-block flex-none overflow-hidden" aria-hidden="true" style={`width:${f.w * s}px;height:${f.h * s}px`}>
      <img
        src={spriteUrl(file)}
        alt=""
        draggable={false}
        class="absolute top-0 left-0 max-w-none origin-top-left"
        style={`transform:scale(${s}) translate(${-f.x}px,${-f.y}px)`}
      />
    </span>
  );
}
