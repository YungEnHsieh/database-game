/**
 * v2.33.3 the currency in one place (spec v2.33.3 §1.3): its icon here, its name in the dictionary (`t.currency`).
 *  - soft: 魔力碎片, earned in play (the server's `coins`).
 * docs/SPEC-shop-wizard-redo.md §3: the gems (魔力晶石) are off the interface; their icon is gone.
 * The icon is drawn here (no asset) until the art arrives.
 */

/** 魔力碎片: a broken violet shard */
export function SoftCurrencyIcon({ size = 24 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <path d="M9 2 L17 7 L15 21 L6 16 Z" fill="#8b5cf6" stroke="#3b1f78" stroke-width="1.5" stroke-linejoin="round" />
      <path d="M9 2 L12 10 L6 16 Z" fill="#c4b5fd" />
      <path d="M12 10 L17 7 L15 21 Z" fill="#6d28d9" />
      <path d="M18 3 L21 5 L19 9 Z" fill="#a78bfa" stroke="#3b1f78" stroke-width="1" stroke-linejoin="round" />
    </svg>
  );
}
