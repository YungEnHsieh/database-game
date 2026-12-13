import { cn } from 'cn';
import { SoftCurrencyIcon } from '../currency.js';
import { useT } from '../i18n/index.js';

/** SPEC-guest-name-and-pages §1.5: the balance pill (the lobby's top right, the shop's header). */
const PILL = 'flex h-9 items-center gap-1.5 rounded-full border-2 border-rim/65 bg-[rgb(6_14_28/0.78)] pl-1.5 font-game text-base font-bold text-white';

/** 魔力碎片 (the coins earned in play). `class`: e.g. the shop's bump animation. */
export function ShardPill({ value, class: extra }: { value: number; class?: string }) {
  const t = useT();
  return (
    <span id="shards" class={cn(PILL, 'pr-3', extra)} title={t.lobby.shardsTip}>
      <SoftCurrencyIcon />
      {value}
    </span>
  );
}
