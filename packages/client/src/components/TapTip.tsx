import { cn } from 'cn';
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';

/**
 * docs/SPEC-mobile-playable.md §1.7 (hover → tap): what the desktop shows as a tooltip while hovered, a phone shows as this
 * bubble after a tap, until a tap elsewhere (`useTapAway`). The words are the desktop tooltip's own; nothing phone-only.
 * `class` places it (absolute, inside a `relative` box); if that puts it past the side of the box that clips it (a scrolling
 * panel, or the screen), it slides back in. `reveal`: inside a scrolling panel, scroll it just enough to show the bubble (a
 * cell on the panel's last row puts it past the bottom).
 */
export function TipBubble({ class: place, reveal = false, children }: { class?: string; reveal?: boolean; children: ComponentChildren }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const me = ref.current;
    if (!me) return;
    let box: HTMLElement | null = me.parentElement;
    while (box && !/auto|scroll|hidden|clip/.test(getComputedStyle(box).overflowX)) box = box.parentElement;
    const edge = box ? box.getBoundingClientRect() : { left: 0, right: innerWidth };
    const r = me.getBoundingClientRect();
    const pad = 2;
    const shift = r.left < edge.left + pad ? edge.left + pad - r.left : r.right > edge.right - pad ? edge.right - pad - r.right : 0;
    // in the box's own px (the phone stage may be scaled: --fit-k)
    const k = me.offsetWidth ? r.width / me.offsetWidth : 1;
    if (shift) me.style.marginLeft = `${shift / k}px`;
    if (reveal && box) {
      const b = box.getBoundingClientRect();
      const r2 = me.getBoundingClientRect();
      const down = r2.bottom + pad - b.bottom;
      const up = b.top - r2.top + pad;
      if (down > 0) box.scrollTop += down / k;
      else if (up > 0) box.scrollTop -= up / k;
    }
  }, []);
  return (
    <span
      ref={ref}
      role="tooltip"
      class={cn(
        'pointer-events-none absolute z-30 rounded-md border-2 border-[#d9a441] bg-[#fffcf4] px-2 py-1 text-left font-game text-[12px] leading-[1.3] font-bold whitespace-normal text-[#4a3a22] shadow-[0_4px_12px_rgb(90_60_20/0.22)]',
        place,
      )}
    >
      {children}
    </span>
  );
}

/**
 * While `open`, a pointerdown anywhere outside the elements matching `keep` calls `close` (a tap elsewhere hides what a
 * tap showed). A pointerdown inside `keep` is left to that element's own click.
 */
export function useTapAway(open: boolean, close: () => void, keep: string): void {
  const done = useRef(close);
  done.current = close;
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest(keep)) done.current();
    };
    document.addEventListener('pointerdown', down, true);
    return () => document.removeEventListener('pointerdown', down, true);
  }, [open, keep]);
}
