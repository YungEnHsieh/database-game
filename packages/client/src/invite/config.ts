/**
 * docs/SPEC-invite-page.md §1.5–§1.7, §1.9: everything about the invite page that is a setting, not logic — its public URL,
 * where the play button goes, the official contacts, and the art slots. DOM-free (tests import it).
 */
import type { Locale } from '@typewizard/shared';

/** §1.7: the page's public URL (also on dev, like share.ts SHARE_SITE): the copied link, the native share and the QR code. */
export const INVITE_URL = 'https://typewizard.games/invite/';

/** §1.4: the `ref` the play button carries (docs/SPEC-ref-tracking.md picks it up in the visit log). */
export const INVITE_REF = 'invite';

/**
 * §1.4: the game's existing entries — the lobby `/` and its Chinese home page `/zh-tw/` (docs/SPEC-seo-zh.md). Same origin,
 * so the dev server's lobby on dev.
 */
export function playHref(locale: Locale): string {
  return `${locale === 'zh-TW' ? '/zh-tw/' : '/'}?ref=${INVITE_REF}`;
}

/** One contact row; `label` is a key of the dictionary's `contact`. */
export interface ContactLink {
  kind: 'email' | 'website' | 'social';
  /** Shown text. */
  text: string;
  href: string;
}

/**
 * §1.6: only contacts the project already publishes (faq.html, privacy.html: the email; the site itself). No official
 * social account exists yet: add one to SOCIAL when it does — an empty list hides the row.
 */
export const OFFICIAL_EMAIL = 'typewizard26@gmail.com';
export const OFFICIAL_SITE = 'https://typewizard.games/';
export const SOCIAL: readonly { name: string; href: string }[] = [];

export function contactLinks(): ContactLink[] {
  const out: ContactLink[] = [];
  if (OFFICIAL_EMAIL) out.push({ kind: 'email', text: OFFICIAL_EMAIL, href: `mailto:${OFFICIAL_EMAIL}` });
  if (OFFICIAL_SITE) out.push({ kind: 'website', text: OFFICIAL_SITE.replace(/^https?:\/\//, '').replace(/\/$/, ''), href: OFFICIAL_SITE });
  for (const s of SOCIAL) out.push({ kind: 'social', text: s.name, href: s.href });
  return out;
}

/**
 * §1.9: the art slots. `null` = the grey wireframe placeholder drawn in CSS; a URL (PNG / WebP / SVG under
 * public/assets/invite/) = that picture fills the layer's box instead, nothing else changes. Feature media that are null
 * are not drawn at all.
 */
export interface InviteArt {
  /** The page's background: picture layers, front first (CSS multiple backgrounds); empty = the placeholder colour. */
  background: readonly string[];
  logo: string | null;
  envelopeBack: string | null;
  envelopeFront: string | null;
  envelopeFlap: string | null;
  waxSeal: string | null;
  /** The letter as it sits in the envelope (landscape). */
  envelopeLetter: string | null;
  /**
   * The full letter's paper behind its text (the text stays HTML), drawn as a 9-slice: its slice lines are in invite.css
   * (`.inv-letter-paper[data-art]`), so a new paper with other proportions changes those numbers there.
   */
  letterPaper: string | null;
  featureIcons: Readonly<Record<FeatureId, string | null>>;
  featureMedia: Readonly<Record<FeatureId, string | null>>;
  signature: string | null;
  academySeal: string | null;
}

export type FeatureId = 'words' | 'duel' | 'world';
export const FEATURES: readonly FeatureId[] = ['words', 'duel', 'world'];

/** scripts/build-invite-art.py writes these (public/assets/invite/). */
const ART = '/assets/invite/';

/**
 * The lobby's own background (ui/LobbyBackdrop.tsx: the plaza in front of the sky), by the very URL the game asks for
 * (assets/loader.ts assetUrl: `?v=<version>`), so a player who has seen the lobby has it cached and vice versa.
 */
const lobbyBg = (file: string) => `/assets/backgrounds/${file}?v=${typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev'}`;

export const INVITE_ART: InviteArt = {
  background: [lobbyBg('lobby_plaza.webp'), lobbyBg('lobby_sky.webp')],
  logo: `${ART}logo.svg`, // the game's logo without its typing cursor (build-invite-art.py, from public/assets/logo.svg)
  envelopeBack: `${ART}envelope_back.webp`,
  envelopeFront: `${ART}envelope_front.webp`,
  envelopeFlap: `${ART}envelope_flap.webp`,
  waxSeal: `${ART}wax_seal.webp`,
  envelopeLetter: `${ART}envelope_letter.webp`,
  letterPaper: `${ART}letter_paper.webp`,
  featureIcons: { words: `${ART}feature_words.webp`, duel: `${ART}feature_duel.webp`, world: `${ART}feature_world.webp` },
  featureMedia: { words: null, duel: null, world: null },
  signature: null,
  academySeal: `${ART}academy_seal.webp`,
};

/** §1.3: how long Opening lasts before the letter is read (keep in step with the delays in invite.css). */
export const OPEN_MS = 1000;
