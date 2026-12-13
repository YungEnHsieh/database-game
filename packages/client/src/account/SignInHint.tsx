import type { ComponentChildren, VNode } from 'preact';
import type { ProviderId } from '../auth.js';
import { platform as current, type Platform } from '../platform.js';
import { useServices } from '../services.js';
import { useStore } from '../ui/store.js';
import { ProviderButtons } from './AccountMenu.js';
import { NO_ACCOUNT } from './model.js';

/**
 * docs/SPEC-embed-crazygames.md §1.4: the one "sign in first" hint — a line of text and the sign-in buttons — used by
 * /settings (settings.guestHint), the report dialog (report.guestText), the mailbox (mail.accountRequired) and the room's
 * word lists (wordLists.guestHint). Where the platform has no external login it draws nothing; the platform is checked
 * here only, not at those call sites. The props only keep each spot's existing markup on the official site.
 */
export interface SignInHintProps {
  /** The hint (omit: the buttons alone). */
  text?: string;
  /** The element around the text (default `p`), its class and id. */
  textTag?: 'p' | 'small' | 'span';
  textClass?: string;
  textId?: string;
  /** The provider buttons (default true). */
  buttons?: boolean;
  /** A div around the buttons (only when one of these is given), and what goes before the buttons inside it. */
  buttonsClass?: string;
  buttonsId?: string;
  lead?: ComponentChildren;
  /** A div around everything (only when one of these is given; else a fragment). */
  id?: string;
  class?: string;
}

/** Pure: the hint's tree for `platform` and the enabled `providers`; null where the platform has no external login. */
export function signInHint(platform: Readonly<Platform>, providers: ProviderId[], p: SignInHintProps): VNode | null {
  if (!platform.externalLogin) return null;
  const Text = p.textTag ?? 'p';
  const text = p.text === undefined ? null : (
    <Text id={p.textId} class={p.textClass}>
      {p.text}
    </Text>
  );
  const list = p.buttons === false ? null : <ProviderButtons list={providers} />;
  const buttons =
    list && (p.buttonsClass !== undefined || p.buttonsId !== undefined || p.lead !== undefined) ? (
      <div id={p.buttonsId} class={p.buttonsClass}>
        {p.lead}
        {list}
      </div>
    ) : (
      list
    );
  if (p.id !== undefined || p.class !== undefined) {
    return (
      <div id={p.id} class={p.class}>
        {text}
        {buttons}
      </div>
    );
  }
  return (
    <>
      {text}
      {buttons}
    </>
  );
}

export function SignInHint(props: SignInHintProps) {
  const { account } = useServices();
  const { providers } = useStore(account?.state ?? NO_ACCOUNT);
  return signInHint(current, providers, props);
}
