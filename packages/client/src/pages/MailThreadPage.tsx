import { cn } from 'cn';
import { useEffect, useState } from 'preact/hooks';
import { Redirect, useLocation } from 'wouter-preact';
import { MAIL_TEXT_MAX, SHOP_BY_ID, type GmMailMessage, type MailClaim, type MailMessage, type MailThread, type MailThreadView } from '@typewizard/shared';
import { SignInHint } from '../account/SignInHint.js';
import { NO_ACCOUNT } from '../account/model.js';
import { api } from '../auth.js';
import { Frame } from '../components/Frame.js';
import { Preview } from '../components/ItemCard.js';
import { TapWhy } from '../components/TapWhy.js';
import { SoftCurrencyIcon } from '../currency.js';
import { TEXTAREA } from '../components/Room.js';
import { fmtDay, fmtTime } from '../format.js';
import { i18n, itemText, useT, type Dict } from '../i18n/index.js';
import { cached, remember } from '../pageCache.js';
import { platform } from '../platform.js';
import { useServices } from '../services.js';
import { useStore } from '../ui/store.js';

// v2.33: fmtTime moved to format.ts (current language); thread statuses are `t.mail.status`.

/** Esc runs `fn` (every mail page: back one level). */
export function useEscape(fn: () => void): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      fn();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
}

/** docs/SPEC-mail-ops.md §1.4: an attached item — the shop's picture and name; `owned` (not claimed yet, already had): dimmed and labelled. */
export function ItemChip({ id, owned = false, onRemove }: { id: string; owned?: boolean; onRemove?: () => void }) {
  const t = useT();
  const it = Object.hasOwn(SHOP_BY_ID, id) ? SHOP_BY_ID[id] : undefined;
  const name = itemText(t, id).name;
  return (
    <span data-item={id} class={cn('inline-flex items-center gap-1.5 rounded-xs border-2 border-edge bg-panel-solid py-0.5 pr-2 pl-1 text-[13px] text-fg', owned && 'opacity-55')}>
      <span class="flex size-7 flex-none items-center justify-center overflow-hidden">{it ? <Preview item={it} size={28} staff={28} /> : null}</span>
      {owned ? `${name} · ${t.mail.owned}` : name}
      {onRemove ? (
        <button type="button" class="btn-text px-0.5 py-0 text-[13px]" aria-label={t.gm.remove(name)} onClick={onRemove}>
          ✕
        </button>
      ) : null}
    </span>
  );
}

/** Attached coins, as a chip beside the items. */
export const CoinChip = ({ n }: { n: number }) => {
  const t = useT();
  return (
    <span class="inline-flex items-center gap-1.5 rounded-xs border-2 border-edge bg-panel-solid px-2 py-1 text-[13px] text-fg">
      <SoftCurrencyIcon size={16} />
      {t.mail.coinsN(n)}
    </span>
  );
};

/** What a claim gave, as one line (§1.4: owned items were skipped; nothing at all: 沒有可以領的東西). */
export function claimText(t: Dict, c: MailClaim): string {
  const names = (ids: string[]) => ids.map((id) => itemText(t, id).name).join(t.common.listSep);
  const got = [c.coins > 0 ? t.mail.coinsN(c.coins) : '', names(c.granted)].filter(Boolean).join(t.common.listSep);
  const parts = [got ? t.mail.got(got) : '', c.owned.length ? t.mail.skipped(names(c.owned)) : ''].filter(Boolean);
  return parts.length ? parts.join(' · ') : t.mail.nothing;
}

/** A message carries something to claim (gems: old mail, claimed but not shown). */
const hasAttachments = (m: MailMessage) => m.coins > 0 || m.gems > 0 || !!m.items?.length;

/**
 * The conversation: the player on the right, the GM / system on the left (plain text, never HTML). docs/SPEC-mail-ops.md §1.4: a message's
 * attachments under its text — coins and item chips, then the player's one claim button for the whole message (`onClaim`); `owned`: the
 * player's items (dimmed until claimed). §1.5: `reason` heads a report's first message (its text may be empty).
 */
export function Bubbles({
  messages,
  gmView = false,
  onClaim,
  owned,
  reason,
}: {
  messages: (MailMessage | GmMailMessage)[];
  gmView?: boolean;
  onClaim?: (m: MailMessage) => void;
  owned?: ReadonlySet<string>;
  reason?: string;
}) {
  const t = useT();
  return (
    <div class="flex flex-col gap-2.5 py-1">
      {messages.map((m, i) => {
        const mine = m.sender === 'player';
        const meta = gmView && 'version' in m && (m.version || m.userAgent) ? [m.version && `v${m.version}`, m.userAgent].filter(Boolean).join(' · ') : null;
        const text = reason && i === 0 ? [reason, m.text].filter(Boolean).join('\n') : m.text;
        return (
          <div key={m.id} class={cn('flex max-w-[85%] flex-col', mine ? 'items-end self-end' : 'items-start self-start')}>
            <span class="mb-0.5 text-[11px] text-muted">{`${mine ? (gmView ? t.mail.player : t.mail.me) : m.sender === 'system' ? t.mail.system : 'GM'} · ${fmtTime(m.at)}`}</span>
            <div class={cn('flex flex-col gap-2 rounded-xs border-2 px-3 py-2 text-[15px] leading-[1.45]', mine ? 'border-gold bg-field' : 'border-edge bg-sunk')}>
              <span class="break-words whitespace-pre-wrap">{text}</span>
              {hasAttachments(m) ? (
                <div class="flex flex-wrap items-center gap-2 border-0 border-t border-dashed border-edge pt-2">
                  {m.coins > 0 ? <CoinChip n={m.coins} /> : null}
                  {(m.items ?? []).map((id) => (
                    <ItemChip key={id} id={id} owned={!gmView && !m.claimed && !!owned?.has(id)} />
                  ))}
                  {gmView ? null : onClaim && !m.claimed ? (
                    <button type="button" class="btn-plain ml-auto" onClick={() => onClaim(m)}>
                      {t.mail.claim(0)}
                    </button>
                  ) : (
                    <span class="ml-auto text-xs text-muted">{m.claimed ? t.mail.claimedState : null}</span>
                  )}
                </div>
              ) : null}
            </div>
            {meta ? <span class="mt-0.5 max-w-full truncate text-[10px] text-faint">{meta}</span> : null}
          </div>
        );
      })}
    </div>
  );
}

/** The tag a thread is shown under: 系統 (gold), 檢舉 (red), else its category. */
export function MailTag({ th }: { th: MailThread }) {
  const t = useT();
  const label = th.kind === 'broadcast' ? t.mail.system : Object.hasOwn(t.mail.category, th.category) ? t.mail.category[th.category] : th.category;
  return (
    <span class={cn('rounded-xs border px-1.5 py-px', th.kind === 'broadcast' ? 'border-gold text-gold' : th.category === 'report' ? 'border-enemy text-enemy' : 'border-edge')}>{label}</span>
  );
}

/** A thread's title: its own, a report's 「檢舉：<name>」, else null (the caller falls back). */
export const threadTitle = (t: Dict, th: MailThread): string | null => th.title ?? (th.match ? t.mail.reportTitle(th.match.name) : null);

/** A reply textarea with the characters left; `send` returns an error text or null. */
export function ReplyBox({ send, label }: { send: (text: string) => Promise<string | null>; label?: string }) {
  const t = useT();
  const [text, setText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setErr(null);
    const e = await send(text);
    setBusy(false);
    if (e) setErr(e);
    else setText('');
  };
  // docs/SPEC-mobile-playable.md §1.7: on a phone the send button sits beside the text (bottom-aligned), so whatever of the
  // box the soft keyboard leaves in view, the button is in view too; a refusal goes above the box. The box is 16 px text
  // (iOS zooms the page in on a smaller one) and at most a third of the visible height.
  return (
    <div class="flex flex-col gap-1.5 phone:flex-row phone:flex-wrap phone:items-end phone:gap-2">
      <div class="relative phone:min-w-0 phone:flex-1">
        <textarea class={cn(TEXTAREA, 'phone:block phone:max-h-[33dvh] phone:resize-none phone:text-base')} rows={3} maxLength={MAIL_TEXT_MAX} value={text} onInput={(e) => setText(e.currentTarget.value)} />
        <span class="pointer-events-none absolute right-2.5 bottom-1.5 text-[11px] text-faint">{MAIL_TEXT_MAX - text.length}</span>
      </div>
      <div class="flex items-center gap-2 phone:contents">
        {err ? <span class="text-sm text-enemy phone:order-first phone:basis-full">{err}</span> : null}
        <button type="button" class="btn-plain ml-auto phone:ml-0 phone:min-h-11 phone:flex-none" disabled={busy || !text.trim()} onClick={() => void submit()}>
          {label ?? t.mail.reply}
        </button>
      </div>
    </div>
  );
}

/**
 * SPEC-launch-fixes §1.5: a guest only receives — in place of 寫信 / the reply box, one line and the sign-in buttons.
 * docs/SPEC-embed-crazygames.md §1.4: SignInHint (nothing where the platform has no external login).
 */
export function GuestSignIn() {
  const t = useT();
  // docs/SPEC-mobile-playable.md §1.7: the sign-in buttons a thumb's height on a phone
  return <SignInHint id="mailSignIn" class="flex flex-wrap items-center justify-center gap-2.5 text-sm text-muted phone:[&_a]:min-h-11" text={t.mail.accountRequired} textTag="span" />;
}

/** A refused send as a line of text (429 daily_limit gets its own). */
export const mailError = (t: Dict, error: string): string =>
  Object.hasOwn(t.mail.error, error) ? t.mail.error[error as keyof Dict['mail']['error']] : error;

/** `/mail/:id` (spec v2.30 §5): one thread, read marks set by opening it; reply unless closed. docs/SPEC-mail-ops.md §1.7: delete it. */
export function MailThreadPage({ params }: { params: { id?: string } }) {
  const { account } = useServices();
  const [, navigate] = useLocation();
  const id = Number(params.id);
  const uid = account?.me?.user.id;
  const [view, setView] = useState<MailThreadView | 'error' | null>(cached<MailThreadView>(uid, `thread:${id}`));
  const [noAccount, setNoAccount] = useState(!account || !Number.isInteger(id));
  const back = () => navigate('/mail', { replace: true });
  const t = useT();
  // SPEC-launch-fixes §1.5: a guest reads its old threads (and the GM's answers) but does not reply.
  const { me, mailRev } = useStore(account?.state ?? NO_ACCOUNT);
  const guest = me?.user.kind === 'guest';
  const owned = new Set(me?.inventory?.owned ?? []);
  useEscape(back);

  const load = async () => {
    const r = await api.mailThread(id, i18n.locale);
    if (r.ok) remember(account?.me?.user.id, `thread:${id}`, r.data);
    setView(r.ok ? r.data : 'error');
    // Opening marks the GM replies read: the nav's unread count follows.
    if (r.ok) void account?.refresh();
  };
  useEffect(() => {
    if (!account || !Number.isInteger(id)) return;
    void account.ready.then(() => (account.me ? load() : setNoAccount(true)));
    // docs/SPEC-mail-ops.md §1.8: a `mail` push (a GM reply) re-reads the thread.
  }, [id, mailRev]);

  if (noAccount) return <Redirect to="/" replace />;
  const v = view && view !== 'error' ? view : null;
  const th = v?.thread;
  // §1.7: something unclaimed, or a ticket still open, keeps the letter (the button says why it is off)
  const blocked = !v ? '' : v.messages.some((m) => hasAttachments(m) && !m.claimed) ? t.mail.deleteUnclaimed : th!.kind === 'ticket' && th!.status !== 'closed' ? t.mail.deleteOpen : '';
  const remove = async () => {
    const r = await api.deleteMail([id]);
    if (!r.ok) return account?.flash(mailError(t, r.error), true);
    account?.flash(t.mail.deleted(r.data.deleted), false);
    void account?.refresh();
    back();
  };
  return (
    <Frame
      id="mailThread"
      paper
      wide
      onBackdrop={back}
      // docs/SPEC-embed-crazygames.md §1.4: no empty rule line when GuestSignIn draws nothing
      footClass="empty:hidden"
      head={
        <>
          <button type="button" class="btn-plain flex-none px-3 py-1.5 text-[14px] phone:min-h-11" onClick={back}>
            ← {t.mail.backToMail}
          </button>
          {/* docs/SPEC-mobile-playable.md §1.7: a letter's title is long — smaller on a phone, so more of it shows */}
          <h2 class="frame-title truncate phone:text-2xl">{th ? (threadTitle(t, th) ?? (th.kind === 'broadcast' ? t.mail.systemMail : t.mail.category[th.category])) : t.mail.letter}</h2>
          {v ? (
            <span title={blocked || undefined} class="flex-none">
              {/* docs/SPEC-mobile-playable.md §1.7: why it is off — the hover title — is a tap on a phone */}
              <TapWhy why={blocked}>
                <button id="mailDelete" type="button" class={cn('btn-plain px-3 py-1 text-sm phone:min-h-11', !blocked && 'text-enemy')} disabled={!!blocked} aria-describedby={blocked ? 'mailDeleteWhy' : undefined} onClick={() => void remove()}>
                  {t.mail.delete}
                </button>
              </TapWhy>
              {blocked ? (
                <span id="mailDeleteWhy" class="sr-only">
                  {blocked}
                </span>
              ) : null}
            </span>
          ) : null}
        </>
      }
      foot={
        th && th.kind !== 'broadcast' ? (
          th.status === 'closed' ? (
            <p class="m-0 text-center text-sm text-muted">{t.mail.closedNote}</p>
          ) : guest || !platform.externalLogin ? (
            // docs/SPEC-embed-crazygames.md §1.4: no reply box without external login (reading and claiming stay)
            <GuestSignIn />
          ) : (
            <ReplyBox
              send={async (text) => {
                const r = await api.replyMail(id, text);
                if (!r.ok) return mailError(t, r.error);
                await load();
                return null;
              }}
            />
          )
        ) : null
      }
    >
      {view === null ? (
        <div class="min-h-[120px]" aria-busy="true" />
      ) : view === 'error' ? (
        <p class="text-center text-muted">{t.common.loadFailed}</p>
      ) : (
        <>
          {/* the approved mock-up: the tag, the status, when, a system mail's end */}
          <div class="mb-1 flex flex-wrap items-baseline gap-2 text-xs text-muted">
            <MailTag th={th!} />
            {th!.kind === 'broadcast' ? null : <span>{t.mail.status[th!.status]}</span>}
            <span>{fmtTime(th!.updatedAt)}</span>
            {th!.expiresAt ? <span>{t.mail.expires(fmtDay(th!.expiresAt))}</span> : null}
          </div>
          <Bubbles
            messages={view.messages}
            owned={owned}
            reason={th!.reason ? t.mail.reason[th!.reason] : undefined}
            onClaim={async (m) => {
              const r = await api.claimMail(m.id);
              if (r.ok) {
                account?.applyInventory(r.data.inventory);
                account?.flash(claimText(t, r.data), false);
              } else account?.flash(mailError(t, r.error), true);
              await load();
            }}
          />
        </>
      )}
    </Frame>
  );
}
