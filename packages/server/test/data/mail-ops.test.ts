/**
 * docs/SPEC-mail-ops.md §3 1–11 (12 is the browser walk-through) and the 019 migration over version-18 data. In-memory databases
 * and FakeProviders only. Run with: npm test
 */
import '../support/setup.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../../src/db/migrations.js';
import { migrate, stripAccountData } from '../../src/db/open.js';
import { coinMismatches } from '../../src/db/read.js';
import { MailQueries } from '../../src/db/mail.js';
import { ShopQueries } from '../../src/db/shop.js';
import { fullVia, guest, harness, me, seedMatch, settle, type Harness, type Jar } from '../support/mail.js';

const DAY = 86_400_000;
const MIN = 60_000;
const count = (db: DatabaseSync, sql: string, ...args: (string | number)[]) => Number((db.prepare(sql).get(...args) as { n: number }).n);
const uidOf = async (h: Harness, j: Jar) => (await me(h, j)).user.id as number;
const ids = (l: { threads: { id: number }[] }) => l.threads.map((t) => t.id);
const list = async (h: Harness, j: Jar, lang?: string) => (await h.req(j, 'GET', `/api/mail${lang ? `?lang=${lang}` : ''}`)).body;
/** The (single) message id of a broadcast or a direct thread, read from the DB (the player may not see it). */
const firstMessage = (h: Harness, threadId: number) => count(h.db, 'SELECT MIN(id) n FROM mail_messages WHERE thread_id = ?', threadId);
const noMismatch = (h: Harness, what: string) => assert(coinMismatches(h.db).length === 0, `${what}: coin invariants (${JSON.stringify(coinMismatches(h.db))})`);

// ------------------------------------------------------------ 1. eligibility

test('mail-ops 1: a broadcast is for accounts created by its send time unless it says otherwise', async (t) => {
  const h = await harness();
  t.after(() => h.close());
  const gm = await fullVia(h, 'wen', 'Wen', true);
  const old = await fullVia(h, 'gina', 'Gina');
  h.clock.now += MIN;
  const bc = (await h.req(gm, 'POST', '/api/gm/broadcast', { title: 'Compensation', text: 'sorry', coins: 100 })).body.id as number;
  h.clock.now += MIN;
  const late = await fullVia(h, 'otto', 'Otto');
  const lateGuest = await guest(h);
  for (const [j, who] of [[late, 'new full account'], [lateGuest, 'new guest']] as const) {
    assert(!ids(await list(h, j)).includes(bc), `${who}: not listed`);
    const m = (await me(h, j)).mail;
    assert(m.unread === 0 && m.claimable === 0, `${who}: unread / claimable 0 (${JSON.stringify(m)})`);
    assert((await h.req(j, 'GET', `/api/mail/${bc}`)).status === 404, `${who}: GET 404`);
    assert((await h.req(j, 'POST', `/api/mail/claim/${firstMessage(h, bc)}`)).status === 404, `${who}: claim 404`);
  }
  assert(ids(await list(h, old)).includes(bc) && (await me(h, old)).mail.claimable === 1, 'the account from before sees it');
  assert((await h.req(old, 'POST', `/api/mail/claim/${firstMessage(h, bc)}`)).status === 200, 'and claims it');

  // eligibleBefore: null — later accounts count too (a welcome gift)
  const welcome = (await h.req(gm, 'POST', '/api/gm/broadcast', { title: 'Welcome', text: 'hi', coins: 20, eligibleBefore: null })).body.id as number;
  h.clock.now += MIN;
  const newer = await guest(h);
  for (const j of [old, late, newer]) {
    assert(ids(await list(h, j)).includes(welcome), 'welcome listed for everyone');
    assert((await h.req(j, 'POST', `/api/mail/claim/${firstMessage(h, welcome)}`)).status === 200, 'welcome claimable for everyone');
  }
  // an explicit cut-off
  const cut = (await h.req(gm, 'POST', '/api/gm/broadcast', { title: 'Old friends', text: 'x', eligibleBefore: new Date(h.clock.now - 3 * MIN).toISOString() })).body.id;
  assert(ids(await list(h, old)).includes(cut) && !ids(await list(h, late)).includes(cut), 'eligibleBefore in the past: only accounts created by then');
  noMismatch(h, 'eligibility');
});

// ------------------------------------------------------------ 2. schedule and recall

test('mail-ops 2: a scheduled broadcast appears at its start (one push), a recalled one is gone', async (t) => {
  const h = await harness();
  t.after(() => h.close());
  const gm = await fullVia(h, 'wen', 'Wen', true);
  const a = await fullVia(h, 'gina', 'Gina');
  const b = await fullVia(h, 'otto', 'Otto');
  const sock = await h.socket(a);
  h.auth.mailTick();
  const startsAt = new Date(h.clock.now + 5 * MIN).toISOString();
  const r = await h.req(gm, 'POST', '/api/gm/broadcast', { title: 'Event', text: 'tonight', coins: 30, startsAt });
  assert(r.status === 201, `scheduled broadcast: 201 (${JSON.stringify(r)})`);
  const bc = r.body.id as number;
  const msg = firstMessage(h, bc);
  await settle();
  assert(sock.mails() === 0, 'no push while it is scheduled');
  assert(!ids(await list(h, a)).includes(bc) && (await me(h, a)).mail.unread === 0, 'not listed before its start');
  assert((await h.req(a, 'POST', `/api/mail/claim/${msg}`)).status === 404, 'claim before the start: 404');
  h.clock.now += 2 * MIN;
  h.auth.mailTick();
  await settle();
  assert(sock.mails() === 0, 'no push before the start');
  h.clock.now += 3 * MIN;
  h.auth.mailTick();
  h.clock.now += MIN;
  h.auth.mailTick();
  await settle();
  assert(sock.mails() === 1, `exactly one push when it starts (got ${sock.mails()})`);
  assert(ids(await list(h, a)).includes(bc) && (await me(h, a)).mail.unread === 1, 'listed and unread from its start');
  assert((await h.req(a, 'POST', `/api/mail/claim/${msg}`)).status === 200, 'a claims 30');
  const listed = (await list(h, a)).threads.find((t: any) => t.id === bc);
  assert(listed.updatedAt === startsAt, `dated at its start (${listed.updatedAt})`);

  // recall: gone for everyone, a's coins stay, b cannot claim; the live recall is pushed
  const rc = await h.req(gm, 'POST', `/api/gm/broadcast/${bc}/recall`);
  assert(rc.status === 200, 'recall: 200');
  await settle();
  assert(sock.mails() === 2, 'the recall is pushed');
  assert((await h.req(gm, 'POST', `/api/gm/broadcast/${bc}/recall`)).status === 409, 'recall twice: 409');
  for (const j of [a, b]) assert(!ids(await list(h, j)).includes(bc) && (await h.req(j, 'GET', `/api/mail/${bc}`)).status === 404, 'recalled: not listed, GET 404');
  assert((await h.req(b, 'POST', `/api/mail/claim/${msg}`)).status === 404, 'recalled: claim 404');
  assert((await me(h, a)).inventory.coins === 30, 'claimed coins stay');
  const state = (await h.req(gm, 'GET', '/api/gm/broadcasts')).body.broadcasts.find((x: any) => x.id === bc);
  assert(state.state === 'recalled' && state.claims === 1, `GM list: recalled, 1 claim (${JSON.stringify(state)})`);
  // validation
  for (const [startsAt, what] of [['soon', 'unparsable'], [new Date(h.clock.now + 400 * DAY).toISOString(), 'beyond 365 days']]) {
    assert((await h.req(gm, 'POST', '/api/gm/broadcast', { title: 't', text: 'x', startsAt })).body.error === 'startsAt', `startsAt ${what}: 400`);
  }
});

// ------------------------------------------------------------ 3. edit

test('mail-ops 3: attachments change only before anyone claimed; title and text any time', async (t) => {
  const h = await harness();
  t.after(() => h.close());
  const gm = await fullVia(h, 'wen', 'Wen', true);
  const a = await fullVia(h, 'gina', 'Gina');
  const bc = (await h.req(gm, 'POST', '/api/gm/broadcast', { title: 'Gift', text: 'first', coins: 10, items: ['hat_white'] })).body.id as number;
  const edit = (body: unknown) => h.req(gm, 'POST', `/api/gm/broadcast/${bc}`, body);
  const e1 = await edit({ coins: 20, items: ['hat_black'] });
  assert(e1.status === 200 && e1.body.fields.join() === 'coins,items', `edit before claims: 200 (${JSON.stringify(e1)})`);
  assert((await edit({ coins: 20 })).body.fields.length === 0, 'the same value is not a change');
  const v = (await h.req(a, 'GET', `/api/mail/${bc}`)).body;
  assert(v.messages[0].coins === 20 && v.messages[0].items.join() === 'hat_black', 'the player sees the new attachment');
  const c = await h.req(a, 'POST', `/api/mail/claim/${v.messages[0].id}`);
  assert(c.status === 200 && c.body.coins === 20 && c.body.granted.join() === 'hat_black', `claims the edited attachment (${JSON.stringify(c.body)})`);
  for (const body of [{ coins: 30 }, { items: ['hat_red'] }, { gems: 1 }, { eligibleBefore: null }]) {
    const r = await edit(body);
    assert(r.status === 409 && r.body.error === 'claimed', `after a claim ${JSON.stringify(body)}: 409 claimed`);
  }
  assert((await edit({ title: 'Gift (fixed)', text: 'second' })).status === 200, 'title and text still change');
  assert((await me(h, a)).mail.unread === 0, 'editing the text does not make it unread again');
  const v2 = (await h.req(a, 'GET', `/api/mail/${bc}`)).body;
  assert(v2.thread.title === 'Gift (fixed)' && v2.messages[0].text === 'second' && v2.messages[0].claimed === true, 'the new title / text, still claimed');
  assert((await edit({ startsAt: new Date(h.clock.now + DAY).toISOString() })).body.error === 'started', 'moving the start of a live one: 409 started');
  assert((await edit({ expiresAt: new Date(h.clock.now - DAY).toISOString() })).body.error === 'expiresAt', 'an end before the start: 400');
  assert((await edit({ expiresAt: new Date(h.clock.now + 3 * DAY).toISOString() })).status === 200, 'the end changes');
  assert((await edit({ title: '' })).body.error === 'title', 'empty title: 400');
  assert((await h.req(gm, 'POST', '/api/gm/broadcast/999999', { title: 'x' })).status === 404, 'unknown broadcast: 404');
  // a scheduled one: its start moves
  const later = (await h.req(gm, 'POST', '/api/gm/broadcast', { title: 'Later', text: 'x', startsAt: new Date(h.clock.now + DAY).toISOString() })).body.id;
  assert((await h.req(gm, 'POST', `/api/gm/broadcast/${later}`, { startsAt: new Date(h.clock.now + 2 * DAY).toISOString() })).status === 200, 'a scheduled start moves');
});

// ------------------------------------------------------------ 4. languages

test('mail-ops 4: ?lang= picks the language, one language serves both', async (t) => {
  const h = await harness();
  t.after(() => h.close());
  const gm = await fullVia(h, 'wen', 'Wen', true);
  const a = await fullVia(h, 'gina', 'Gina');
  const both = (await h.req(gm, 'POST', '/api/gm/broadcast', { title: '維護補償', text: '抱歉', i18n: { en: { title: 'Maintenance', text: 'Sorry' } } })).body.id;
  const one = (await h.req(gm, 'POST', '/api/gm/broadcast', { title: 'Only English', text: 'Hello' })).body.id;
  const view = async (id: number, lang: string) => (await h.req(a, 'GET', `/api/mail/${id}?lang=${lang}`)).body;
  const en = await view(both, 'en');
  const zh = await view(both, 'zh-TW');
  assert(en.thread.title === 'Maintenance' && en.messages[0].text === 'Sorry', `?lang=en (${JSON.stringify(en)})`);
  assert(zh.thread.title === '維護補償' && zh.messages[0].text === '抱歉', '?lang=zh-TW');
  const plain = await h.req(a, 'GET', `/api/mail/${both}`);
  assert(plain.body.thread.title === '維護補償' && !('i18n' in plain.body.messages[0]), 'no lang: the default, no other languages in the player view');
  for (const lang of ['en', 'zh-TW', 'fr']) {
    const v = await view(one, lang);
    assert(v.thread.title === 'Only English' && v.messages[0].text === 'Hello', `one language, ?lang=${lang}: that one`);
  }
  const rows = (await list(h, a, 'en')).threads;
  const row = rows.find((t: any) => t.id === both);
  assert(row.title === 'Maintenance' && row.preview === 'Sorry', 'the list too');
  // GM-started mail in two languages; the GM sees both
  const uid = await uidOf(h, a);
  const d = (await h.req(gm, 'POST', '/api/gm/mail', { userIds: [uid], title: '警告', text: '請注意', i18n: { en: { title: 'Warning', text: 'Please note' } } })).body.ids[0];
  assert((await view(d, 'en')).messages[0].text === 'Please note', 'direct mail in English');
  const g = (await h.req(gm, 'GET', `/api/gm/mail/${d}`)).body;
  assert(g.messages[0].text === '請注意' && g.messages[0].i18n.en === 'Please note', 'the GM sees the default and the other language');
  // validation
  for (const [i18n, what] of [[{ fr: { text: 'x' } }, 'an unknown language'], [{ en: 'x' }, 'not an object'], [[], 'an array']] as const) {
    assert((await h.req(gm, 'POST', '/api/gm/broadcast', { title: 't', text: 'x', i18n })).body.error === 'i18n', `${what}: 400 i18n`);
  }
  assert((await h.req(gm, 'POST', '/api/gm/broadcast', { title: 't', text: 'x', i18n: { en: { text: '' } } })).body.error === 'text', 'an empty other-language text: 400 text');
  assert((await h.req(gm, 'POST', '/api/gm/broadcast', { title: 't', text: 'x', i18n: { en: { title: 'x'.repeat(61), text: 'y' } } })).body.error === 'title', 'a 61-character title: 400');
  // §1.6: a broadcast needs a title, like GM-started mail
  for (const title of [undefined, '', '   ']) {
    assert((await h.req(gm, 'POST', '/api/gm/broadcast', { title, text: 'x' })).body.error === 'title', `broadcast title ${JSON.stringify(title)}: 400 title`);
    assert((await h.req(gm, 'POST', '/api/gm/mail', { userIds: [uid], title, text: 'x' })).body.error === 'title', `direct title ${JSON.stringify(title)}: 400 title`);
  }
});

// ------------------------------------------------------------ 5. items

test('mail-ops 5: items are granted at price 0, owned ones skipped; unknown, soft-deleted or art-less items refused', async (t) => {
  const h = await harness();
  t.after(() => h.close());
  const gm = await fullVia(h, 'wen', 'Wen', true);
  const a = await fullVia(h, 'gina', 'Gina');
  const uid = await uidOf(h, a);
  const shop = new ShopQueries(h.db);
  assert(shop.grantItem(uid, 'hat_white', new Date(h.clock.now).toISOString()) === 'ok', 'a already has hat_white');
  const ticket = (await h.req(a, 'POST', '/api/mail', { category: 'bug', text: 'lost my hat', version: 't' })).body.id;
  const rep = await h.req(gm, 'POST', `/api/gm/mail/${ticket}/reply`, { text: 'here', coins: 50, items: ['hat_white', 'body_white'] });
  assert(rep.status === 201, 'GM reply with coins and two items: 201');
  assert((await me(h, a)).mail.claimable === 1, 'claimable 1');
  const gift = async () => (await list(h, a)).threads.find((x: any) => x.id === ticket).gift;
  assert(JSON.stringify(await gift()) === '{"coins":50,"items":2}', 'the list row: coins and items still to claim');
  const c = await h.req(a, 'POST', `/api/mail/claim/${rep.body.id}`);
  assert(c.status === 200 && c.body.coins === 50 && c.body.granted.join() === 'body_white' && c.body.owned.join() === 'hat_white', `granted / owned (${JSON.stringify(c.body)})`);
  assert(c.body.inventory.coins === 50 && c.body.inventory.owned.includes('body_white'), 'inventory after the claim');
  assert(count(h.db, "SELECT COUNT(*) n FROM user_items WHERE user_id = ? AND item = 'body_white' AND price = 0", uid) === 1, 'user_items row at price 0');
  assert(count(h.db, 'SELECT COUNT(*) n FROM user_items WHERE user_id = ?', uid) === 2, 'no second hat_white');
  assert((await h.req(a, 'POST', `/api/mail/claim/${rep.body.id}`)).status === 409, 'claiming twice: 409');
  assert(JSON.stringify(await gift()) === '{"coins":0,"items":0}', 'the list row after the claim: nothing left');
  assert((await me(h, a)).inventory.equipped.body === null, 'not equipped automatically');
  const v = (await h.req(a, 'GET', `/api/mail/${ticket}`)).body;
  assert(v.messages[1].items.join() === 'hat_white,body_white' && v.messages[1].claimed, 'the message still shows both items');
  // an item-only message counts and claims
  const only = await h.req(gm, 'POST', `/api/gm/mail/${ticket}/reply`, { text: 'one more', items: ['weapon_vine'] });
  assert(only.status === 201 && (await me(h, a)).mail.claimable === 1, 'the delisted vine staff (it unlocks a weapon) is allowed; item-only is claimable');
  const c2 = (await h.req(a, 'POST', `/api/mail/claim/${only.body.id}`)).body;
  assert(c2.coins === 0 && c2.granted.join() === 'weapon_vine' && c2.inventory.weapons.includes('vine'), 'the vine staff unlocks');
  for (const [items, what] of [
    [['nope_item'], 'unknown id'],
    [['name_gold'], 'a name plate (soft-deleted kind)'],
    [['trail_gold'], 'a trail (soft-deleted kind)'],
    [['hat_dragonkin'], 'an outfit piece without art (no slot shows it)'],
    [['wskin_phoenix'], 'a weapon look without art'],
    [['frame_gold'], 'a frame (not a shop item)'],
    [['hat_white', 'hat_white'], 'a duplicate'],
    [['hat_white', 'hat_black', 'hat_red', 'hat_brown', 'body_white', 'body_black'], 'six items'],
    ['hat_white', 'not an array'],
  ] as const) {
    assert((await h.req(gm, 'POST', `/api/gm/mail/${ticket}/reply`, { text: 'x', items })).body.error === 'items', `reply ${what}: 400 items`);
    assert((await h.req(gm, 'POST', '/api/gm/broadcast', { title: 't', text: 'x', items })).body.error === 'items', `broadcast ${what}: 400 items`);
  }
  noMismatch(h, 'items');
});

// ------------------------------------------------------------ 6. GM-started mail

test('mail-ops 6: GM-started mail opens one thread per account, each its own', async (t) => {
  const h = await harness();
  t.after(() => h.close());
  const gm = await fullVia(h, 'wen', 'Wen', true);
  const js = [await fullVia(h, 'gina', 'Gina'), await fullVia(h, 'otto', 'Otto'), await guest(h)];
  const us = await Promise.all(js.map((j) => uidOf(h, j)));
  const r = await h.req(gm, 'POST', '/api/gm/mail', { userIds: us, title: 'Winner', text: 'you won the event', coins: 40 });
  assert(r.status === 201 && r.body.ids.length === 3 && new Set(r.body.ids).size === 3, `3 threads (${JSON.stringify(r)})`);
  for (let i = 0; i < 3; i++) {
    const l = await list(h, js[i]!);
    const mine = l.threads.filter((t: any) => r.body.ids.includes(t.id));
    assert(mine.length === 1 && mine[0].id === r.body.ids[i] && mine[0].category === 'notice' && mine[0].status === 'answered' && mine[0].title === 'Winner', `account ${i}: its own thread only`);
    assert(l.unread === 1 && (await me(h, js[i]!)).mail.claimable === 1, `account ${i}: unread 1, claimable 1`);
    const other = r.body.ids[(i + 1) % 3];
    assert((await h.req(js[i]!, 'GET', `/api/mail/${other}`)).status === 404, `account ${i}: another's thread 404`);
    assert((await h.req(js[i]!, 'POST', `/api/mail/claim/${firstMessage(h, other)}`)).status === 404, `account ${i}: another's coins 404`);
    const v = (await h.req(js[i]!, 'GET', `/api/mail/${r.body.ids[i]}`)).body;
    assert(v.messages[0].sender === 'gm' && (await h.req(js[i]!, 'POST', `/api/mail/claim/${v.messages[0].id}`)).body.coins === 40, `account ${i}: claims its 40`);
  }
  const rp = await h.req(js[0]!, 'POST', `/api/mail/${r.body.ids[0]}/reply`, { text: 'thanks!' });
  assert(rp.status === 201, 'the player replies');
  const inbox = (await h.req(gm, 'GET', '/api/gm/mail?status=new')).body.threads;
  assert(inbox.length === 1 && inbox[0].id === r.body.ids[0] && inbox[0].status === 'new', 'status new, in the GM new list');
  assert((await h.req(js[2]!, 'POST', `/api/mail/${r.body.ids[2]}/reply`, { text: 'x' })).body.error === 'account_required', 'a guest cannot reply');
  // the GM's own 5-thread cap does not count notices; neither does the player's
  assert((await h.req(js[1]!, 'POST', '/api/mail', { category: 'bug', text: 'x' })).status === 201, "a notice is not one of the player's threads");
  assert((await h.req(gm, 'POST', '/api/gm/mail', { userIds: us, text: 'no title' })).body.error === 'title', 'title required: 400');
  assert((await h.req(gm, 'POST', '/api/gm/mail', { userIds: [999999], title: 't', text: 'x' })).status === 404, 'unknown account: 404');
  for (const userIds of [[], Array.from({ length: 21 }, (_, i) => i + 1), [us[0], us[0]], ['1'], 'x']) {
    assert((await h.req(gm, 'POST', '/api/gm/mail', { userIds, title: 't', text: 'x' })).body.error === 'userIds', `userIds ${JSON.stringify(userIds)}: 400`);
  }
  assert((await h.req(js[0]!, 'POST', '/api/gm/mail', { userIds: us, title: 't', text: 'x' })).status === 403, 'non-admin: 403');
  noMismatch(h, 'direct');
});

// ------------------------------------------------------------ 7. reports

test('mail-ops 7: reports — only from the match, once per seat, a bot like a human, apart from the mail caps', async (t) => {
  const h = await harness();
  t.after(() => h.close());
  const gm = await fullVia(h, 'wen', 'Wen', true);
  const a = await fullVia(h, 'gina', 'Gina');
  const b = await fullVia(h, 'otto', 'Otto');
  const c = await fullVia(h, 'pia', 'Pia');
  const g = await guest(h);
  const [ua, ub, uc, ug] = await Promise.all([a, b, c, g].map((j) => uidOf(h, j)));
  seedMatch(h.db, 'm1', [{ pid: 'p1', nick: 'Gina', userId: ua }, { pid: 'p2', nick: 'Otto', userId: ub }]);
  seedMatch(h.db, 'm2', [{ pid: 'p1', nick: 'Gina', userId: ua }, { pid: 'p2', nick: 'Rowan', human: false }]);
  seedMatch(h.db, 'm3', [{ pid: 'p1', nick: 'Pia', userId: uc }, { pid: 'p2', nick: 'Otto', userId: ub }]);
  seedMatch(h.db, 'm4', [{ pid: 'p1', nick: 'Otto', userId: ub }, { pid: 'p2', nick: 'Guest', userId: ug }]);
  const report = (j: Jar, matchId: string, pid: string, reason = 'cheat', text?: string) => h.req(j, 'POST', '/api/mail/report', { matchId, pid, reason, text, version: 't' });

  for (const [mid, pid, what] of [['m3', 'p2', 'a match a was not in'], ['m1', 'p1', 'her own seat'], ['m1', 'p9', 'no such seat'], ['nope', 'p1', 'no such match']] as const) {
    const r = await report(a, mid, pid);
    assert(r.status === 404 && r.body.error === 'not_found', `${what}: 404 (${JSON.stringify(r)})`);
  }
  const human = await report(a, 'm1', 'p2', 'abuse', '  rude in chat  ');
  const bot = await report(a, 'm2', 'p2', 'abuse', '  rude in chat  ');
  assert(human.status === 201 && bot.status === 201, 'both reports: 201');
  assert(Object.keys(human.body).join() === 'id' && Object.keys(bot.body).join() === 'id', 'both answer { id } only');
  const again = [await report(a, 'm1', 'p2'), await report(a, 'm2', 'p2')];
  assert(again.every((r) => r.status === 409 && r.body.error === 'reported') && JSON.stringify(again[0]!.body) === JSON.stringify(again[1]!.body), 'twice: 409 reported, the same for both');
  const vh = (await h.req(a, 'GET', `/api/mail/${human.body.id}`)).body;
  const vb = (await h.req(a, 'GET', `/api/mail/${bot.body.id}`)).body;
  const shape = (v: any) => JSON.stringify({ ...v, thread: { ...v.thread, id: 0, match: { ...v.thread.match, id: '', name: '' } }, messages: v.messages.map((m: any) => ({ ...m, id: 0 })) });
  assert(shape(vh) === shape(vb), `the player's two views differ only in ids and names (${shape(vh)} / ${shape(vb)})`);
  assert(vh.thread.category === 'report' && vh.thread.reason === 'abuse' && vh.thread.match.name === 'Otto' && vb.thread.match.name === 'Rowan' && vh.messages[0].text === 'rude in chat', 'reason, name, text');
  const l = await list(h, a);
  assert(!/human|bot/i.test(JSON.stringify(l)) && !/human|bot/i.test(JSON.stringify(vb)), 'nothing in the player responses tells a bot apart');
  assert((await report(g, 'm4', 'p1')).body.error === 'account_required', 'a guest: 403 account_required');
  assert(count(h.db, 'SELECT COUNT(*) n FROM mail_threads WHERE user_id = ?', ug) === 0, 'nothing written for the guest');
  assert((await report(a, 'm1', 'p2'.repeat(40))).status === 404, 'an over-long pid: 404');
  assert((await report(a, 'm1', 'p2', 'spam')).body.error === 'reason', 'unknown reason: 400');
  assert((await report(a, 'm1', 'p2', 'cheat', 'x'.repeat(501))).body.error === 'text', '501-character text: 400');

  // the GM: the match, both seats (human or not), the account, the 30-day count of different reporters
  assert((await report(c, 'm3', 'p2', 'name')).status === 201, 'c reports b too');
  const gv = (await h.req(gm, 'GET', `/api/gm/mail/${human.body.id}`)).body;
  assert(gv.report.matchId === 'm1' && gv.report.pid === 'p2' && gv.report.reason === 'abuse' && gv.report.match.mode === 'duel' && typeof gv.report.match.durationMs === 'number', `GM report block (${JSON.stringify(gv.report)})`);
  assert(gv.report.seats.map((s: any) => `${s.name}:${s.human}`).join() === 'Gina:true,Otto:true' && gv.report.account.handle === 'Otto', 'seats and the account');
  assert(gv.report.reporters30d === 2, `two different reporters of Otto (${gv.report.reporters30d})`);
  const gb = (await h.req(gm, 'GET', `/api/gm/mail/${bot.body.id}`)).body;
  assert(gb.report.seats[1].human === false && gb.report.account === null && gb.report.reporters30d === null, 'the GM sees the bot');
  h.db.prepare("UPDATE mail_threads SET created_at = ? WHERE category = 'report'").run(new Date(h.clock.now - 31 * DAY).toISOString());
  assert((await h.req(gm, 'GET', `/api/gm/mail/${human.body.id}`)).body.report.reporters30d === 0, 'reports 31 days old: 0');
  assert((await h.req(gm, 'GET', '/api/gm/mail?category=report&status=all')).body.threads.length === 3, 'GM category filter: report');

  // the cap: 10 a day, its own; the mail caps unaffected
  h.clock.now += 2 * DAY;
  seedMatch(h.db, 'm5', [{ pid: 'p0', nick: 'Gina', userId: ua }, ...Array.from({ length: 11 }, (_, i) => ({ pid: `b${i}`, nick: `Bot${i}`, human: false }))]);
  for (let i = 0; i < 10; i++) assert((await report(a, 'm5', `b${i}`)).status === 201, `report ${i + 1}: 201`);
  const eleventh = await report(a, 'm5', 'b10');
  assert(eleventh.status === 429 && eleventh.body.error === 'daily_limit', `11th report: 429 (${JSON.stringify(eleventh)})`);
  for (let i = 0; i < 5; i++) assert((await h.req(a, 'POST', '/api/mail', { category: 'idea', text: `idea ${i}` })).status === 201, `mail ${i + 1} still allowed`);
  assert((await h.req(a, 'POST', '/api/mail', { category: 'idea', text: 'sixth' })).body.error === 'daily_limit', 'the 6th thread is still refused');
});

// ------------------------------------------------------------ 7b. a thread about a match (docs/SPEC-gm-report-entry.md §2)

test('gm-report-entry: 「回報這場對局」 — a thread names a match the player sat in; the GM sees the match', async (t) => {
  const h = await harness();
  t.after(() => h.close());
  const gm = await fullVia(h, 'wen', 'Wen', true);
  const a = await fullVia(h, 'gina', 'Gina');
  const b = await fullVia(h, 'otto', 'Otto');
  const [ua, ub] = await Promise.all([a, b].map((j) => uidOf(h, j)));
  seedMatch(h.db, 'm1', [{ pid: 'p1', nick: 'Gina', userId: ua }, { pid: 'p2', nick: 'Rowan', human: false }]);
  seedMatch(h.db, 'm2', [{ pid: 'p1', nick: 'Otto', userId: ub }, { pid: 'p2', nick: 'Pia', human: false }]);
  const send = (j: Jar, matchId: unknown) => h.req(j, 'POST', '/api/mail', { category: 'bug', text: 'stuck', matchId, version: '9.9.9' });

  for (const [mid, what] of [['m2', 'a match she was not in'], ['nope', 'no such match'], ['m'.repeat(65), 'an over-long id'], [12, 'not a string']] as const) {
    const r = await send(a, mid);
    assert(r.status === 404 && r.body.error === 'not_found', `${what}: 404 (${JSON.stringify(r)})`);
  }
  assert(count(h.db, 'SELECT COUNT(*) n FROM mail_threads WHERE user_id = ?', ua) === 0, 'nothing written for a refused match');
  const r = await send(a, 'm1');
  assert(r.status === 201, `her own match: 201 (${JSON.stringify(r)})`);
  const gv = (await h.req(gm, 'GET', `/api/gm/mail/${r.body.id}`)).body;
  assert(gv.match.matchId === 'm1' && gv.match.match.mode === 'duel' && gv.match.seats.map((s: any) => `${s.name}:${s.human}`).join() === 'Gina:true,Rowan:false', `GM match block (${JSON.stringify(gv.match)})`);
  assert(gv.report === undefined && gv.messages[0].version === '9.9.9', 'not a report; the version kept');
  const plain = await h.req(a, 'POST', '/api/mail', { category: 'idea', text: 'x' });
  assert(plain.status === 201 && (await h.req(gm, 'GET', `/api/gm/mail/${plain.body.id}`)).body.match === undefined, 'no match: no block');
  assert(!JSON.stringify((await h.req(a, 'GET', `/api/mail/${r.body.id}`)).body).includes('Rowan'), "the player's view shows no seats");
  noMismatch(h, 'match thread');
});

// ------------------------------------------------------------ 8. claim-all and delete

test('mail-ops 8: claim-all in one go; delete refuses unclaimed / open, hides per player, a GM reply brings it back', async (t) => {
  const h = await harness();
  t.after(() => h.close());
  const gm = await fullVia(h, 'wen', 'Wen', true);
  const a = await fullVia(h, 'gina', 'Gina');
  const b = await fullVia(h, 'otto', 'Otto');
  const ua = await uidOf(h, a);
  const bc = (await h.req(gm, 'POST', '/api/gm/broadcast', { title: 'B', text: 'b', coins: 10 })).body.id as number;
  const t1 = (await h.req(a, 'POST', '/api/mail', { category: 'bug', title: 'My bug', text: 'bug' })).body.id as number;
  await h.req(gm, 'POST', `/api/gm/mail/${t1}/reply`, { text: 'fixed', coins: 20 });
  const d = (await h.req(gm, 'POST', '/api/gm/mail', { userIds: [ua], title: 'D', text: 'd', coins: 30, items: ['hat_red'] })).body.ids[0] as number;
  assert((await me(h, a)).mail.claimable === 3, 'three to claim');
  const rows = (await list(h, a)).threads;
  assert(rows.find((t: any) => t.id === t1).title === 'My bug' && rows.every((t: any) => t.claimable === 1), 'a player title; claimable per thread');
  const all = await h.req(a, 'POST', '/api/mail/claim-all');
  assert(all.status === 200 && all.body.coins === 60 && all.body.granted.join() === 'hat_red' && all.body.inventory.coins === 60, `claim-all (${JSON.stringify(all.body)})`);
  assert(count(h.db, "SELECT COUNT(*) n FROM coin_ledger WHERE user_id = ? AND kind = 'mail'", ua) === 3, 'three ledger rows');
  assert((await me(h, a)).mail.claimable === 0 && (await h.req(a, 'POST', '/api/mail/claim-all')).body.coins === 0, 'nothing left');

  // delete
  const del = (j: Jar, idList: unknown) => h.req(j, 'POST', '/api/mail/delete', { ids: idList });
  const gift = (await h.req(gm, 'POST', '/api/gm/mail', { userIds: [ua], title: 'G', text: 'g', coins: 5 })).body.ids[0] as number;
  await h.req(gm, 'POST', `/api/gm/mail/${gift}/close`);
  await h.req(gm, 'POST', `/api/gm/mail/${t1}/close`);
  const r1 = await del(a, [t1, gift]);
  assert(r1.status === 409 && r1.body.error === 'unclaimed', 'an unclaimed attachment: 409 unclaimed');
  assert(ids(await list(h, a)).includes(t1), 'and nothing was deleted');
  const r2 = await del(a, [d]);
  assert(r2.status === 409 && r2.body.error === 'open', 'a thread not closed: 409 open');
  assert((await del(a, [t1, 999999])).status === 404 && ids(await list(h, a)).includes(t1), 'an unknown id: 404, nothing deleted');
  for (const bad of [[], 'x', [0], [1.5]]) assert((await del(a, bad)).body.error === 'ids', `ids ${JSON.stringify(bad)}: 400`);
  await h.req(a, 'GET', `/api/mail/${t1}`); // read before deleting
  const ok = await del(a, [t1, bc, t1]);
  assert(ok.status === 200 && ok.body.deleted === 2, `closed ticket + read broadcast: deleted 2 (${JSON.stringify(ok)})`);
  const after = ids(await list(h, a));
  assert(!after.includes(t1) && !after.includes(bc), 'gone from the list');
  assert((await h.req(a, 'GET', `/api/mail/${t1}`)).status === 404, 'a hidden ticket: GET 404');
  assert(ids(await list(h, b)).includes(bc), 'the broadcast is still there for b');
  assert(ids((await h.req(gm, 'GET', '/api/gm/mail?status=all')).body).includes(t1), 'the GM still has the ticket');
  const unread = (await me(h, a)).mail.unread as number;
  await h.req(gm, 'POST', `/api/gm/mail/${t1}/reply`, { text: 'one more thing' });
  const back = (await me(h, a)).mail.unread;
  assert(ids(await list(h, a)).includes(t1) && back === unread + 1, `a GM reply brings it back, unread (${unread} → ${back})`);
});

// ------------------------------------------------------------ 9. audit

test('mail-ops 9: every GM action leaves a gm_actions row that the mail cleanup keeps', async (t) => {
  const h = await harness();
  t.after(() => h.close());
  const gm = await fullVia(h, 'wen', 'Wen', true);
  const gid = await uidOf(h, gm);
  const a = await fullVia(h, 'gina', 'Gina');
  const ua = await uidOf(h, a);
  const tid = (await h.req(a, 'POST', '/api/mail', { category: 'bug', text: 'x' })).body.id;
  await h.req(gm, 'POST', `/api/gm/mail/${tid}/reply`, { text: 'here', coins: 25, items: ['hat_white'] });
  await h.req(gm, 'POST', '/api/gm/mail', { userIds: [ua], title: 'D', text: 'd' });
  const bc = (await h.req(gm, 'POST', '/api/gm/broadcast', { title: 'B', text: 'b', coins: 7 })).body.id;
  await h.req(gm, 'POST', `/api/gm/broadcast/${bc}`, { title: 'B2', coins: 8 });
  await h.req(gm, 'POST', `/api/gm/broadcast/${bc}/recall`);
  await h.req(gm, 'POST', `/api/gm/mail/${tid}/close`);
  const acts = (await h.req(gm, 'GET', '/api/gm/actions')).body.actions;
  assert(acts.map((x: any) => x.action).join() === 'close,recall,edit,broadcast,direct,reply', `newest first (${acts.map((x: any) => x.action)})`);
  assert(acts.every((x: any) => x.gmId === gid), "every row carries the GM's id");
  const reply = acts.find((x: any) => x.action === 'reply');
  assert(reply.coins === 25 && reply.items.join() === 'hat_white' && reply.userId === ua && reply.threadId === tid && reply.messageId > 0, `reply row (${JSON.stringify(reply)})`);
  assert(acts.find((x: any) => x.action === 'edit').fields.join() === 'title,coins', 'edit row: the fields changed');
  const direct = acts.find((x: any) => x.action === 'direct');
  assert(direct.userId === ua && direct.title === 'D' && direct.handle === (await me(h, a)).user.handle, `direct row: the account, its name and the thread's title (${JSON.stringify(direct)})`);
  assert(acts.find((x: any) => x.action === 'recall').title === 'B2', "the broadcast's title as it is now");
  assert(!/"text"|here/.test(JSON.stringify(acts)), 'no mail text in the log');
  assert((await h.req(a, 'GET', '/api/gm/actions')).status === 403, 'non-admin: 403');
  h.db.prepare('UPDATE mail_threads SET updated_at = ?, expires_at = CASE kind WHEN \'broadcast\' THEN ? ELSE expires_at END').run(new Date(h.clock.now - 91 * DAY).toISOString(), new Date(h.clock.now - 91 * DAY).toISOString());
  assert(new MailQueries(h.db).cleanup(h.clock.now) >= 2, 'the cleanup deletes the closed thread and the broadcast');
  assert(count(h.db, 'SELECT COUNT(*) n FROM gm_actions') === 6, 'the 6 audit rows stay');
  assert((await h.req(a, 'DELETE', '/api/me')).status === 204 && count(h.db, 'SELECT COUNT(*) n FROM gm_actions') === 6, 'and stay when the account is deleted');
});

// ------------------------------------------------------------ 10. GM search and paging

test('mail-ops 10: GM list pages of 50 by cursor; search by handle, guest name, id; the player\'s other threads', async (t) => {
  const h = await harness();
  t.after(() => h.close());
  const gm = await fullVia(h, 'wen', 'Wen', true);
  const js = [await fullVia(h, 'gina', 'Gina'), await fullVia(h, 'otto', 'Otto'), await guest(h)];
  const us = await Promise.all(js.map((j) => uidOf(h, j)));
  const guestName = (await me(h, js[2]!)).user.handle as string;
  const q = new MailQueries(h.db);
  const meta = { version: null, userAgent: null, ipHash: null };
  // 120 threads, 40 each; pairs share an updated_at so the cursor's id tie-break matters
  for (let i = 0; i < 120; i++) q.create(us[i % 3]!, 'bug', `thread ${i}`, meta, new Date(h.clock.now + Math.floor(i / 2) * 1000).toISOString());
  const seen: number[] = [];
  let next: string | null = null;
  const sizes: number[] = [];
  do {
    const page: { threads: { id: number }[]; next: string | null } = (await h.req(gm, 'GET', `/api/gm/mail?status=all${next ? `&before=${encodeURIComponent(next)}` : ''}`)).body;
    sizes.push(page.threads.length);
    seen.push(...page.threads.map((t) => t.id));
    next = page.next;
  } while (next && sizes.length < 5);
  assert(sizes.join() === '50,50,20', `pages 50 / 50 / 20 (${sizes})`);
  assert(new Set(seen).size === 120, 'all 120, no repeats');
  for (const [query, who] of [['gi', 'Gina by a lowercase prefix'], ['OTT', 'Otto by an uppercase prefix'], [guestName, 'the guest name'], [String(us[1]), 'an account id']] as const) {
    const r = (await h.req(gm, 'GET', `/api/gm/mail?status=all&q=${encodeURIComponent(query)}`)).body;
    const owners = new Set(r.threads.map((t: any) => t.user.id));
    assert(owners.size === 1 && r.threads.length === 40, `${who}: 40 threads of one account (${owners.size}, ${r.threads.length})`);
  }
  assert((await h.req(gm, 'GET', '/api/gm/mail?status=all&q=G_%25')).body.threads.length === 0, 'LIKE wildcards are literal');
  assert((await h.req(gm, 'GET', '/api/gm/mail?status=all&category=idea')).body.threads.length === 0, 'category filter');
  const one = seen[0]!;
  const v = (await h.req(gm, 'GET', `/api/gm/mail/${one}`)).body;
  assert(v.others.total === 39 && v.others.threads.length === 20 && !v.others.threads.some((t: any) => t.id === one), `others: 39 in all, 20 listed (${v.others.total})`);
  const users = (await h.req(gm, 'GET', '/api/gm/users?q=g')).body.users;
  assert(users.some((u: any) => u.handle === 'Gina') && users.some((u: any) => u.handle === guestName) && users.every((u: any) => 'createdAt' in u && 'level' in u && !('email' in u)), `user search (${JSON.stringify(users)})`);
  assert((await h.req(gm, 'GET', `/api/gm/users?q=${us[1]}`)).body.users[0].id === us[1], 'user search by id');
  assert((await h.req(gm, 'GET', '/api/gm/users?q=')).body.users.length === 0, 'empty query: none');
  assert((await h.req(js[0]!, 'GET', '/api/gm/users?q=g')).status === 403, 'non-admin: 403');
});

// ------------------------------------------------------------ 11. push

test('mail-ops 11: a GM reply pushes `mail` to the player\'s open connections only', async (t) => {
  const h = await harness();
  t.after(() => h.close());
  const gm = await fullVia(h, 'wen', 'Wen', true);
  const a = await fullVia(h, 'gina', 'Gina');
  const b = await fullVia(h, 'otto', 'Otto');
  const [a1, a2, b1] = [await h.socket(a), await h.socket(a), await h.socket(b)];
  const tid = (await h.req(a, 'POST', '/api/mail', { category: 'bug', text: 'x' })).body.id;
  await settle();
  assert(a1.mails() + a2.mails() + b1.mails() === 0, 'writing pushes nothing');
  await h.req(gm, 'POST', `/api/gm/mail/${tid}/reply`, { text: 'answer' });
  await settle();
  assert(a1.mails() === 1 && a2.mails() === 1 && b1.mails() === 0, `both of a's connections, not b's (${a1.mails()}/${a2.mails()}/${b1.mails()})`);
  await h.req(gm, 'POST', '/api/gm/mail', { userIds: [await uidOf(h, b)], title: 't', text: 'x' });
  await h.req(gm, 'POST', '/api/gm/broadcast', { title: 'all', text: 'x' });
  await settle();
  assert(a1.mails() === 2 && b1.mails() === 2, `a direct mail reaches b only, a broadcast both (${a1.mails()}/${b1.mails()})`);
});

// ------------------------------------------------------------ 019 over version-18 data; snapshot

test('mail-ops: migration 019 over version-18 mail', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (const m of MIGRATIONS.filter((x) => x.version <= 18)) {
    db.exec(m.sql);
    m.run?.(db);
    db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(m.version, 'x');
  }
  const t0 = '2026-11-01T00:00:00.000Z';
  const t1 = '2026-11-05T00:00:00.000Z';
  const user = (at: string) => Number((db.prepare("INSERT INTO users (kind, created_at, last_seen_at) VALUES ('guest', ?, ?) RETURNING id").get(at, at) as any).id);
  const old = user(t0);
  const tid = Number((db.prepare("INSERT INTO mail_threads (user_id, category, status, created_at, updated_at) VALUES (?, 'bug', 'answered', ?, ?) RETURNING id").get(old, t0, t0) as any).id);
  db.prepare("INSERT INTO mail_messages (thread_id, sender, text, at, version) VALUES (?, 'player', 'old question', ?, '2.40')").run(tid, t0);
  db.prepare("INSERT INTO mail_messages (thread_id, sender, text, at, coins) VALUES (?, 'gm', 'old answer', ?, 30)").run(tid, t0);
  const live = Number(
    (db.prepare("INSERT INTO mail_threads (user_id, kind, category, status, created_at, updated_at, expires_at) VALUES (NULL, 'broadcast', 'other', 'answered', ?, ?, '2099-01-01T00:00:00.000Z') RETURNING id").get(t1, t1) as any).id,
  );
  const lm = Number((db.prepare("INSERT INTO mail_messages (thread_id, sender, text, at, coins) VALUES (?, 'system', 'live gift', ?, 50) RETURNING id").get(live, t1) as any).id);
  db.prepare('INSERT INTO mail_reads (user_id, thread_id, at) VALUES (?, ?, ?)').run(old, live, t1);
  const before = (sql: string) => JSON.stringify(db.prepare(sql).all());
  const msgs = before('SELECT id, thread_id, sender, text, at, read_at, version, coins, gems FROM mail_messages ORDER BY id');

  assert(migrate(db) === MIGRATIONS.length - 18, 'migrate applies 019 onward (SPEC-name-moderation: and 020)');
  assert(Number((db.prepare('PRAGMA foreign_keys').get() as any).foreign_keys) === 1 && db.prepare('PRAGMA foreign_key_check').all().length === 0, 'foreign keys on, no violations');
  for (const i of ['mail_threads_user', 'mail_threads_status', 'mail_threads_kind', 'mail_threads_report']) {
    assert(count(db, "SELECT COUNT(*) n FROM sqlite_master WHERE type = 'index' AND name = ?", i) === 1, `index ${i}`);
  }
  assert(count(db, "SELECT COUNT(*) n FROM sqlite_master WHERE name LIKE '%\\_new' ESCAPE '\\'") === 0, 'no *_new tables left');
  assert(before('SELECT id, thread_id, sender, text, at, read_at, version, coins, gems FROM mail_messages ORDER BY id') === msgs, 'messages intact');
  const tk = db.prepare('SELECT * FROM mail_threads WHERE id = ?').get(tid) as any;
  assert(tk.kind === 'ticket' && tk.user_id === old && tk.status === 'answered' && tk.title === null && tk.starts_at === null && tk.eligible_before === null, `ticket intact (${JSON.stringify(tk)})`);
  const bc = db.prepare('SELECT * FROM mail_threads WHERE id = ?').get(live) as any;
  assert(bc.starts_at === t1 && bc.eligible_before === t1 && bc.recalled_at === null && bc.expires_at === '2099-01-01T00:00:00.000Z', `live broadcast: start / eligibility = its send time (${JSON.stringify(bc)})`);
  assert(count(db, 'SELECT COUNT(*) n FROM mail_reads WHERE hidden = 0') === 1, 'read marks kept, not hidden');

  const q = new MailQueries(db);
  const now = '2026-11-14T00:00:00.000Z';
  const newer = user(now);
  assert(q.list(old, now).map((t) => t.id).join() === `${live},${tid}` && q.claimable(old, now) === 2, 'the account from before: broadcast + ticket, both claimable');
  assert(q.list(newer, now).length === 0 && q.claimable(newer, now) === 0 && q.unread(newer, now) === 0, 'an account created after: nothing');
  assert(q.claim(newer, lm, now) === 'not_found', 'and cannot claim it');
  assert(typeof q.claim(old, lm, now) === 'object', 'the old account still can');
  // the new CHECKs: a report needs its match fields; categories report / notice accepted
  let bad = false;
  try {
    db.prepare("INSERT INTO mail_threads (user_id, category, status, created_at, updated_at) VALUES (?, 'report', 'new', ?, ?)").run(old, now, now);
  } catch {
    bad = true;
  }
  assert(bad, 'a report without match / seat / reason is refused');
  db.prepare("INSERT INTO mail_threads (user_id, category, status, created_at, updated_at) VALUES (?, 'notice', 'answered', ?, ?)").run(old, now, now);
  db.prepare('DELETE FROM mail_threads WHERE id = ?').run(tid);
  assert(count(db, 'SELECT COUNT(*) n FROM mail_messages WHERE thread_id = ?', tid) === 0, 'deleting a thread still cascades');
  db.close();
});

test('mail-ops: the snapshot blanks titles and other-language texts too', async (t) => {
  const h = await harness();
  t.after(() => h.close());
  const gm = await fullVia(h, 'wen', 'Wen', true);
  await h.req(gm, 'POST', '/api/gm/broadcast', { title: 'secret title', text: 'x', i18n: { en: { title: 'secret', text: 'secret text' } } });
  assert(stripAccountData(h.db), 'stripped');
  assert(count(h.db, "SELECT COUNT(*) n FROM mail_threads WHERE title IS NOT NULL OR title_i18n IS NOT NULL") === 0, 'no titles');
  assert(count(h.db, "SELECT COUNT(*) n FROM mail_messages WHERE text <> '' OR text_i18n IS NOT NULL") === 0, 'no texts');
});

const log = console.log;
before(() => {
  console.log = () => {};
});
after(() => {
  console.log = log;
});
