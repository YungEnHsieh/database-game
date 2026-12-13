import { cn } from 'cn';
import type { ComponentChildren } from 'preact';
import { useLocation } from 'wouter-preact';
import { NO_ACCOUNT } from '../account/model.js';
import { useT } from '../i18n/index.js';
import { useServices } from '../services.js';
import { useStore } from '../ui/store.js';
import { spriteUrl } from '../assets/load.js';
import { openPage } from '../ui/zoom.js';
import { useMatchLocked } from '../ui/matchLock.js';

export const VERSION = `v${__APP_VERSION__}`;

interface NavItem {
  /** also its entry in lobbyEntries.ts (LOBBY_ENTRIES) */
  id: 'shop' | 'mail' | 'gm' | 'settings';
  label: string;
  icon: ComponentChildren;
  /** null: not clickable (see `note`). */
  to: string | null;
  /** Why it is off (shown only in the tooltip). */
  note?: string | null;
  /** A small count on the icon's corner (mail: unread, else claimable; GM: new tickets). */
  badge?: number | null;
  /** A short word drawn before the icon (GM: tells its inbox from the player's, both drawn as the mail icon). */
  tag?: string;
}

/** the painted nav icons, each in its own gold-rimmed tile (sprites/nav_*.webp, cut from the owner's 功能按鍵 sheet;
 *  the older ui_icon_*.webp of scripts/build-lobby-ui.py are no longer used), filling their box. */
function NavIcon({ name }: { name: 'shop' | 'mail' | 'settings' }) {
  return <img class="size-full object-contain" src={spriteUrl(`nav_${name}.webp`)} alt="" draggable={false} />;
}

/** The lobby's places (spec v2.18.5 §2.1; v2.32.2 without stats and leaderboard). Shop and mail need the account API (and mail a session). */
function useNavItems(): NavItem[] {
  const { account } = useServices();
  const { enabled, me } = useStore(account?.state ?? NO_ACCOUNT);
  const unread = me?.mail?.unread ?? 0;
  const claimable = me?.mail?.claimable ?? 0;
  const t = useT();
  return [
    {
      id: 'shop',
      label: t.nav.shop,
      icon: <NavIcon name="shop" />,
      to: enabled ? '/shop' : null,
      // the coin count is not repeated here: the lobby's top right has the currencies
      note: enabled ? null : t.nav.needAccount,
    },
    {
      id: 'mail',
      label: t.nav.mail,
      icon: <NavIcon name="mail" />,
      to: enabled && me ? '/mail' : null,
      note: enabled && me ? null : enabled ? t.nav.playFirst : t.nav.needAccount,
      badge: enabled && me ? unread || claimable || null : null,
    },
    // v2.30.1: admins get the GM inbox; the badge is the tickets still waiting (status new).
    ...(me?.admin
      ? [{ id: 'gm', label: 'GM', tag: 'GM', icon: <NavIcon name="mail" />, to: '/gm', badge: me.mail?.gmNew || null } satisfies NavItem]
      : []),
    { id: 'settings', label: t.nav.settings, icon: <NavIcon name="settings" />, to: '/settings' },
  ];
}

/** The lobby's places as a row of bare icons at the top right (after the coins): no label, no button frame — the name
 *  and why one is off are only in its tooltip; mail's unread count is a small badge on its corner.
 *  docs/SPEC-no-newcomer-gates.md §1.1: every icon for everyone (GM for admins only). The row is right-aligned. */
export function LobbyNav({ class: extra }: { class?: string }) {
  const [, navigate] = useLocation();
  const t = useT();
  // docs/SPEC-match-lock-panels.md §1.2: once a match is found, no panel opens
  const locked = useMatchLocked();
  return (
    <nav class={cn('flex items-center gap-1.5', extra)} aria-label={t.nav.lobbyMenu}>
      {useNavItems().map((it) => (
        <button
          key={it.id}
          id={`nav-${it.id}`}
          type="button"
          class={cn('group focus-ring relative flex h-[74px] cursor-pointer items-center justify-center gap-0.5 rounded-lg border-0 bg-transparent p-0 enabled:hover:brightness-[1.08] disabled:cursor-default', it.tag ? 'pl-1' : 'w-[74px]')}
          title={it.note ? `${it.label} · ${it.note}` : it.label}
          aria-label={it.label}
          disabled={it.to === null || locked}
          onClick={(e) => it.to && !locked && openPage(e.currentTarget, () => navigate(it.to!))}
        >
          {it.tag ? <b class="font-game text-xl leading-none font-bold text-[#ffe9b0] text-shadow-[0_2px_0_rgb(20_8_40/0.7),0_0_6px_rgb(20_8_40/0.6)] group-disabled:opacity-50">{it.tag}</b> : null}
          <span class="flex size-[68px] items-center justify-center drop-shadow-[0_2px_0_rgb(2_7_15/0.45)] group-disabled:opacity-50 group-disabled:grayscale">{it.icon}</span>
          {it.badge ? <b class="absolute -top-0.5 -right-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-amber px-1 font-game text-[11px] leading-none font-bold text-[#1b1300]">{it.badge}</b> : null}
        </button>
      ))}
    </nav>
  );
}
