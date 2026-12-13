import { cn } from 'cn';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import type { Tier } from '@typewizard/shared';
import { SoftCurrencyIcon } from '../currency.js';
import { useT } from '../i18n/index.js';
import { TIER_STYLE } from './ItemCard.js';

/** What an item page offers (docs/SPEC-shop-owned-price.md §4.2-2): one of these, by the card's state. */
export type ItemOffer =
  | { kind: 'buy'; coins: number }
  | { kind: 'short'; need: number }
  | { kind: 'locked'; level: number }
  | { kind: 'needWeapon' }
  | { kind: 'owned' };

const coin = (n: number, size = 14) => (
  <>
    {n} <SoftCurrencyIcon size={size} />
  </>
);

/**
 * docs/SPEC-shop-owned-price.md §4: a shop card's item page — the wizard wearing (or holding) it, its name, tier, sub line and own
 * effects, its price and what can be done: buy it with one press, or why not. Closes on ✕, a click outside, Esc; Enter never buys;
 * Tab stays inside; `returnTo` gets the focus back when it closes. Drawn over the whole page `host` (the shop's, so it covers the stage
 * and keeps the paper theme), not inside the shop's panel.
 */
export function ShopItemDialog(o: {
  figure: ComponentChildren;
  name: string;
  tier?: Tier;
  sub?: string;
  fx?: string;
  price: number | null;
  offer: ItemOffer;
  /** buying is possible right now (an account with a shop, nothing in flight) */
  canBuy: boolean;
  returnTo: HTMLElement | null;
  host: HTMLElement;
  onBuy: () => void;
  onClose: () => void;
  onWizard: () => void;
}) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const buyBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const back = o.returnTo;
    closeBtn.current?.focus();
    // capture: before the shop's own Esc (which leaves the shop)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        o.onClose();
      } else if (e.key === 'Enter' && e.target === buyBtn.current) {
        // §4.2-3: Enter does not buy
        e.stopPropagation();
        e.preventDefault();
      } else if (e.key === 'Tab' && root.current) {
        e.preventDefault();
        const items = [...root.current.querySelectorAll<HTMLElement>('button:not([disabled])')];
        if (!items.length) return;
        const i = items.indexOf(document.activeElement as HTMLElement);
        items[(i + (e.shiftKey ? -1 : 1) + items.length) % items.length]!.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      back?.focus();
    };
  }, []);

  const of = o.offer;
  return createPortal(
    <div
      id="itemDialog"
      class="theme-paper absolute inset-0 z-30 flex items-center justify-center bg-[rgb(10_4_20/0.5)] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="itemDialogTitle"
      onClick={(e) => e.target === e.currentTarget && o.onClose()}
    >
      {/* docs/SPEC-mobile-playable.md §1.7: on a phone a card as wide as the screen allows, its frame as thin as Frame's dialog box */}
      <div ref={root} class="panel relative flex w-[min(440px,100%)] flex-col items-center gap-2 font-game text-fg phone:px-5 phone:[border-image-width:46px_53px_52px_60px]">
        <button
          ref={closeBtn}
          id="itemDialogClose"
          type="button"
          title={t.shop.item.close}
          aria-label={t.shop.item.close}
          class="tap-bare absolute top-3 right-4 rounded-xs border-0 bg-transparent px-1.5 py-0.5 text-[24px] leading-none font-bold text-fg phone:top-1.5 phone:right-2 phone:flex phone:min-h-11 phone:min-w-11 phone:items-center phone:justify-center"
          onClick={o.onClose}
        >
          ✕
        </button>
        <div class="relative flex h-[210px] w-full items-center justify-center gap-4" aria-hidden="true">
          <span class="absolute top-1/2 left-1/2 size-[210px] -translate-1/2 rounded-full bg-[radial-gradient(circle_closest-side,rgb(255_236_190/0.9),transparent_100%)]" />
          <span class="relative flex items-center justify-center gap-4">{o.figure}</span>
        </div>
        <div class="flex flex-wrap items-center justify-center gap-2">
          {o.tier ? <span class={cn('rounded-full px-2 py-[3px] text-[12px] leading-none font-bold text-white', TIER_STYLE[o.tier].badge)}>{t.shop.tier[o.tier]}</span> : null}
          <h2 id="itemDialogTitle" class="m-0 text-[24px] leading-tight font-bold">
            {o.name}
          </h2>
        </div>
        {o.sub ? <p class="m-0 text-[14px] text-[#8a6a32]">{o.sub}</p> : null}
        {o.fx ? <p class="m-0 text-[14px] font-bold text-[#5b2f9a]">{o.fx}</p> : null}
        {o.price !== null ? <p class="m-0 inline-flex items-center gap-1 text-[20px] font-bold tabular-nums">{coin(o.price, 18)}</p> : null}
        <div id="itemDialogOffer" data-offer={of.kind} class="mt-1 flex flex-col items-center gap-2 text-[15px]">
          {of.kind === 'buy' || of.kind === 'short' ? (
            <>
              {of.kind === 'buy' && o.price !== null ? (
                <>
                  <p class="m-0 inline-flex items-center gap-1.5 tabular-nums">
                    <span class="text-muted">{t.shop.item.balance}</span>
                    {coin(of.coins)} → {coin(of.coins - o.price)}
                  </p>
                  <p class="m-0 text-muted">{t.shop.item.equipNote}</p>
                </>
              ) : of.kind === 'short' ? (
                <p class="m-0 inline-flex items-center gap-1 font-bold text-enemy">
                  {t.shop.short(of.need)} <SoftCurrencyIcon size={14} />
                </p>
              ) : null}
              <button ref={buyBtn} id="itemDialogBuy" type="button" class="btn-gold2 inline-flex min-w-[180px] items-center justify-center gap-1.5" disabled={of.kind === 'short' || !o.canBuy} onClick={o.onBuy}>
                {t.shop.buy} {o.price !== null ? coin(o.price, 16) : null}
              </button>
            </>
          ) : of.kind === 'locked' ? (
            <p class="m-0 font-bold text-[#7a5a26]">{t.shop.item.unlockAt(of.level)}</p>
          ) : of.kind === 'needWeapon' ? (
            <p class="m-0 font-bold text-[#7a5a26]">{t.shop.needWeapon}</p>
          ) : (
            <>
              <p class="m-0 font-bold text-self">{t.shop.owned}</p>
              <button id="itemDialogWizard" type="button" class="btn-paint btn-paint-room" onClick={o.onWizard}>
                {t.shop.item.toWizard}
              </button>
            </>
          )}
        </div>
      </div>
    </div>,
    o.host,
  );
}
