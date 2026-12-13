import { cn } from 'cn';
import { useStore } from '../ui/store.js';
import type { Account } from './model.js';

/** Short sign-in / account notices (`?auth=…`, unlink, deletion, handle set). docs/SPEC-mobile-playable.md §1.7: on a phone
 *  it is as wide as its text up to the column less 16 px a side (not half the column, as the centring would leave it). */
export function AuthNotice({ account }: { account: Account }) {
  const { notice } = useStore(account.state);
  if (!notice) return null;
  return (
    <div id="authNotice" class={cn('absolute top-4 left-1/2 z-12 -translate-x-1/2 rounded-xs border px-4 py-2 text-sm phone:top-[max(16px,env(safe-area-inset-top))] phone:w-max phone:max-w-[calc(100%-32px)] phone:text-center', notice.error ? 'border-enemy bg-[rgb(60_14_24/0.92)]' : 'border-edge bg-[rgb(8_30_52/0.92)]')}>
      {notice.text}
    </div>
  );
}
