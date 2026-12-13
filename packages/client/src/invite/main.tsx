/**
 * docs/SPEC-invite-page.md §1.1: the entry of /invite/ (packages/client/invite/index.html) — its own small bundle. It does
 * not import the game (no Pixi, no socket, no account, no asset loader, no game dictionaries).
 */
import { render } from 'preact';
import './invite.css';
import { InvitePage } from './InvitePage.js';
import { LANG_KEY, initialLocale } from './locale.js';

function stored(): string | null {
  try {
    return localStorage.getItem(LANG_KEY);
  } catch {
    return null;
  }
}

const locale = initialLocale({ search: location.search, stored: stored(), languages: navigator.languages ?? [navigator.language] });
const root = document.getElementById('invite')!;
root.replaceChildren(); // the no-JavaScript copy in index.html
render(<InvitePage initialLocale={locale} />, root);
