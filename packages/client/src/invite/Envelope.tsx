/**
 * docs/SPEC-invite-page.md §1.3, §1.9: the envelope — five layers (back, letter, front, flap, wax seal), each its own
 * element so position, rotation, opacity and animation are set per layer in invite.css. A layer with art in config.ts
 * shows the picture instead of its grey placeholder; nothing here changes.
 */
import type { ComponentChildren } from 'preact';
import { INVITE_ART } from './config.js';
import type { InviteDict } from '../i18n/invite.zh-TW.js';

/** One art slot: a box whose picture is `art`, or the CSS placeholder of `className` when there is none. */
export function ArtLayer({ className, art, children }: { className: string; art: string | null; children?: ComponentChildren }) {
  return (
    <div class={className} data-art={art ? '' : undefined} style={art ? { backgroundImage: `url("${art}")` } : undefined} aria-hidden="true">
      {children}
    </div>
  );
}

export const EnvelopeBack = () => <ArtLayer className="inv-layer inv-env-back" art={INVITE_ART.envelopeBack} />;
export const EnvelopeFront = () => <ArtLayer className="inv-layer inv-env-front" art={INVITE_ART.envelopeFront} />;
export const EnvelopeFlap = () => <ArtLayer className="inv-layer inv-env-flap" art={INVITE_ART.envelopeFlap} />;
export const WaxSeal = () => <ArtLayer className="inv-layer inv-seal" art={INVITE_ART.waxSeal} />;
/** The halo behind the seal that says "press here" (CSS only; it breathes while sealed). */
const SealGlow = () => <div class="inv-layer inv-seal-glow" aria-hidden="true" />;

/** The letter as it sits in the envelope (its paper and a title line); the readable letter is Letter.tsx. */
function EnvelopeLetter({ t }: { t: InviteDict }) {
  return (
    <ArtLayer className="inv-layer inv-env-letter" art={INVITE_ART.envelopeLetter}>
      <span class="inv-env-letter-title">{t.header.title}</span>
    </ArtLayer>
  );
}

/**
 * The whole envelope is one button (pressing the envelope or its seal opens it). `busy` while Opening: presses do nothing.
 */
export function Envelope({ t, onOpen, busy, buttonRef }: { t: InviteDict; onOpen: () => void; busy: boolean; buttonRef?: { current: HTMLButtonElement | null } }) {
  return (
    <button type="button" class="inv-envelope" ref={buttonRef} onClick={onOpen} aria-label={t.sealed.envelopeLabel} aria-disabled={busy || undefined}>
      <EnvelopeBack />
      <EnvelopeLetter t={t} />
      <EnvelopeFront />
      <EnvelopeFlap />
      <SealGlow />
      <WaxSeal />
    </button>
  );
}
