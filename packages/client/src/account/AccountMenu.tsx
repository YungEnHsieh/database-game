import { cn } from 'cn';
import { useEffect, useRef } from 'preact/hooks';
import { loginUrl, PROVIDER_NAME, type ProviderId } from '../auth.js';
import { useT } from '../i18n/index.js';
import { platform } from '../platform.js';
import { useStore } from '../ui/store.js';
import type { Account } from './model.js';

const PROV: Record<string, string> = {
  google: 'border-[#dadce0] bg-white text-[#1f1f1f]',
  discord: 'bg-[#5865f2] text-white',
};

/** Simple monochrome marks (no brand assets downloaded). */
export const PROVIDER_ICON: Record<ProviderId, string> = {
  google: 'G',
  discord:
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M20 5.3A17 17 0 0 0 15.8 4l-.5 1a15.7 15.7 0 0 0-6.6 0l-.5-1A17 17 0 0 0 4 5.3C1.4 9.2.7 13 1 16.8A17 17 0 0 0 6.2 19.4l1.1-1.7a11 11 0 0 1-1.7-.8l.4-.3a12.2 12.2 0 0 0 12 0l.4.3-1.7.8 1.1 1.7a17 17 0 0 0 5.2-2.6c.4-4.4-.7-8.2-3-11.5ZM8.7 14.5c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2Zm6.6 0c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2Z"/></svg>',
};

/** The sign-in buttons, one per provider (the guest popover, the settings page, link another: `label` words it). */
export function ProviderButtons({ list, label }: { list: ProviderId[]; label?: (provider: string) => string }) {
  const t = useT();
  return (
    <>
      {list.map((p) => (
        <a key={p} class={cn('flex items-center gap-2.5 rounded-xs border border-transparent px-3.5 py-[9px] text-sm font-semibold whitespace-nowrap no-underline hover:brightness-[1.08] active:translate-y-0.5', PROV[p])} href={loginUrl(p)}>
          <span class={cn('inline-flex size-5 items-center justify-center rounded-sm font-extrabold', p === 'google' && 'text-[#4285f4]')} dangerouslySetInnerHTML={{ __html: PROVIDER_ICON[p] }} />
          {(label ?? t.account.signInWith)(PROVIDER_NAME[p])}
        </a>
      ))}
    </>
  );
}

/**
 * The guest's sign-in popover (the lobby card's 登入以保留戰績): the provider buttons. Rendered only while open: a
 * click outside or Esc calls `onClose` (Esc is caught before the page's own Esc). `class` places it.
 */
export function AccountMenu({ account, onClose, class: place }: { account: Account; onClose: () => void; class?: string }) {
  const { providers } = useStore(account.state);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // The opening click has finished propagating by the time this runs, so it does not close the menu again.
    const onClick = (e: MouseEvent) => {
      if (root.current && !e.composedPath().includes(root.current)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    };
    document.addEventListener('click', onClick);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('click', onClick);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [onClose]);

  return (
    <div id="accountMenu" class={cn('z-20 mt-2 flex min-w-[260px] flex-col gap-2 rounded-xs border border-edge bg-panel-solid p-3 text-left text-sm font-normal shadow-[0_16px_40px_-12px_#000]', place)} ref={root}>
      {/* docs/SPEC-embed-crazygames.md §1.4 */}
      {platform.externalLogin ? <ProviderButtons list={providers} /> : null}
    </div>
  );
}
