import { cn } from 'cn';
import type { Ref } from 'preact';
import { memo } from 'preact/compat';
import { useEffect, useRef } from 'preact/hooks';
import { RAGE_MAX } from '@typewizard/shared';
import { useServices } from '../services.js';
import { useT } from '../i18n/index.js';

/**
 * docs/SPEC-mobile-playable.md §1.3: one key's touch area (`grow`: its share of the row, in key widths) and where its cap sits
 * in it (`capL` / `capR`: the share of the area left of / right of the cap). The areas tile each row with no gaps, so the
 * space between two caps and a row's indent belong to the nearest key.
 */
interface Cell {
  k: string;
  grow: number;
  capL?: string;
  capR?: string;
}

const letters = (s: string): Cell[] => [...s].map((k) => ({ k, grow: 1 }));
/** iOS-like: the second row indented half a key, the third a key and a half (its indent is Z's), backspace at its end. */
const ROWS: Cell[][] = [
  letters('qwertyuiop'),
  [{ k: 'a', grow: 1.5, capL: '33.333%' }, ...letters('sdfghjk'), { k: 'l', grow: 1.5, capR: '33.333%' }],
  [{ k: 'z', grow: 2.5, capL: '60%' }, ...letters('xcvbnm'), { k: 'Backspace', grow: 1.5 }],
  [
    { k: 'ult', grow: 2.5 },
    { k: ' ', grow: 7.5 },
  ],
];

/** §1.3: backspace held this long starts repeating, every REPEAT_MS. */
const REPEAT_DELAY_MS = 400;
const REPEAT_MS = 60;

const BACKSPACE_SVG =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M9 5h11v14H9l-6-7z"/><path d="M12 9l5 6M17 9l-5 6"/></svg>';

/**
 * §1.3: the on-screen keyboard (phone mode, in a match): three rows of letters and backspace, then the ultimate key and
 * send (Space). A key acts on `pointerdown` (several fingers at once), through the same TypingInput as the physical keys
 * (`press` / `setUlt`; the key sound comes with the keystroke, audio/wire.ts), with an 8 ms buzz where the phone has one.
 * No key can be focused or selected, a long press opens no menu, backspace held repeats. It never re-renders while
 * typing: the pressed look (`data-down`), the ultimate key's on state (`data-ult` on the keyboard: gold, letters shown in
 * capitals) and its rage-full hint (`data-ready` on the key: a gold rim, a glow and a ring pulsing out of it — a hint only,
 * it never turns itself on) are attributes set straight on the elements.
 */
export const PhoneKeyboard = memo(function PhoneKeyboard({ rootRef }: { rootRef: Ref<HTMLDivElement> }) {
  const { client } = useServices();
  const t = useT();
  const kb = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = kb.current;
    if (!el) return;
    const typing = client.typing;
    const held = new Map<number, { cell: HTMLElement; delay: number; repeat: number }>();
    const release = (id: number) => {
      const h = held.get(id);
      if (!h) return;
      h.cell.removeAttribute('data-down');
      clearTimeout(h.delay);
      clearInterval(h.repeat);
      held.delete(id);
    };
    const down = (e: PointerEvent) => {
      const cell = (e.target as Element | null)?.closest<HTMLElement>('[data-k]');
      if (!cell) return;
      e.preventDefault();
      const k = cell.dataset.k!;
      release(e.pointerId);
      cell.setAttribute('data-down', '');
      navigator.vibrate?.(8);
      const h = { cell, delay: 0, repeat: 0 };
      held.set(e.pointerId, h);
      if (k === 'ult') typing.setUlt(!typing.ult);
      else typing.press(k);
      if (k === 'Backspace') h.delay = window.setTimeout(() => (h.repeat = window.setInterval(() => typing.press('Backspace'), REPEAT_MS)), REPEAT_DELAY_MS);
    };
    const up = (e: PointerEvent) => release(e.pointerId);
    // No click emulation, no text selection, no double-tap zoom, no focus change from a touch on the keyboard.
    const noTouch = (e: TouchEvent) => e.preventDefault();
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('touchstart', noTouch, { passive: false });
    el.addEventListener('contextmenu', noTouch as unknown as EventListener);
    // The ultimate key: on (the input's state) and the rage-full hint (my rage, checked every frame, set only on a change).
    const ultCell = el.querySelector<HTMLElement>('[data-k="ult"]');
    let ready = false;
    // the hint shows while my rage is full and the key is off (on, it is lit gold already)
    const hint = () => ultCell?.toggleAttribute('data-ready', ready && !typing.ult);
    const setUlt = (on: boolean) => {
      el.toggleAttribute('data-ult', on);
      hint();
    };
    setUlt(typing.ult);
    const offUlt = typing.on('ult', setUlt);
    const offFrame = client.onFrame(() => {
      const me = client.state.self;
      const r = !!me && me.alive && me.rage >= RAGE_MAX && client.state.room?.phase === 'playing';
      if (r === ready) return;
      ready = r;
      hint();
      ultCell?.setAttribute('aria-label', r ? t.phone.ultReady : t.phone.ult);
    });
    return () => {
      for (const id of [...held.keys()]) release(id);
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      el.removeEventListener('touchstart', noTouch);
      el.removeEventListener('contextmenu', noTouch as unknown as EventListener);
      offUlt();
      offFrame();
    };
  }, []);

  return (
    <div
      ref={(el) => {
        kb.current = el;
        if (typeof rootRef === 'function') rootRef(el);
        else if (rootRef) rootRef.current = el;
      }}
      id="phoneKeyboard"
      class="group/kb flex-none touch-none border-t-2 border-[#1c2a44] bg-[rgb(6_14_28/0.94)] px-0.5 pt-1 pb-[max(4px,env(safe-area-inset-bottom))] select-none [-webkit-tap-highlight-color:transparent] [-webkit-touch-callout:none]"
    >
      {ROWS.map((row, i) => (
        <div key={i} class="flex h-[clamp(44px,6.2dvh,54px)]">
          {row.map((c) => (
            <div key={c.k} data-k={c.k} class="group/key relative h-full" style={{ flex: `${c.grow} 1 0` }} {...(c.k === 'ult' ? { 'aria-label': t.phone.ult } : {})}>
              {c.k === 'ult' ? (
                // the rage-full hint: a gold ring pulsing out of the key (hidden while the key is on: it is lit then)
                <span
                  class="pointer-events-none absolute inset-y-[4px] right-[3px] left-[3px] hidden animate-ping rounded-md border-2 border-gold [animation-duration:1.4s] group-data-[ready]/key:block"
                  aria-hidden="true"
                />
              ) : null}
              <span
                class={cn(
                  'pointer-events-none absolute inset-y-[4px] flex items-center justify-center rounded-md font-game text-[22px] leading-none font-bold shadow-[0_2px_0_#02070f]',
                  'group-data-[down]/key:translate-y-px group-data-[down]/key:shadow-none',
                  c.k === 'ult'
                    ? cn(
                        'gap-1 bg-[#4a2a6e] text-[15px] tracking-wide text-[#e9d8ff] group-data-[down]/key:bg-[#6a3f9a]',
                        'group-data-[ready]/key:bg-[#5a3a1a] group-data-[ready]/key:text-gold group-data-[ready]/key:shadow-[0_0_14px_rgb(245_206_104/0.85),0_2px_0_#02070f] group-data-[ready]/key:ring-2 group-data-[ready]/key:ring-gold',
                        'group-data-[ult]/kb:bg-gold group-data-[ult]/kb:text-gold-ink group-data-[ult]/kb:ring-2 group-data-[ult]/kb:ring-[#fff6dc]',
                      )
                    : c.k === ' '
                      ? 'bg-[#2f6e52] text-[17px] text-white group-data-[down]/key:bg-[#3f9a72]'
                      : c.k === 'Backspace'
                        ? 'bg-[#26344e] text-[#d7deeb] group-data-[down]/key:bg-[#3d5580]'
                        : 'bg-[#3a4b6c] text-white group-data-[down]/key:bg-[#5d79ad] group-data-[ult]/kb:uppercase',
                )}
                style={{ left: c.capL ? `calc(${c.capL} + 3px)` : '3px', right: c.capR ? `calc(${c.capR} + 3px)` : '3px' }}
                {...(c.k === 'Backspace' ? { 'aria-label': t.phone.backspace, dangerouslySetInnerHTML: { __html: BACKSPACE_SVG } } : {})}
              >
                {c.k === 'Backspace' ? undefined : c.k === 'ult' ? (
                  <>
                    <span aria-hidden="true" class="group-data-[ready]/key:hidden">⇧</span>
                    <span aria-hidden="true" class="hidden group-data-[ready]/key:inline">★</span>
                    {t.phone.ult}
                  </>
                ) : c.k === ' ' ? (
                  t.phone.send
                ) : (
                  c.k
                )}
              </span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
});
