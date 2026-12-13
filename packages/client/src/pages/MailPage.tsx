import { cn } from 'cn';
import { useEffect, useState } from 'preact/hooks';
import { Redirect, useLocation } from 'wouter-preact';
import { MAIL_CATEGORY_IDS, MAIL_TITLE_MAX, type MailList, type MailThreadSummary, type PlayerMailCategory } from '@typewizard/shared';
import { NO_ACCOUNT } from '../account/model.js';
import { api } from '../auth.js';
import { BackToLobby, Frame } from '../components/Frame.js';
import { TapWhy } from '../components/TapWhy.js';
import { CARD, RADIO, RIN } from '../components/Room.js';
import { SoftCurrencyIcon } from '../currency.js';
import { fmtDay, fmtTime } from '../format.js';
import { i18n, useT } from '../i18n/index.js';
import { cached, remember } from '../pageCache.js';
import { useServices } from '../services.js';
import { platform } from '../platform.js';
import { useStore } from '../ui/store.js';
import { GuestSignIn, MailTag, ReplyBox, claimText, mailError, threadTitle, useEscape } from './MailThreadPage.js';

/** A text field on the paper pages (the GM forms share it). */
export const INPUT = 'w-full rounded-xs border-2 border-edge bg-field px-2 py-1 text-sm text-fg outline-none focus:border-gold disabled:opacity-60';
/**
 * docs/SPEC-mobile-playable.md §1.7: a text field on a phone — a thumb's height, and 16 px text (a smaller one makes iOS
 * zoom the page in when it gets focus).
 */
export const PHONE_FIELD = 'phone:min-h-11 phone:text-base';

/**
 * docs/SPEC-gm-report-entry.md §1: `/mail?compose` opens 寫信 at once (設定頁「回報問題」); `&match=<id>` (結算頁「回報這場
 * 對局」) also names that match. Read once as the page opens.
 */
function composeQuery(): { open: boolean; matchId: string | null } {
  const q = new URLSearchParams(location.search);
  const m = q.get('match');
  return { open: q.has('compose'), matchId: m && m.length <= 64 ? m : null };
}

/** Writing to the GM: a category, the optional title (docs/SPEC-mail-ops.md §1.6), the text, send (spec v2.30 §5). */
export function Compose({ onSent, matchId = null }: { onSent: (id: number) => void; matchId?: string | null }) {
  const [category, setCategory] = useState<PlayerMailCategory>('bug');
  const [title, setTitle] = useState('');
  const t = useT();
  return (
    <div class={cn(CARD, 'mb-3 flex flex-col gap-2.5')}>
      <div class="flex flex-wrap gap-x-4 gap-y-1.5" role="radiogroup" aria-label={t.mail.categoryLabel}>
        {MAIL_CATEGORY_IDS.map((c) => (
          <label key={c} class={cn(RADIO, category === c ? 'text-fg' : 'text-muted', 'phone:min-h-11')}>
            <input class={RIN} type="radio" name="mailCategory" checked={category === c} onChange={() => setCategory(c)} />
            {t.mail.category[c]}
          </label>
        ))}
      </div>
      {/* docs/SPEC-gm-report-entry.md §2: the match and version go with the mail (the version goes with every mail) */}
      {matchId ? (
        <p id="mailMatch" class="m-0 text-xs text-muted">
          {t.mail.matchAttached(matchId, __APP_VERSION__)}
        </p>
      ) : null}
      <input id="mailTitle" class={cn(INPUT, PHONE_FIELD)} maxLength={MAIL_TITLE_MAX} placeholder={t.mail.titleLabel} aria-label={t.mail.titleLabel} value={title} onInput={(e) => setTitle(e.currentTarget.value)} />
      <ReplyBox
        label={t.mail.send}
        send={async (text) => {
          const r = await api.sendMail(category, text, title.trim() || undefined, matchId ?? undefined);
          if (!r.ok) return mailError(t, r.error);
          onSent(r.data.id);
          return null;
        }}
      />
    </div>
  );
}

/**
 * A row of a mail list (the player's and the GM's): the unread dot; the tag, who (GM), the status, when, a system mail's end; the title
 * (docs/SPEC-mail-ops.md §1.6: else the preview as before) and under it the preview (a report: its reason first); on the right what is
 * still to claim, or 已領.
 */
export function ThreadRow({ t: th, who, onOpen, active = false }: { t: MailThreadSummary; who?: string; onOpen: () => void; active?: boolean }) {
  const t = useT();
  const title = threadTitle(t, th);
  const sub = th.reason ? [t.mail.reason[th.reason], th.preview].filter(Boolean).join(' · ') : title ? th.preview : '';
  const g = th.gift;
  return (
    <button
      type="button"
      data-thread={th.id}
      class={cn('flex w-full cursor-pointer items-center gap-2.5 border-0 border-t border-rule bg-transparent px-1.5 py-2 text-left font-game text-fg phone:min-h-14', active && 'bg-sunk')}
      onClick={onOpen}
    >
      <span class={cn('size-2 flex-none rounded-full', th.unread > 0 ? 'bg-enemy' : 'bg-transparent')} aria-label={th.unread > 0 ? t.mail.unread : undefined} />
      <span class="flex min-w-0 flex-1 flex-col">
        <span class="flex flex-wrap items-baseline gap-x-2 text-xs text-muted">
          <MailTag th={th} />
          {who ? <b class="text-fg">{who}</b> : null}
          {/* the GM list has its status filter: no status per row (the approved mock-up) */}
          {th.kind === 'broadcast' || who ? null : <span>{t.mail.status[th.status]}</span>}
          <span>{fmtTime(th.updatedAt)}</span>
          {th.kind === 'broadcast' && th.expiresAt ? <span>{t.mail.expires(fmtDay(th.expiresAt))}</span> : null}
        </span>
        <span class={cn('truncate text-[15px]', th.unread > 0 && 'font-bold')}>{title ?? th.preview}</span>
        {sub ? <span class="truncate text-[13px] text-muted">{sub}</span> : null}
      </span>
      {/* §1.12: the attachments still to claim (coins + item count), or 已領 */}
      {g ? (
        (th.claimable ?? 0) > 0 ? (
          <span class="inline-flex flex-none items-center gap-1 text-[13px] font-bold whitespace-nowrap text-gold">
            {g.coins > 0 ? (
              <>
                <SoftCurrencyIcon size={14} />
                {g.coins}
              </>
            ) : null}
            {g.coins > 0 && g.items > 0 ? ' ＋ ' : null}
            {g.items > 0 ? t.mail.itemsN(g.items) : null}
          </span>
        ) : (
          <span class="flex-none text-[13px] whitespace-nowrap text-muted">{t.mail.giftDone}</span>
        )
      ) : null}
    </button>
  );
}

/** `/mail` (spec v2.30 §5): write to the GM; the player's own threads. */
export function MailPage() {
  const { account } = useServices();
  const [, navigate] = useLocation();
  const uid = account?.me?.user.id;
  const [list, setList] = useState<MailList | 'error' | null>(cached<MailList>(uid, 'list'));
  // Rows that arrive from the network fade in; rows painted from the cache do not.
  const [fresh] = useState(list === null);
  const [noAccount, setNoAccount] = useState(!account);
  const [query] = useState(composeQuery);
  const [compose, setCompose] = useState(query.open);
  const t = useT();
  // SPEC-launch-fixes §1.5: a guest only receives (no 寫信, a sign-in line instead).
  const { me, mailRev } = useStore(account?.state ?? NO_ACCOUNT);
  const guest = me?.user.kind === 'guest';
  useEscape(() => navigate('/', { replace: true }));
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const r = await api.mail(i18n.locale);
    if (r.ok) remember(account?.me?.user.id, 'list', r.data);
    setList(r.ok ? r.data : 'error');
  };
  const threads = list && list !== 'error' ? list.threads : [];
  // §1.7: 全部領取 counts the attachments (the nav's ◆ number); 刪除已讀 takes what is read, has nothing to claim and is not an open ticket
  const claimable = threads.reduce((n, th) => n + (th.claimable ?? 0), 0);
  const readIds = threads.filter((th) => th.unread === 0 && !th.claimable && (th.kind === 'broadcast' || th.status === 'closed')).map((th) => th.id);
  const act = async (f: () => Promise<void>) => {
    setBusy(true);
    await f();
    void account?.refresh();
    await load();
    setBusy(false);
  };
  const claimAll = () =>
    act(async () => {
      const r = await api.claimAllMail();
      if (!r.ok) return account?.flash(mailError(t, r.error), true);
      account?.applyInventory(r.data.inventory);
      account?.flash(claimText(t, r.data), false);
    });
  const deleteRead = () =>
    act(async () => {
      const r = await api.deleteMail(readIds);
      account?.flash(r.ok ? t.mail.deleted(r.data.deleted) : mailError(t, r.error), !r.ok);
    });

  useEffect(() => {
    if (!account) return;
    let live = true;
    void account.ready.then(async () => {
      if (!live) return;
      if (!account.me) return setNoAccount(true);
      const r = await api.mail(i18n.locale);
      if (r.ok) remember(account.me.user.id, 'list', r.data);
      if (live) setList(r.ok ? r.data : 'error');
    });
    return () => {
      live = false;
    };
    // docs/SPEC-mail-ops.md §1.8: a `mail` push re-reads the list.
  }, [mailRev]);

  if (noAccount) return <Redirect to="/" replace />;
  return (
    <Frame
      id="mail"
      paper
      wide
      // docs/SPEC-mobile-playable.md §1.7: on a phone the header wraps — ← and the title, then the buttons on a row of their own
      panelClass="phone:[&>header]:flex-wrap"
      onBackdrop={() => navigate('/', { replace: true })}
      head={
        <>
          <h2 class="frame-title en:font-heading en:font-medium">{t.mail.title}</h2>
          <div class="contents phone:flex phone:w-full phone:flex-wrap phone:justify-end phone:gap-2">
            {claimable > 0 ? (
              <button id="mailClaimAll" type="button" class="btn-plain flex-none" disabled={busy} onClick={() => void claimAll()}>
                {t.mail.claimAll(claimable)}
              </button>
            ) : null}
            <TapWhy why={busy || readIds.length ? '' : t.mail.deleteReadNone}>
              <button
                id="mailDeleteRead"
                type="button"
                class="btn-plain flex-none phone:min-h-11"
                disabled={busy || !readIds.length}
                title={readIds.length ? undefined : t.mail.deleteReadNone}
                onClick={() => void deleteRead()}
              >
                {t.mail.deleteRead}
              </button>
            </TapWhy>
            {/* docs/SPEC-embed-crazygames.md §1.4: no 寫信 without external login (reading, system mail and claiming stay) */}
            {guest || !platform.externalLogin ? null : (
              <button type="button" class="btn-plain flex-none phone:min-h-11" aria-expanded={compose} onClick={() => setCompose(!compose)}>
                {compose ? t.common.cancel : t.mail.compose}
              </button>
            )}
          </div>
          <BackToLobby close />
        </>
      }
    >
      {guest || !platform.externalLogin ? (
        // empty:hidden — GuestSignIn draws nothing where the platform has no external login
        <div class="mb-3 empty:hidden">
          <GuestSignIn />
        </div>
      ) : compose ? (
        <Compose
          matchId={query.matchId}
          onSent={(id) => {
            void account?.refresh();
            navigate(`/mail/${id}`);
          }}
        />
      ) : null}
      {list === null ? (
        <div class="min-h-[120px]" aria-busy="true" />
      ) : list === 'error' ? (
        <p class="text-center text-muted">{t.common.loadFailed}</p>
      ) : list.threads.length ? (
        <div class={cn('border-b border-rule', fresh && 'animate-[fontsIn_180ms_ease-out]')}>
          {list.threads.map((th) => (
            <ThreadRow key={th.id} t={th} onOpen={() => navigate(`/mail/${th.id}`)} />
          ))}
        </div>
      ) : (
        <p class={cn('text-center text-muted', fresh && 'animate-[fontsIn_180ms_ease-out]')}>{guest ? t.mail.emptyGuest : t.mail.empty}</p>
      )}
    </Frame>
  );
}
