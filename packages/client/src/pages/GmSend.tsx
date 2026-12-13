import { cn } from 'cn';
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import {
  LOCALES,
  MAIL_BROADCAST_DAYS,
  MAIL_BROADCAST_DAYS_MAX,
  MAIL_COINS_MAX,
  MAIL_DIRECT_MAX,
  MAIL_ITEMS_MAX,
  MAIL_TEXT_MAX,
  MAIL_TITLE_MAX,
  SHOP_ITEMS,
  isMailItem,
  type GmBroadcast,
  type GmUserHit,
  type Locale,
  type MailI18n,
} from '@typewizard/shared';
import { api } from '../auth.js';
import { SoftCurrencyIcon } from '../currency.js';
import { TEXTAREA } from '../components/Room.js';
import { fmtDay, fmtTime } from '../format.js';
import { itemText, useT, type Dict } from '../i18n/index.js';
import { useServices } from '../services.js';
import { INPUT } from './MailPage.js';
import { ItemChip } from './MailThreadPage.js';

/** docs/SPEC-mail-ops.md §1.4: what a GM may attach (the catalog's own rule, `isMailItem`). */
const MAIL_ITEMS = SHOP_ITEMS.filter((i) => isMailItem(i.id)).map((i) => i.id);
const DAY = 86_400_000;

/** A refused GM request as a line of text. */
export const gmError = (t: Dict, code: string): string => t.gm.error[code] ?? code;

/** A labelled field (the mock-up's small muted label over its input). */
export const Field = ({ label, children, class: c }: { label: string; children: ComponentChildren; class?: string }) => (
  <div class={cn('flex min-w-0 flex-col gap-1 text-[13px] text-muted', c)}>
    {label}
    {children}
  </div>
);

/** The gold send button, at the forms' size. */
export const GOLD = 'btn-plain';

/** "11/14 20:10"-style local time for a datetime-local input (empty: none). */
const localInput = (iso: string | null): string => {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** §1.4: the item chips (✕ to remove) and 「＋ 加物品」, which searches the attachable catalog by name; at most MAIL_ITEMS_MAX. */
export function ItemPicker({ items, onChange, disabled = false }: { items: string[]; onChange: (items: string[]) => void; disabled?: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const hits = MAIL_ITEMS.filter((id) => !items.includes(id) && itemText(t, id).name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div class="relative flex flex-wrap items-center gap-2">
      {items.map((id) => (
        <ItemChip key={id} id={id} onRemove={disabled ? undefined : () => onChange(items.filter((x) => x !== id))} />
      ))}
      {items.length < MAIL_ITEMS_MAX && !disabled ? (
        <button type="button" class="btn-plain px-2.5 py-1 text-sm" aria-expanded={open} onClick={() => setOpen(!open)}>
          {t.gm.addItem}
        </button>
      ) : null}
      {open ? (
        <div class="absolute top-full left-0 z-20 mt-1 flex max-h-[300px] w-[260px] flex-col gap-1 overflow-y-auto border-2 border-edge bg-panel-solid p-2 shadow-[4px_4px_0_rgb(2_7_15/0.25)]">
          <input
            class={cn(INPUT, 'sticky top-0 flex-none')}
            placeholder={t.gm.itemSearch}
            aria-label={t.gm.itemSearch}
            value={q}
            ref={(el) => el?.focus()}
            onInput={(e) => setQ(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return;
              e.stopPropagation();
              setOpen(false);
            }}
          />
          {hits.length ? (
            hits.map((id) => (
              <button
                key={id}
                type="button"
                class="cursor-pointer border-0 bg-transparent p-0 text-left hover:brightness-95"
                onClick={() => {
                  onChange([...items, id]);
                  setOpen(false);
                  setQ('');
                }}
              >
                <ItemChip id={id} />
              </button>
            ))
          ) : (
            <span class="px-1 text-sm text-muted">{t.gm.noItems}</span>
          )}
        </div>
      ) : null}
    </div>
  );
}

const userName = (t: Dict, u: { id: number; handle: string | null }) => u.handle ?? t.gm.guestId(u.id);

/** SPEC-name-moderation §1.4: the ban choices (days). */
const BAN_DAYS = [1, 7, 30, 365] as const;
const SMALL = 'btn-plain px-2.5 py-0.5 text-[13px]';

/**
 * SPEC-name-moderation §1.4: ban (1 / 7 / 30 / 365 days; while banned, the end and 解除) and forced rename of a full account,
 * each after an in-page confirm. Nothing for a guest.
 */
export function AccountActions({ user }: { user: GmUserHit }) {
  const { account } = useServices();
  const t = useT();
  const [until, setUntil] = useState(user.bannedUntil);
  const [ask, setAsk] = useState<'ban' | 'unban' | 'rename' | null>(null);
  const [days, setDays] = useState<number>(BAN_DAYS[0]);
  useEffect(() => {
    setUntil(user.bannedUntil);
    setAsk(null);
  }, [user.id, user.bannedUntil]);
  if (user.kind !== 'full') return null;
  const banned = until !== null && Date.parse(until) > Date.now();
  const run = async () => {
    const what = ask;
    setAsk(null);
    if (what === 'rename') {
      const r = await api.gmRename(user.id);
      account?.flash(r.ok ? t.gm.renamedDone : gmError(t, r.error), !r.ok);
      return;
    }
    const r = await api.gmBan(user.id, what === 'ban' ? days : 0);
    if (r.ok) setUntil(r.data.bannedUntil);
    account?.flash(r.ok ? (r.data.bannedUntil ? t.gm.bannedDone : t.gm.unbannedDone) : gmError(t, r.error), !r.ok);
  };
  if (ask) {
    return (
      <span class="inline-flex flex-wrap items-center gap-1.5 text-[13px]">
        {ask === 'ban' ? (
          <select class="rounded-xs border-2 border-edge bg-field px-1 py-0.5 text-[13px] text-fg" aria-label={t.gm.banDays} value={days} onChange={(e) => setDays(Number(e.currentTarget.value))}>
            {BAN_DAYS.map((d) => (
              <option key={d} value={d}>
                {t.gm.days(d)}
              </option>
            ))}
          </select>
        ) : null}
        <span class="text-enemy">{ask === 'ban' ? t.gm.banConfirm(userName(t, user)) : ask === 'unban' ? t.gm.unbanConfirm(userName(t, user)) : t.gm.renameConfirm(userName(t, user))}</span>
        <button type="button" class={cn(SMALL, 'text-enemy')} onClick={() => void run()}>
          {ask === 'ban' ? t.gm.ban : ask === 'unban' ? t.gm.unban : t.gm.rename}
        </button>
        <button type="button" class={SMALL} onClick={() => setAsk(null)}>
          {t.common.cancel}
        </button>
      </span>
    );
  }
  return (
    <span class="inline-flex flex-wrap items-center gap-1.5 text-[13px]">
      {banned ? (
        <>
          <span class="font-bold text-enemy">{t.gm.bannedUntil(fmtTime(until!))}</span>
          <button type="button" class={SMALL} onClick={() => setAsk('unban')}>
            {t.gm.unban}
          </button>
        </>
      ) : (
        <button type="button" class={cn(SMALL, 'text-enemy')} onClick={() => setAsk('ban')}>
          {t.gm.ban}
        </button>
      )}
      <button type="button" class={cn(SMALL, 'text-enemy')} onClick={() => setAsk('rename')}>
        {t.gm.rename}
      </button>
    </span>
  );
}

/** §1.9: pick 1–MAIL_DIRECT_MAX accounts — search by name prefix, Guest_ name or id, click to add. */
function UserPicker({ users, onChange }: { users: GmUserHit[]; onChange: (u: GmUserHit[]) => void }) {
  const t = useT();
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<GmUserHit[] | null>(null);
  useEffect(() => {
    if (!q.trim()) return setHits(null);
    const h = setTimeout(async () => {
      const r = await api.gmUsers(q.trim());
      setHits(r.ok ? r.data.users : []);
    }, 250);
    return () => clearTimeout(h);
  }, [q]);
  const add = (u: GmUserHit) => {
    if (!users.some((x) => x.id === u.id) && users.length < MAIL_DIRECT_MAX) onChange([...users, u]);
  };
  return (
    <div class="flex flex-col gap-1.5">
      {users.length ? (
        <div class="flex flex-wrap gap-1.5">
          {users.map((u) => (
            <span key={u.id} class="inline-flex items-center gap-1 rounded-xs border-2 border-edge bg-panel-solid py-0.5 pr-1 pl-2 text-[13px] text-fg">
              {`${userName(t, u)} · Lv ${u.level}`}
              <button type="button" class="btn-text px-0.5 py-0 text-[13px]" aria-label={t.gm.remove(userName(t, u))} onClick={() => onChange(users.filter((x) => x.id !== u.id))}>
                ✕
              </button>
            </span>
          ))}
        </div>
      ) : null}
      <div class="relative">
        <input id="gmUserSearch" class={INPUT} placeholder={t.gm.userSearch} aria-label={t.gm.userSearch} value={q} onInput={(e) => setQ(e.currentTarget.value)} />
        {hits ? (
          <div class="absolute top-full left-0 z-20 mt-1 flex max-h-[220px] w-full flex-col overflow-y-auto border-2 border-edge bg-panel-solid shadow-[4px_4px_0_rgb(2_7_15/0.25)]">
            {hits.length ? (
              hits.map((u) => (
                <div key={u.id} class="flex items-center gap-2 border-b border-rule pr-2 hover:bg-sunk">
                  <button
                    type="button"
                    class="flex min-w-0 flex-1 cursor-pointer items-baseline gap-2 border-0 bg-transparent px-2 py-1 text-left text-sm text-fg"
                    onClick={() => {
                      add(u);
                      setQ('');
                    }}
                  >
                    <b>{userName(t, u)}</b>
                    <span class="text-xs text-muted">{`Lv ${u.level} · ${u.kind === 'guest' ? t.common.guest : `#${u.id}`} · ${t.gm.createdOn(fmtDay(u.createdAt))}`}</span>
                  </button>
                  {/* SPEC-name-moderation §1.4 */}
                  <AccountActions user={u} />
                </div>
              ))
            ) : (
              <span class="px-2 py-1 text-sm text-muted">{t.gm.noUsers}</span>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

type Texts = Record<Locale, { title: string; text: string }>;

/** A broadcast's texts back into the form's language boxes (the default text goes to the first language without its own copy). */
function textsOf(b: GmBroadcast | null): Texts {
  const out = Object.fromEntries(LOCALES.map((l) => [l, { title: '', text: '' }])) as Texts;
  if (!b) return out;
  for (const l of LOCALES) {
    const e = b.i18n[l];
    if (e) out[l] = { title: e.title ?? b.title ?? '', text: e.text };
  }
  if (!LOCALES.some((l) => b.i18n[l]?.text === b.text)) {
    const l = LOCALES.find((x) => !b.i18n[x]);
    if (l) out[l] = { title: b.title ?? '', text: b.text };
  }
  return out;
}

/**
 * §1.9 tabs 2 and 3: one form for GM-started mail (recipients) and system mail (start, days, eligibility) — the title and text in each
 * interface language (at least one, a filled one needs both: the first filled is the default, every filled one also goes in `i18n`),
 * coins and items. `edit`: a broadcast being changed — §1.2: once anyone claimed it, coins, items and eligibility are locked.
 */
export function SendForm({ mode, edit = null, onDone }: { mode: 'direct' | 'broadcast'; edit?: GmBroadcast | null; onDone: () => void }) {
  const { account } = useServices();
  const t = useT();
  const [texts, setTexts] = useState<Texts>(() => textsOf(edit));
  const [users, setUsers] = useState<GmUserHit[]>([]);
  const [coins, setCoins] = useState(edit?.coins ?? 0);
  const [items, setItems] = useState<string[]>(edit?.items ?? []);
  const [start, setStart] = useState(edit ? localInput(edit.startsAt) : '');
  const [days, setDays] = useState(edit ? Math.max(1, Math.round((Date.parse(edit.expiresAt) - Date.parse(edit.startsAt)) / DAY)) : MAIL_BROADCAST_DAYS);
  const [laterToo, setLaterToo] = useState(edit ? edit.eligibleBefore === null : false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = !!edit && edit.claims > 0;
  const started = !!edit && edit.state !== 'scheduled';
  const broadcast = mode === 'broadcast';

  const send = async () => {
    setErr(null);
    const filled = LOCALES.filter((l) => texts[l].title.trim() || texts[l].text.trim());
    if (!filled.length || filled.some((l) => !texts[l].title.trim() || !texts[l].text.trim())) return setErr(t.gm.needLang);
    const i18n: MailI18n = Object.fromEntries(filled.map((l) => [l, { title: texts[l].title.trim(), text: texts[l].text.trim() }]));
    const { title, text } = i18n[filled[0]!]! as { title: string; text: string };
    if (mode === 'direct' && !users.length) return setErr(t.gm.needUsers);
    const startsAt = start ? new Date(start).toISOString() : undefined;
    setBusy(true);
    let r: { ok: true } | { ok: false; error: string };
    if (mode === 'direct') {
      r = await api.gmDirect({ userIds: users.map((u) => u.id), title, text, i18n, coins, items });
      if (r.ok) account?.flash(t.gm.directSent(users.length), false);
    } else if (!edit) {
      r = await api.gmBroadcast({ title, text, i18n, coins, items, days, startsAt, eligibleBefore: laterToo ? null : undefined });
      if (r.ok) account?.flash(t.gm.broadcastSent, false);
    } else {
      // only what changed (the server compares again; a start moved on a live one is 409 started)
      const startChanged = !started && start !== localInput(edit.startsAt);
      const s = startChanged ? (startsAt ?? new Date().toISOString()) : edit.startsAt;
      const p: Parameters<typeof api.gmEditBroadcast>[1] = { title, text, i18n };
      if (startChanged) p.startsAt = s;
      if (startChanged || Date.parse(edit.expiresAt) - Date.parse(edit.startsAt) !== days * DAY) p.expiresAt = new Date(Date.parse(s) + days * DAY).toISOString();
      if (!locked) {
        if (coins !== edit.coins) p.coins = coins;
        if (items.join() !== edit.items.join()) p.items = items;
        if (laterToo !== (edit.eligibleBefore === null)) p.eligibleBefore = laterToo ? null : s;
      }
      r = await api.gmEditBroadcast(edit.id, p);
      if (r.ok) account?.flash(t.gm.edited, false);
    }
    setBusy(false);
    if (!r.ok) return setErr(gmError(t, r.error));
    onDone();
  };

  const num = (v: string) => Math.trunc(Number(v) || 0);
  return (
    <section id={broadcast ? 'gmBroadcastForm' : 'gmDirectForm'} class="flex flex-col gap-2.5">
      <h3 class="m-0 text-[19px] font-bold">{edit ? t.gm.broadcastEdit : broadcast ? t.gm.broadcastNew : t.gm.directTitle}</h3>
      {mode === 'direct' ? (
        <Field label={t.gm.recipients(MAIL_DIRECT_MAX)}>
          <UserPicker users={users} onChange={setUsers} />
        </Field>
      ) : null}
      <div class="grid grid-cols-2 gap-3">
        {LOCALES.map((l) => (
          <Field key={l} label={t.gm.lang[l] ?? l}>
            <input
              data-lang={l}
              class={INPUT}
              maxLength={MAIL_TITLE_MAX}
              placeholder={t.gm.titlePh}
              aria-label={`${t.gm.lang[l] ?? l} ${t.gm.titlePh}`}
              value={texts[l].title}
              onInput={(e) => setTexts({ ...texts, [l]: { ...texts[l], title: e.currentTarget.value } })}
            />
            <textarea
              data-lang={l}
              class={cn(TEXTAREA, 'min-h-[72px]')}
              rows={3}
              maxLength={MAIL_TEXT_MAX}
              placeholder={t.gm.textPh}
              aria-label={`${t.gm.lang[l] ?? l} ${t.gm.textPh}`}
              value={texts[l].text}
              onInput={(e) => setTexts({ ...texts, [l]: { ...texts[l], text: e.currentTarget.value } })}
            />
          </Field>
        ))}
      </div>
      <div class="grid grid-cols-2 gap-3">
        <Field label={t.gm.coinsLabel(MAIL_COINS_MAX)}>
          <input id="gmCoins" class={INPUT} type="number" min={0} max={MAIL_COINS_MAX} value={coins} disabled={locked} onInput={(e) => setCoins(num(e.currentTarget.value))} />
        </Field>
        <Field label={t.gm.itemsLabel(MAIL_ITEMS_MAX)}>
          <ItemPicker items={items} onChange={setItems} disabled={locked} />
        </Field>
        {broadcast ? (
          <>
            <Field label={t.gm.startsAt}>
              <input id="gmStartsAt" class={INPUT} type="datetime-local" value={start} disabled={started} title={started ? t.gm.startedNote : undefined} onInput={(e) => setStart(e.currentTarget.value)} />
            </Field>
            <Field label={t.gm.daysLabel(MAIL_BROADCAST_DAYS_MAX)}>
              <input id="gmDays" class={INPUT} type="number" min={1} max={MAIL_BROADCAST_DAYS_MAX} value={days} onInput={(e) => setDays(num(e.currentTarget.value))} />
            </Field>
          </>
        ) : null}
      </div>
      {broadcast ? (
        <label class={cn('inline-flex cursor-pointer items-center gap-1.5 text-[15px]', locked && 'cursor-default opacity-60')}>
          <input id="gmLaterToo" class="m-0 accent-gold" type="checkbox" checked={laterToo} disabled={locked} onChange={(e) => setLaterToo(e.currentTarget.checked)} />
          {t.gm.laterToo}
        </label>
      ) : null}
      <div class="flex items-center gap-2">
        <span class={cn('mr-auto text-xs', err ? 'text-enemy' : 'text-muted')}>{err ?? (locked ? t.gm.lockedNote : broadcast ? t.gm.eligibleNote : '')}</span>
        {edit ? (
          <button type="button" class="btn-plain px-3.5 py-1 text-[15px]" onClick={onDone}>
            {t.common.cancel}
          </button>
        ) : null}
        <button id="gmSend" type="button" class={GOLD} disabled={busy} onClick={() => void send()}>
          {edit ? t.gm.save : t.gm.send}
        </button>
      </div>
    </section>
  );
}

/** Coins and items as one short cell / line: 「◆ 300 ＋ 2 件」, '—' when none. */
export function AttachSummary({ coins, items, names = false }: { coins: number; items: string[]; names?: boolean }) {
  const t = useT();
  if (coins <= 0 && !items.length) return <>—</>;
  return (
    <span class="inline-flex items-center gap-1">
      {coins > 0 ? (
        <>
          <SoftCurrencyIcon size={13} />
          {coins}
        </>
      ) : null}
      {coins > 0 && items.length ? ' ＋ ' : null}
      {items.length ? (names ? items.map((id) => itemText(t, id).name).join(t.common.listSep) : t.mail.itemsN(items.length)) : null}
    </span>
  );
}

export const TABLE = 'w-full border-collapse text-[13px] tabular-nums [&_td]:border-t [&_td]:border-rule [&_td]:px-2 [&_td]:py-1.5 [&_td]:whitespace-nowrap [&_th]:px-2 [&_th]:pb-1 [&_th]:text-left [&_th]:font-normal [&_th]:text-muted';

/** §1.9 tab 3: the new / edit form over the list — state, attachments, how many claimed, the end; edit, and recall after an in-page confirm. */
export function Broadcasts() {
  const t = useT();
  const { account } = useServices();
  const [list, setList] = useState<GmBroadcast[] | 'error' | null>(null);
  const [edit, setEdit] = useState<GmBroadcast | null>(null);
  const [confirm, setConfirm] = useState<number | null>(null);
  const [formKey, setFormKey] = useState(0);
  const load = async () => {
    const r = await api.gmBroadcasts();
    setList(r.ok ? r.data.broadcasts : 'error');
  };
  useEffect(() => void load(), []);
  const recall = async (id: number) => {
    const r = await api.gmRecallBroadcast(id);
    setConfirm(null);
    account?.flash(r.ok ? t.gm.recalledDone : gmError(t, r.error), !r.ok);
    void load();
  };
  const ST = { live: 'text-self', scheduled: 'text-gold', expired: 'text-muted', recalled: 'text-muted' } as const;
  return (
    <div class="flex flex-col gap-4">
      <SendForm
        key={edit ? `e${edit.id}` : `n${formKey}`}
        mode="broadcast"
        edit={edit}
        onDone={() => {
          setEdit(null);
          setFormKey(formKey + 1);
          void load();
        }}
      />
      <div class="overflow-x-auto border-t-2 border-rule pt-2">
        {list === null ? (
          <div class="min-h-[60px]" aria-busy="true" />
        ) : list === 'error' ? (
          <p class="text-center text-muted">{t.gm.loadFailed}</p>
        ) : !list.length ? (
          <p class="text-center text-muted">{t.gm.noBroadcasts}</p>
        ) : (
          <table id="gmBroadcasts" class={TABLE}>
            <thead>
              <tr>
                <th>{t.gm.col.title}</th>
                <th>{t.gm.col.state}</th>
                <th>{t.gm.col.attachments}</th>
                <th>{t.gm.col.claims}</th>
                <th>{t.gm.col.expires}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((b) => (
                <tr key={b.id} data-broadcast={b.id}>
                  <td class="max-w-[260px] truncate">{b.title ?? b.text.slice(0, 30)}</td>
                  <td class={cn('font-bold', ST[b.state])}>{b.state === 'scheduled' ? t.gm.scheduled(fmtTime(b.startsAt)) : t.gm.state[b.state]}</td>
                  <td>
                    <AttachSummary coins={b.coins} items={b.items} />
                  </td>
                  <td>{t.gm.claimsN(b.claims)}</td>
                  <td>{b.state === 'recalled' ? '—' : fmtDay(b.expiresAt)}</td>
                  <td class="text-right">
                    {b.state === 'scheduled' || b.state === 'live' ? (
                      confirm === b.id ? (
                        <span class="inline-flex items-center gap-1.5">
                          <span class="text-enemy">{t.gm.recallConfirm}</span>
                          <button type="button" class="btn-plain px-2.5 py-0.5 text-[13px] text-enemy" onClick={() => void recall(b.id)}>
                            {t.gm.recall}
                          </button>
                          <button type="button" class="btn-plain px-2.5 py-0.5 text-[13px]" onClick={() => setConfirm(null)}>
                            {t.common.cancel}
                          </button>
                        </span>
                      ) : (
                        <span class="inline-flex gap-1.5">
                          <button type="button" class="btn-plain px-2.5 py-0.5 text-[13px]" onClick={() => setEdit(b)}>
                            {t.gm.edit}
                          </button>
                          <button type="button" class="btn-plain px-2.5 py-0.5 text-[13px] text-enemy" onClick={() => setConfirm(b.id)}>
                            {t.gm.recall}
                          </button>
                        </span>
                      )
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
