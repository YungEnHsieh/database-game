import { cn } from 'cn';
import { Fragment } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Redirect, useLocation } from 'wouter-preact';
import {
  MAIL_ALL_CATEGORIES,
  MAIL_COINS_MAX,
  MAIL_ITEMS_MAX,
  type GmAction,
  type GmReport,
  type GmThreadMatch,
  type GmThreadSummary,
  type GmThreadView,
  type MailCategory,
  type MailStatus,
  type WeaponId,
} from '@typewizard/shared';
import { api } from '../auth.js';
import { NO_ACCOUNT } from '../account/model.js';
import { BackToLobby, Frame } from '../components/Frame.js';
import { fmtDay, fmtTime } from '../format.js';
import { useT, type Dict } from '../i18n/index.js';
import { cached, remember } from '../pageCache.js';
import { useServices } from '../services.js';
import { useStore } from '../ui/store.js';
import { AccountActions, AttachSummary, Broadcasts, Field, ItemPicker, SendForm, TABLE } from './GmSend.js';
import { INPUT, ThreadRow } from './MailPage.js';
import { Bubbles, MailTag, ReplyBox, mailError, useEscape } from './MailThreadPage.js';

const STATUSES: readonly (MailStatus | 'all')[] = ['new', 'answered', 'closed', 'all'];
/** docs/SPEC-mail-ops.md §1.9: the four tabs. */
const TABS = ['mail', 'direct', 'broadcasts', 'log'] as const;
type Tab = (typeof TABS)[number];

const name = (t: Dict, u: { id: number; handle: string | null }) => u.handle ?? t.gm.guestId(u.id);
const who = (t: Dict, u: GmThreadSummary['user']) => `${name(t, u)} · Lv ${u.level}`;
const weaponName = (t: Dict, w: string) => (Object.hasOwn(t.weapon, w) ? t.weapon[w as WeaponId].name : w);

/** §1.5: a report thread's match — when, mode, length; the seats; the reported one (human or bot, its account); its 30-day count. */
/** The match line and its seats (a report's block, and a thread written about a match: docs/SPEC-gm-report-entry.md §2). */
function MatchLines({ r }: { r: GmThreadMatch }) {
  const t = useT();
  const sec = Math.round((r.match?.durationMs ?? 0) / 1000);
  const mode = r.match ? (r.match.mode === 'duel' || r.match.mode === 'ffa' ? t.room[r.match.mode] : r.match.mode) : '';
  return (
    <>
      {r.match ? (
        <span>{[fmtTime(r.match.startedAt), mode, r.match.private ? t.gm.privateRoom : null, t.gm.duration(Math.floor(sec / 60), sec % 60)].filter(Boolean).join(' · ')}</span>
      ) : (
        <span class="text-muted">{t.gm.noMatch}</span>
      )}
      {r.seats.length ? <span>{r.seats.map((s) => t.gm.seat(s.name, weaponName(t, s.weapon))).reduce((a, b) => t.gm.vs(a, b))}</span> : null}
    </>
  );
}
/** docs/SPEC-gm-report-entry.md §2: a thread the player wrote from 「回報這場對局」 — that match, its seats and its id. */
function MatchBlock({ m }: { m: GmThreadMatch }) {
  const t = useT();
  return (
    <>
      <b>{t.gm.aboutMatch}</b>
      <MatchLines r={m} />
      <span class="text-[11px] break-all text-faint select-all">{m.matchId}</span>
    </>
  );
}

function ReportBlock({ r }: { r: GmReport }) {
  const t = useT();
  const target = r.seats.find((s) => s.pid === r.pid);
  return (
    <>
      <b>{t.gm.thisMatch}</b>
      <MatchLines r={r} />
      {target ? (
        <span>
          {t.gm.reportedSeat(
            target.human,
            [
              target.name,
              // the account's name only when it is not the seat's (a renamed account)
              r.account && r.account.handle !== target.name ? (r.account.handle ?? t.gm.guestId(r.account.id)) : null,
              r.account ? `Lv ${r.account.level}` : null,
              r.account ? t.gm.createdOn(fmtDay(r.account.createdAt)) : null,
            ]
              .filter(Boolean)
              .join(' · '),
          )}
        </span>
      ) : null}
      {r.reporters30d !== null ? <span class="font-bold text-enemy">{t.gm.reporters(r.reporters30d)}</span> : null}
      {/* SPEC-name-moderation §1.4: ban / forced rename of the reported account */}
      {r.account ? <AccountActions user={r.account} /> : null}
      <span class="text-[11px] break-all text-faint select-all">{r.matchId}</span>
    </>
  );
}

/** §1.9 tab 1: search, status and category filters, 50 a page with 載入更多; an open thread beside it, and the side panel. */
function MailTab() {
  const { account } = useServices();
  const { me } = useStore(account?.state ?? NO_ACCOUNT);
  const t = useT();
  const [status, setStatus] = useState<MailStatus | 'all'>('new');
  const [category, setCategory] = useState<MailCategory | ''>('');
  const [q, setQ] = useState('');
  const plain = (s = status) => `gm:${s}`;
  const [threads, setThreads] = useState<GmThreadSummary[] | 'error' | null>(cached<GmThreadSummary[]>(me?.user.id, plain()));
  const [next, setNext] = useState<string | null>(null);
  const [open, setOpen] = useState<GmThreadView | null>(null);
  const [replyCoins, setReplyCoins] = useState(0);
  const [replyItems, setReplyItems] = useState<string[]>([]);

  const load = async (before?: string) => {
    const r = await api.gmMail(status, { category: category || undefined, q: q.trim() || undefined, before });
    if (!r.ok) return setThreads('error');
    if (!before && !category && !q.trim()) remember(me?.user.id, plain(), r.data.threads);
    setThreads((cur) => (before && Array.isArray(cur) ? [...cur, ...r.data.threads] : r.data.threads));
    setNext(r.data.next);
  };
  // the filters reload page one (the search box after a short pause)
  useEffect(() => {
    const h = setTimeout(() => void load(), q ? 300 : 0);
    return () => clearTimeout(h);
  }, [status, category, q]);

  const openThread = async (id: number) => {
    const r = await api.gmThread(id);
    if (!r.ok) return;
    setOpen(r.data);
    // opening reads the player's messages; the row and the GM nav count follow (no reload: the loaded pages stay)
    setThreads((cur) => (Array.isArray(cur) ? cur.map((th) => (th.id === id ? { ...th, unread: 0, status: r.data.thread.status } : th)) : cur));
    void account?.refresh();
  };

  const SELECT = cn(INPUT, 'w-auto flex-none');
  const v = open;
  return (
    <div class="flex min-h-0 flex-1 flex-col gap-2">
      <div class="flex items-center gap-2">
        <input id="gmSearch" class={cn(INPUT, 'flex-1')} placeholder={t.gm.search} aria-label={t.gm.search} value={q} onInput={(e) => setQ(e.currentTarget.value)} />
        <select id="gmStatus" class={SELECT} aria-label={t.mail.status.new} value={status} onChange={(e) => setStatus(e.currentTarget.value as MailStatus | 'all')}>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {t.gm.tab[s]}
            </option>
          ))}
        </select>
        <select id="gmCategory" class={SELECT} aria-label={t.mail.categoryLabel} value={category} onChange={(e) => setCategory(e.currentTarget.value as MailCategory | '')}>
          <option value="">{t.gm.allCategories}</option>
          {MAIL_ALL_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {t.mail.category[c]}
            </option>
          ))}
        </select>
      </div>
      <div class={cn('grid min-h-0 flex-1 gap-4', v ? 'grid-cols-[minmax(0,1.5fr)_minmax(0,2.3fr)_minmax(0,1fr)]' : 'grid-cols-[minmax(0,2fr)_minmax(0,3fr)]')}>
        <div class="min-h-0 overflow-y-auto">
          {threads === null ? (
            <div class="min-h-[120px]" aria-busy="true" />
          ) : threads === 'error' ? (
            <p class="text-center text-muted">{t.gm.loadFailed}</p>
          ) : threads.length ? (
            <>
              <div class="border-b border-rule">
                {threads.map((th) => (
                  <ThreadRow key={th.id} t={th} who={who(t, th.user)} active={v?.thread.id === th.id} onOpen={() => void openThread(th.id)} />
                ))}
              </div>
              {next ? (
                <button id="gmMore" type="button" class="btn-plain mt-2 px-3 py-1 text-sm" onClick={() => void load(next)}>
                  {t.gm.loadMore}
                </button>
              ) : null}
            </>
          ) : (
            <p class="text-center text-muted">{t.gm.noMail}</p>
          )}
        </div>
        {v ? (
          <>
            <div class="flex min-h-0 flex-col">
              <div class="mb-1.5 flex flex-wrap items-center gap-2 border-b border-rule pb-1.5 text-sm">
                <b>{who(t, v.user)}</b>
                <span class="text-muted">{t.gm.userLine(v.user.kind === 'guest', fmtTime(v.user.createdAt))}</span>
                <span class="text-xs">
                  <MailTag th={v.thread} />
                </span>
                <span class="text-muted">{t.mail.status[v.thread.status]}</span>
                <button
                  type="button"
                  class="btn-plain ml-auto px-2.5 py-1 text-sm"
                  disabled={v.thread.status === 'closed'}
                  onClick={async () => {
                    const r = await api.gmClose(v.thread.id);
                    if (r.ok) void openThread(v.thread.id);
                  }}
                >
                  {t.gm.close}
                </button>
              </div>
              {v.thread.title ? <b class="mb-1 text-[15px]">{v.thread.title}</b> : null}
              <div class="min-h-0 flex-1 overflow-y-auto">
                <Bubbles messages={v.messages} gmView reason={v.thread.reason ? t.mail.reason[v.thread.reason] : undefined} />
              </div>
              {/* §1.4: a reply carries coins and items too */}
              <div class="mt-2 flex flex-col gap-1.5 border-t border-rule pt-2">
                <div class="grid grid-cols-[120px_minmax(0,1fr)] gap-3">
                  <Field label={t.gm.coinsLabel(MAIL_COINS_MAX)}>
                    <input class={INPUT} type="number" min={0} max={MAIL_COINS_MAX} value={replyCoins} onInput={(e) => setReplyCoins(Math.trunc(Number(e.currentTarget.value) || 0))} />
                  </Field>
                  <Field label={t.gm.itemsLabel(MAIL_ITEMS_MAX)}>
                    <ItemPicker items={replyItems} onChange={setReplyItems} />
                  </Field>
                </div>
                <ReplyBox
                  send={async (text) => {
                    const r = await api.gmReply(v.thread.id, text, replyCoins, replyItems);
                    if (!r.ok) return t.gm.error[r.error] ?? mailError(t, r.error);
                    setReplyCoins(0);
                    setReplyItems([]);
                    await openThread(v.thread.id);
                    return null;
                  }}
                />
              </div>
            </div>
            {/* §1.9: the side panel — a report's match, then the player's other threads */}
            <aside id="gmSide" class="flex min-h-0 flex-col gap-1 overflow-y-auto border-l border-rule pl-3 text-[13px]">
              {v.report ? <ReportBlock r={v.report} /> : null}
              {v.match ? <MatchBlock m={v.match} /> : null}
              {v.others ? (
                <>
                  <b class={cn((v.report || v.match) && 'mt-2')}>{t.gm.others(name(t, v.user), v.others.total)}</b>
                  {v.others.threads.map((o) => (
                    <button key={o.id} type="button" class="cursor-pointer border-0 bg-transparent p-0 text-left font-game text-[13px] text-fg hover:underline" onClick={() => void openThread(o.id)}>
                      {`${fmtDay(o.createdAt)} ${t.mail.category[o.category]} · ${t.mail.status[o.status]}`}
                    </button>
                  ))}
                </>
              ) : null}
            </aside>
          </>
        ) : (
          <p class="self-center text-center text-muted">{t.gm.pick}</p>
        )}
      </div>
    </div>
  );
}

/** §1.9 tab 4: the latest 200 GM actions — when, which GM, what, to whom, the title / attachments / changed fields. */
function Log() {
  const t = useT();
  const [rows, setRows] = useState<GmAction[] | 'error' | null>(null);
  useEffect(() => void api.gmActions().then((r) => setRows(r.ok ? r.data.actions : 'error')), []);
  const target = (a: GmAction) => (a.userId !== null ? (a.handle ?? t.gm.guestId(a.userId)) : a.action === 'broadcast' ? t.gm.everyone : '—');
  return (
    <section class="flex flex-col gap-2">
      <h3 class="m-0 text-[15px] font-bold">{t.gm.logTitle}</h3>
      {rows === null ? (
        <div class="min-h-[60px]" aria-busy="true" />
      ) : rows === 'error' ? (
        <p class="text-center text-muted">{t.gm.loadFailed}</p>
      ) : !rows.length ? (
        <p class="text-center text-muted">{t.gm.noLog}</p>
      ) : (
        <div class="overflow-x-auto">
          <table id="gmLog" class={TABLE}>
            <thead>
              <tr>
                <th>{t.gm.logCol.at}</th>
                <th>{t.gm.logCol.gm}</th>
                <th>{t.gm.logCol.action}</th>
                <th>{t.gm.logCol.target}</th>
                <th>{t.gm.logCol.detail}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id}>
                  <td>{fmtTime(a.at)}</td>
                  <td>{`#${a.gmId}`}</td>
                  <td>{t.gm.action[a.action]}</td>
                  <td>{target(a)}</td>
                  <td class="max-w-[460px] truncate">
                    {[
                      a.title,
                      a.action === 'edit' && a.fields.length ? t.gm.changed(a.fields.map((f) => t.gm.field[f] ?? f).join(t.common.listSep)) : null,
                      // SPEC-name-moderation §1.4: a ban's days, a forced rename's old name
                      a.action === 'ban' && a.fields[0] ? t.gm.days(Number(a.fields[0])) : null,
                      a.action === 'rename' && a.fields[0] ? t.gm.wasNamed(a.fields[0]) : null,
                      a.coins > 0 || a.items.length ? <AttachSummary coins={a.coins} items={a.items} names /> : null,
                    ]
                      .filter(Boolean)
                      .map((p, i) => (
                        <Fragment key={i}>
                          {i ? ' · ' : null}
                          {p}
                        </Fragment>
                      ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** `/gm` (spec v2.30 §5): ADMIN_USER_IDS only. docs/SPEC-mail-ops.md §1.9: four tabs — mail, write to players, system mail, the log. */
export function GmPage() {
  const { account } = useServices();
  const { me } = useStore(account?.state ?? NO_ACCOUNT);
  const [, navigate] = useLocation();
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState<Tab>('mail');
  const [directKey, setDirectKey] = useState(0);
  const t = useT();
  useEscape(() => navigate('/', { replace: true }));
  useEffect(() => void account?.ready.then(() => setReady(true)), []);

  if (!account || (ready && me?.admin !== true)) return <Redirect to="/" replace />;
  if (!ready) return null;
  const fresh = me?.mail?.gmNew ?? 0;
  return (
    <Frame
      id="gm"
      paper
      wide
      head={
        <>
          <BackToLobby />
          <h2 class="frame-title">{t.gm.title}</h2>
          <div class="flex flex-none gap-1.5" role="tablist">
            {TABS.map((k) => (
              <button key={k} id={`gmTab-${k}`} type="button" role="tab" aria-selected={tab === k} class={cn('btn-plain px-3 py-1 text-sm', tab === k && 'font-bold outline-2 outline-gold')} onClick={() => setTab(k)}>
                {t.gm.tabs[k]}
                {k === 'mail' && fresh > 0 ? <b class="ml-1.5 text-gold">{fresh}</b> : null}
              </button>
            ))}
          </div>
        </>
      }
      bodyClass={tab === 'mail' ? 'flex flex-col' : ''}
    >
      {tab === 'mail' ? (
        <MailTab />
      ) : tab === 'direct' ? (
        <SendForm key={directKey} mode="direct" onDone={() => setDirectKey(directKey + 1)} />
      ) : tab === 'broadcasts' ? (
        <Broadcasts />
      ) : (
        <Log />
      )}
    </Frame>
  );
}
