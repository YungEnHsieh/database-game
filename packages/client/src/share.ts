/**
 * docs/SPEC-newcomer-path.md §1.4: sharing — one English sentence and a link. The link is always the official site (also on
 * dev), its `ref` the share code (docs/SPEC-ref-tracking.md picks it up). No player or account data.
 * docs/SPEC-share-menu.md: the share button opens a menu (copy image, copy link, X, Reddit, Bluesky); the room's invite button
 * opens the same menu with its own items (copy link, copy code, the three sites). This module is the menu's DOM-free part.
 */

/** §1.4: the share codes (the `ref` of the link). */
export type ShareCode = 'share-wand' | 'share-level' | 'share-weapon' | 'share-set' | 'share-wpm';

/** docs/SPEC-share-menu.md §1.1: the sites a menu posts to, in menu order. */
export type ShareSite = 'x' | 'reddit' | 'bluesky';
export const SHARE_SITES: readonly ShareSite[] = ['x', 'reddit', 'bluesky'];

/** docs/SPEC-share-menu.md §1.3: what a site's link adds to the share code, so the channel shows in the `ref` (`share-wpm-x`). */
export const SITE_REF: Readonly<Record<ShareSite, string>> = { x: '-x', reddit: '-rd', bluesky: '-bs' };

/** §1.4: fixed, never `location.origin`. */
export const SHARE_SITE = 'https://typewizard.games/';

/** The link of a share code; with `site`, its `ref` ends in that site's suffix (docs/SPEC-share-menu.md §1.3). */
export const shareLink = (code: ShareCode, site?: ShareSite): string => `${SHARE_SITE}?ref=${code}${site ? SITE_REF[site] : ''}`;

/** The text copied: the sentence (from `t.share`), a space, the link. */
export const shareMessage = (sentence: string, code: ShareCode): string => `${sentence} ${shareLink(code)}`;

/**
 * docs/SPEC-share-menu.md §1.1: a site's post page with the text and link filled in. Reddit's title drops the sentence's
 * closing colon (the link is not after it there); Bluesky has one text field, so the link goes after the sentence.
 */
export function siteUrl(site: ShareSite, sentence: string, link: string): string {
  const q = encodeURIComponent;
  switch (site) {
    case 'x':
      return `https://x.com/intent/post?text=${q(sentence)}&url=${q(link)}`;
    case 'reddit':
      return `https://www.reddit.com/submit?title=${q(sentence.replace(/\s*:\s*$/, ''))}&url=${q(link)}`;
    case 'bluesky':
      return `https://bsky.app/intent/compose?text=${q(`${sentence} ${link}`)}`;
  }
}

/** One item of a share menu (components/ShareMenu.tsx draws them; the labels come from i18n). */
export type ShareItem =
  /** Copy the share picture (shareImage.ts); `file` is the name it downloads as where the clipboard cannot take it. */
  | { kind: 'image'; file: string }
  /** Copy `text` (`what`: which label — the sentence and link, the room's link, the room's code). */
  | { kind: 'copy'; what: 'link' | 'roomLink' | 'roomCode'; text: string }
  /** Open a site's post page in a new tab. */
  | { kind: 'site'; site: ShareSite; href: string };

/** docs/SPEC-share-menu.md §1.1: the share button's menu — the picture, the sentence and link, then the three sites. */
export function shareItems(code: ShareCode, sentence: string): ShareItem[] {
  return [
    { kind: 'image', file: `typewizard-${code}.png` },
    { kind: 'copy', what: 'link', text: shareMessage(sentence, code) },
    ...SHARE_SITES.map((site): ShareItem => ({ kind: 'site', site, href: siteUrl(site, sentence, shareLink(code, site)) })),
  ];
}

/** The playable site's `/room/CODE` (the current origin; no `ref`: docs/SPEC-share-menu.md §1.4). */
export const roomLink = (origin: string, code: string): string => `${origin}/room/${code}`;

/**
 * docs/SPEC-share-menu.md §1.4: the room's invite menu — its link, its code, then the three sites with the English invite
 * `sentence` and the room's link (no picture).
 */
export function roomItems(origin: string, code: string, sentence: string): ShareItem[] {
  const link = roomLink(origin, code);
  return [
    { kind: 'copy', what: 'roomLink', text: link },
    { kind: 'copy', what: 'roomCode', text: code },
    ...SHARE_SITES.map((site): ShareItem => ({ kind: 'site', site, href: siteUrl(site, sentence, link) })),
  ];
}

/** `navigator.clipboard.writeText`; false when it is missing or refused (the caller shows the text to copy by hand). */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** docs/SPEC-share-menu.md §1.2: whether the browser can put a picture on the clipboard (else the item downloads it). */
export function canCopyImage(): boolean {
  return typeof ClipboardItem === 'function' && typeof navigator !== 'undefined' && typeof navigator.clipboard?.write === 'function';
}

/**
 * docs/SPEC-share-menu.md §1.2: put the PNG `png` resolves to on the clipboard. Safari wants `write` called during the click,
 * so the promise goes into the ClipboardItem as is (not awaited first). False when refused.
 */
export async function copyImage(png: Promise<Blob>): Promise<boolean> {
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    return true;
  } catch {
    return false;
  }
}

/** docs/SPEC-share-menu.md §1.2: save `blob` as `file` (a temporary link clicked). */
export function downloadBlob(blob: Blob, file: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = file;
  a.rel = 'noopener';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
