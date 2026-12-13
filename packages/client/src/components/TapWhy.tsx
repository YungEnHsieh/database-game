import { cn } from 'cn';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { usePhone } from '../phone/mode.js';
import { TipBubble } from './TapTip.js';

/**
 * docs/SPEC-mobile-playable.md §1.7 (hover → tap): a control whose reason is the desktop's hover tooltip (`title`) — a
 * disabled button saying why it is off, a locked frame saying how it is obtained. On a phone a tap on it shows the same
 * text in the shared `TipBubble` under it, and the next tap anywhere else hides it. The desktop is untouched: the wrapper is
 * `display: contents` there and draws nothing. (A tap on a disabled button still reaches the wrapper as a pointerdown.)
 */
export function TapWhy({ why, align = 'right', class: cls, children }: { why: string; align?: 'left' | 'right'; class?: string; children: ComponentChildren }) {
  const phone = usePhone();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: PointerEvent) => {
      // a tap on the control itself toggles it (the wrapper's own handler)
      if (root.current && !e.composedPath().includes(root.current)) setOpen(false);
    };
    document.addEventListener('pointerdown', off, true);
    return () => document.removeEventListener('pointerdown', off, true);
  }, [open]);
  useEffect(() => {
    if (!why) setOpen(false);
  }, [why]);
  return (
    <span ref={root} class={cn('contents phone:relative phone:flex phone:flex-none', cls)} onPointerDown={phone && why ? () => setOpen(!open) : undefined}>
      {children}
      {phone && open && why ? (
        <TipBubble class={cn('top-full mt-1 w-max max-w-[240px] tracking-normal normal-case', align === 'right' ? 'right-0' : 'left-0')}>{why}</TipBubble>
      ) : null}
    </span>
  );
}
