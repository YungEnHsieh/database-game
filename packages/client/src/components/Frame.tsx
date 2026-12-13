import { cn } from 'cn';
import type { ComponentChildren } from 'preact';
import { useLocation } from 'wouter-preact';
import { usePanelSfx } from '../audio/uiSfx.js';
import { useT } from '../i18n/index.js';
import { usePhone } from '../phone/mode.js';

/**
 * The box every non-game page sits in: same pixel frame, a header row (title + tool buttons), a scrolling body and an
 * optional footer. Two sizes (SPEC-guest-name-and-pages §1.4): `wide` content pages, fixed size so content arriving or
 * changing never moves the frame; and the dialog box (settings).
 *
 * docs/SPEC-mobile-playable.md §1.7, phone mode (`phone:` classes only — the desktop's are untouched): a `wide` page is one
 * sheet of paper filling the page column (app.tsx PageColumn), its header fixed at the top (the page's BackToLobby moves to
 * its left end as a ←), the body scrolling up and down, the footer (if any) fixed at the bottom, clear of the screen's
 * rounded corners and home bar (safe areas). The dialog box stays a card, as wide as the screen allows.
 */
export function Frame({
  id,
  head,
  foot,
  onBackdrop,
  wide = false,
  paper = false,
  pageClass = '',
  panelClass = '',
  bodyClass = '',
  footClass = '',
  children,
}: {
  id: string;
  head?: ComponentChildren;
  foot?: ComponentChildren;
  /** A click on the empty area around the panel. */
  onBackdrop?: () => void;
  /** SPEC-guest-name-and-pages §1.4: the content box (1120 × 720); without it the dialog box (560 wide, height auto). */
  wide?: boolean;
  /** v2.23.13: the warm off-white theme (styles.css `.theme-paper`): shop, stats, settings, room. */
  paper?: boolean;
  /** Extra classes for the page overlay, the panel, the scrolling body and the footer. */
  pageClass?: string;
  panelClass?: string;
  bodyClass?: string;
  footClass?: string;
  children: ComponentChildren;
}) {
  usePanelSfx();
  return (
    <div
      id={id}
      class={cn('absolute inset-0 z-10 flex items-center justify-center p-4', wide && 'phone:items-stretch phone:p-0', paper && 'theme-paper', pageClass)}
      onClick={onBackdrop ? (e) => e.target === e.currentTarget && onBackdrop() : undefined}
    >
      <div
        class={cn(
          'panel frame relative flex flex-col [view-transition-name:page] overflow-hidden px-[18px] pt-3.5 pb-3 text-left',
          wide
            ? 'max-h-none h-[min(720px,100%)] w-[min(1120px,100%)] phone:h-full phone:w-full phone:px-4 phone:pt-[max(10px,env(safe-area-inset-top))] phone:pb-[max(10px,env(safe-area-inset-bottom))] phone:[border-image-width:34px_40px_38px_45px]'
            : 'h-auto max-h-[min(660px,100%)] w-[min(560px,100%)] phone:px-3.5 phone:[border-image-width:46px_53px_52px_60px]',
          panelClass,
        )}
      >
        {head ? <header class="mb-3 flex min-h-[52px] flex-none items-center gap-3 border-b-2 border-rule pb-2.5 phone:mb-2 phone:min-h-11 phone:gap-2 phone:pb-1.5">{head}</header> : null}
        <div class={cn('min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-0.5 [scrollbar-gutter:stable] phone:overscroll-contain phone:[scrollbar-gutter:auto]', bodyClass)}>{children}</div>
        {foot ? <footer class={cn('mt-2 flex-none border-t-2 border-rule pt-3 phone:pt-2', footClass)}>{foot}</footer> : null}
      </div>
    </div>
  );
}

/** v2.18.5: every page's way home, in its header (Esc does the same): at the left, except 戰績 / 商店 / 信件 / 設定,
 *  where it is a ✕, the header's last item — the panel's top-right corner. docs/SPEC-room-spectate.md §1.9: `to` a room — back to the room. */
export function BackToLobby({ id, to = '/', close = false }: { id?: string; to?: string; /** a ✕ (the top-right corner) instead of ← */ close?: boolean }) {
  const [, navigate] = useLocation();
  const t = useT();
  // docs/SPEC-mobile-playable.md §1.7: on a phone every page's way back is a ← at the header's left end (`order-first`),
  // a full thumb's size
  const phone = usePhone();
  // only the arrow / cross (no box, no word): the word stays as its tooltip and accessible name
  const label = to.startsWith('/room') ? t.room.title : t.common.backToLobby;
  return (
    <button
      id={id}
      type="button"
      title={label}
      aria-label={label}
      class="tap-bare flex-none rounded-xs border-0 bg-transparent px-1.5 py-0.5 text-[26px] leading-none font-bold text-fg phone:order-first phone:-ml-1.5 phone:flex phone:min-h-11 phone:min-w-11 phone:items-center phone:justify-center"
      onClick={() => navigate(to, { replace: true })}
    >
      {close && !phone ? '✕' : '←'}
    </button>
  );
}
