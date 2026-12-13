/**
 * docs/SPEC-invite-page.md §1.7: sharing the invitation — copy the link (share.ts copyToClipboard), the browser's own share
 * sheet where there is one (else the same copy), and a dialog with the QR code of INVITE_URL.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { copyToClipboard } from '../share.js';
import type { InviteDict } from '../i18n/invite.zh-TW.js';
import { INVITE_URL } from './config.js';
import { encodeQr, qrPath } from './qr.js';
import { IconEnvelope, IconLink, IconQr, IconShare } from './icons.js';
import type { JSX } from 'preact';

type Feedback = 'copied' | 'failed' | null;

/** Copy INVITE_URL; the feedback line says how it went (and hides itself after a while). */
function useCopy(): [Feedback, () => Promise<void>] {
  const [fb, setFb] = useState<Feedback>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    const ok = await copyToClipboard(INVITE_URL);
    setFb(ok ? 'copied' : 'failed');
    clearTimeout(timer.current);
    if (ok) timer.current = setTimeout(() => setFb(null), 2500);
  };
  return [fb, copy];
}

const canNativeShare = () => typeof navigator !== 'undefined' && typeof navigator.share === 'function';

/** The browser's share sheet; no sheet (or it fails for another reason than the user closing it) → copy instead. */
async function shareOrCopy(t: InviteDict, copy: () => Promise<void>): Promise<void> {
  if (canNativeShare()) {
    try {
      await navigator.share({ title: t.share.shareTitle, text: t.share.shareText, url: INVITE_URL });
      return;
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
    }
  }
  await copy();
}

function FeedbackLine({ t, fb }: { t: InviteDict; fb: Feedback }) {
  return (
    <p class="inv-feedback" role="status" aria-live="polite">
      {fb === 'copied' ? t.share.copied : fb === 'failed' ? t.share.copyFailed : ''}
    </p>
  );
}

/** The URL as selectable text (the manual fallback when copying is refused). */
function UrlField({ t }: { t: InviteDict }) {
  return <input class="inv-url" type="text" readOnly value={INVITE_URL} onFocus={(e) => e.currentTarget.select()} aria-label={t.share.urlLabel} />;
}

export function QrCode({ t }: { t: InviteDict }) {
  const { d, size } = useMemo(() => {
    const qr = encodeQr(INVITE_URL, 'M');
    return { d: qrPath(qr.modules, 4), size: qr.modules.length + 8 };
  }, []);
  return (
    <svg class="inv-qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={t.share.qrAlt} shape-rendering="crispEdges">
      <rect width={size} height={size} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}

function ShareDialog({ t, open, onClose }: { t: InviteDict; open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [fb, copy] = useCopy();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      class="inv-dialog"
      aria-labelledby="inv-share-title"
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()} // a press on the backdrop
    >
      <h2 id="inv-share-title" class="inv-h2">{t.share.dialogTitle}</h2>
      <QrCode t={t} />
      <UrlField t={t} />
      <div class="inv-row">
        <button type="button" class="inv-btn" onClick={copy}>{t.share.copy}</button>
        {canNativeShare() && <button type="button" class="inv-btn" onClick={() => void shareOrCopy(t, copy)}>{t.share.native}</button>}
      </div>
      <FeedbackLine t={t} fb={fb} />
      <button type="button" class="inv-btn inv-btn-quiet" onClick={onClose}>{t.share.close}</button>
    </dialog>
  );
}

/** One action of the row: an icon over its name. */
function Action({ icon, label, onClick, popup }: { icon: JSX.Element; label: string; onClick: () => void; popup?: boolean }) {
  return (
    <button type="button" class="inv-action" onClick={onClick} aria-haspopup={popup ? 'dialog' : undefined}>
      <span class="inv-action-icon">{icon}</span>
      <span class="inv-action-label">{label}</span>
    </button>
  );
}

/**
 * The row below the letter, on the background (not part of the letter itself): copy the link, share, the QR code, and
 * sealing the letter again — four icons with their names, in one row.
 */
export function ShareSection({ t, onReseal }: { t: InviteDict; onReseal: () => void }) {
  const [fb, copy] = useCopy();
  const [qrOpen, setQrOpen] = useState(false);
  return (
    <section class="inv-share" aria-label={t.share.heading}>
      <div class="inv-actions">
        <Action icon={<IconLink />} label={t.share.copy} onClick={() => void copy()} />
        <Action icon={<IconShare />} label={t.share.native} onClick={() => void shareOrCopy(t, copy)} />
        <Action icon={<IconQr />} label={t.share.qr} onClick={() => setQrOpen(true)} popup />
        <Action icon={<IconEnvelope />} label={t.reseal} onClick={onReseal} />
      </div>
      <FeedbackLine t={t} fb={fb} />
      {fb === 'failed' && <UrlField t={t} />}
      <ShareDialog t={t} open={qrOpen} onClose={() => setQrOpen(false)} />
    </section>
  );
}
