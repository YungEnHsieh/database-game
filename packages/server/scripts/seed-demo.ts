/**
 * 示範資料：產生一個「像是營運了兩週」的資料庫，讓報告中的 SQL（report/sql/）在沒有正式機資料的電腦上也查得出結果。
 *
 *   npm run db:seed-demo                 寫到 data/typewizard.sqlite（已存在就停止）
 *   npm run db:seed-demo -- --force      先刪掉舊的 data/typewizard.sqlite 再產生
 *   npm run db:seed-demo -- --db <path>  寫到別的檔案
 *   SEED=7 DAYS=14 PLAYERS=60 npm run db:seed-demo   調整亂數種子、天數、玩家數
 *
 * 所有寫入都走伺服器本身的程式：對局由真的 Room 跑（雙方都是機器人，再把其中的「玩家」標成真人帳號），結算用
 * SqliteSink（經驗值、金幣流水帳、評分都在同一個交易）；購買用 ShopQueries.buy、信件用 MailQueries、帳號與 session
 * 用 Users / Sessions。所以 users.xp、users.coins 與 match_players、coin_ledger 的總和一致（report/sql/checks/）。
 * 不含任何真實玩家資料：名稱是產生的，IP 一律為 NULL。
 */
import { existsSync, renameSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  SHOP_ITEMS,
  TICK_MS,
  levelOf,
  type MatchRecord,
  type PlayerRecord,
  type WeaponId,
} from '@typewizard/shared';
import { Room } from '../src/Room.js';
import { loadWordLists } from '../src/words.js';
import { openDb } from '../src/db/open.js';
import { SqliteSink, inTransaction } from '../src/db/store.js';
import { ShopQueries } from '../src/db/shop.js';
import { MailQueries, NO_ATTACHMENTS } from '../src/db/mail.js';
import { VisitQueries } from '../src/db/visits.js';
import { Users } from '../src/auth/users.js';
import { Sessions } from '../src/auth/session.js';
import { matchDbFile } from '../src/matchlog.js';

// ---------- 參數 ----------
const args = process.argv.slice(2);
const dbArg = args.indexOf('--db');
const file = dbArg >= 0 ? resolve(args[dbArg + 1] ?? '') : matchDbFile();
const force = args.includes('--force');
const SEED = Number(process.env.SEED ?? 7);
const DAYS = Number(process.env.DAYS ?? 14);
const PLAYERS = Number(process.env.PLAYERS ?? 60);
const DAY = 86_400_000;

if (existsSync(file)) {
  if (!force) {
    console.error(`seed-demo: ${file} 已存在。加上 --force 會刪掉它重新產生（或用 --db 指定別的檔案）。`);
    process.exit(1);
  }
  for (const f of [file, `${file}-wal`, `${file}-shm`]) rmSync(f, { force: true });
}
// 先寫到暫存檔，全部完成才改名：中途失敗不會留下半套的資料庫
const partial = `${file}.partial`;
for (const f of [partial, `${partial}-wal`, `${partial}-shm`]) rmSync(f, { force: true });

/** mulberry32：可重現的亂數。Room 裡的機器人用 Math.random，所以也換成同一個種子。 */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = seeded(SEED);
Math.random = seeded(SEED + 1);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
const between = (a: number, b: number) => a + (b - a) * rnd();
const chance = (p: number) => rnd() < p;
const iso = (ms: number) => new Date(ms).toISOString();

// ---------- 資料庫與伺服器的查詢物件 ----------
const db = openDb(partial);
const sink = new SqliteSink(db, { quiet: true });
const shop = new ShopQueries(db);
const mail = new MailQueries(db);
const visits = new VisitQueries(db);
const users = new Users(db);
const sessions = new Sessions(db, 30);
const words = loadWordLists().std;

// 時間軸：今天（UTC+8）往回 DAYS 天
const end = Math.floor(Date.now() / DAY) * DAY - 8 * 3_600_000 + DAY;
const start = end - DAYS * DAY;

// ---------- 玩家 ----------
interface Player {
  id: number;
  nick: string;
  baseWpm: number;
  /** 每個活躍日平均打幾場（重度玩家很少、輕度玩家很多）。 */
  perDay: number;
  /** 每天回來的機率。 */
  stay: number;
  joinDay: number;
  lastDay: number;
  played: number;
  browser: string;
}
const NAMES = ['Merlin', 'Morgana', 'Gandalf', 'Elora', 'Thorne', 'Ravena', 'Alder', 'Sable', 'Quill', 'Ember', 'Frost', 'Nyx', 'Orrin', 'Pip', 'Rune', 'Sage', 'Tamsin', 'Vex', 'Wren', 'Zephyr'];

const players: Player[] = [];
const gm = users.createFull('google', { providerUserId: 'demo-gm', email: null, emailVerified: false, displayName: 'GM', avatarUrl: null }, start);
users.setHandle(gm.id, 'GM_demo', start);

for (let i = 0; i < PLAYERS; i++) {
  const joinDay = Math.floor(Math.pow(rnd(), 1.3) * DAYS);
  const joinAt = start + joinDay * DAY + Math.floor(between(9, 23) * 3_600_000);
  // 約四成會綁定 Google 帳號並取名，其餘維持訪客
  const full = chance(0.4);
  const u = full
    ? users.createFull('google', { providerUserId: `demo-${i}`, email: null, emailVerified: false, displayName: null, avatarUrl: null }, joinAt)
    : users.createGuest(joinAt);
  let nick = u.handle ?? `Guest_${i}`;
  if (full) {
    nick = `${pick(NAMES)}${10 + i}`;
    users.setHandle(u.id, nick, joinAt + 60_000);
  }
  sessions.create(u.id, null, null, 'Mozilla/5.0 (demo)', joinAt);
  // 重尾分布：少數人非常活躍
  const heavy = rnd();
  players.push({
    id: u.id,
    nick,
    baseWpm: Math.round(between(22, 80)),
    perDay: heavy > 0.85 ? between(8, 16) : heavy > 0.5 ? between(2, 5) : between(1, 2),
    stay: heavy > 0.85 ? 0.9 : heavy > 0.5 ? 0.5 : 0.15,
    joinDay,
    lastDay: joinDay,
    played: 0,
    browser: `demo-browser-${i}`,
  });
}

// ---------- 對局 ----------
/** 這位玩家現在的打字速度：越打越快（前 60 場進步最多），加上每場的起伏。 */
const wpmOf = (p: Player) => Math.max(15, Math.round(p.baseWpm * (1 + 0.25 * (1 - Math.exp(-p.played / 60))) * between(0.9, 1.1)));
const xpOf = (id: number) => Number((db.prepare('SELECT xp FROM users WHERE id = ?').get(id) as { xp: number }).xp);
const weaponsOf = (id: number): WeaponId[] => shop.inventory(id, xpOf(id))?.weapons ?? ['wand'];

/** 跑一場真的對局（雙方都由機器人打字），回傳紀錄與事件。 */
function runDuel(at: number, seats: { wpm: number; weapon: WeaponId; level: number }[], opts: { wordList?: string } = {}) {
  let now = at;
  let rec: MatchRecord | null = null;
  const room = new Room(`demo${Math.floor(rnd() * 1e9).toString(36)}`, 'duel', words, now, { sink: null, clock: () => now, rng: seeded(Math.floor(rnd() * 2 ** 32)), onRecord: (r) => (rec = r), ...opts });
  for (const s of seats) room.addBot(s.wpm, s.weapon, now, true, s.level);
  for (let i = 0; i < 60_000 && !rec; i++) {
    now += TICK_MS;
    room.tick(now);
  }
  if (!rec) throw new Error('demo duel never ended');
  return { record: rec as MatchRecord, events: room.events };
}

/** 把座位 i 的機器人改成真人帳號（暱稱、client 雜湊、user agent），並更新 humans / bots。 */
function asHumans(rec: MatchRecord, seats: (Player | null)[]): MatchRecord {
  const ps = rec.players.map((p, i): PlayerRecord => {
    const who = seats[i];
    return who ? { ...p, human: true, nick: who.nick, botProfile: null, botWpm: null, clientId: who.browser, userAgent: 'Mozilla/5.0 (demo)' } : p;
  });
  const humans = ps.filter((p) => p.human).length;
  return { ...rec, players: ps, humans, bots: ps.length - humans };
}

const listed = SHOP_ITEMS.filter((it) => !it.unlisted && it.price !== null && it.kind !== 'weaponSkin');
function maybeBuy(p: Player, at: number) {
  if (!chance(0.35)) return;
  const xp = xpOf(p.id);
  const inv = shop.inventory(p.id, xp);
  const coins = shop.coins(p.id) ?? 0;
  const lv = levelOf(xp);
  // 先存錢買武器（等級到了、還沒有的武器），買得起才考慮造型
  const wanted = listed.find((it) => it.kind === 'weapon' && !inv?.owned.includes(it.id) && it.level <= lv);
  if (wanted && wanted.price! > coins && chance(0.85)) return;
  const can = listed.filter((it) => !inv?.owned.includes(it.id) && it.level <= lv && it.price! <= coins);
  if (!can.length) return;
  const weapon = can.find((it) => it.kind === 'weapon');
  const item = weapon && chance(0.9) ? weapon : pick(can);
  shop.buy(p.id, { ...item, price: item.price! }, iso(at));
}

let matches = 0;
let pvp = 0;
for (let day = 0; day < DAYS; day++) {
  const dayStart = start + day * DAY;
  const active = players.filter((p) => p.joinDay === day || (p.joinDay < day && p.lastDay >= day - 3 && chance(p.stay)));
  for (const p of active) p.lastDay = day;
  // 這一天每個人要打的場數，依時間排序後輪流開打
  const queue: { p: Player; at: number }[] = [];
  for (const p of active) {
    const first = p.joinDay === day ? Math.max(dayStart, Number(Date.parse((db.prepare('SELECT created_at FROM users WHERE id = ?').get(p.id) as { created_at: string }).created_at))) : dayStart + between(10, 23) * 3_600_000;
    const n = Math.max(1, Math.round(p.perDay * between(0.5, 1.5)));
    let t = first + 120_000;
    for (let k = 0; k < n; k++) {
      queue.push({ p, at: Math.min(t, dayStart + DAY - 600_000) });
      t += between(2, 6) * 60_000;
    }
  }
  queue.sort((a, b) => a.at - b.at);
  const used = new Set<number>();
  for (let qi = 0; qi < queue.length; qi++) {
    if (used.has(qi)) continue;
    const { p, at } = queue[qi]!;
    const lvA = levelOf(xpOf(p.id));
    // 15% 遇到同時在排隊的另一位玩家（真人對戰），8% 開私人房和機器人練習，其餘和補位機器人打
    let opp: Player | null = null;
    if (chance(0.15)) {
      const j = queue.findIndex((q, k) => k > qi && !used.has(k) && q.p.id !== p.id && q.at - at < 15 * 60_000);
      if (j > 0) {
        opp = queue[j]!.p;
        used.add(j);
      }
    }
    const priv = !opp && chance(0.08);
    const meWpm = wpmOf(p);
    const oppSeat = opp
      ? { wpm: wpmOf(opp), weapon: pick(weaponsOf(opp.id)), level: levelOf(xpOf(opp.id)) }
      : { wpm: Math.max(15, Math.round(meWpm * between(0.75, 1.15))), weapon: pick<WeaponId>(['wand', 'fire', 'frost', 'thunder', 'vine']), level: Math.max(1, lvA + Math.round(between(-2, 2))) };
    const { record, events } = runDuel(at, [{ wpm: meWpm, weapon: pick(weaponsOf(p.id)), level: lvA }, oppSeat]);
    const rec = asHumans(record, [p, opp]);
    const userIds: Record<string, number> = { [rec.players[0]!.pid]: p.id };
    if (opp) userIds[rec.players[1]!.pid] = opp.id;
    sink.write({ record: rec, events, userIds, private: priv });
    users.touch(p.id, Date.parse(rec.at));
    p.played++;
    if (opp) {
      users.touch(opp.id, Date.parse(rec.at));
      opp.played++;
      pvp++;
    }
    matches++;
    maybeBuy(p, Date.parse(rec.at) + 30_000);
    if (opp) maybeBuy(opp, Date.parse(rec.at) + 30_000);
  }
  process.stdout.write(`\rseed-demo: 第 ${day + 1}/${DAYS} 天，累計 ${matches} 場`);
}
process.stdout.write('\n');

// ---------- 信箱：GM 的系統信（附 300 金幣）、玩家回報與 GM 回覆 ----------
const giftAt = start + 3 * DAY;
const gift = mail.broadcast(
  gm.id,
  { title: 'Welcome gift', text: 'Thanks for playing TypeWizard! Here are 300 coins.', i18n: {} },
  { coins: 300, gems: 0, items: [] },
  { startsAt: iso(giftAt), expiresAt: iso(giftAt + 30 * DAY), eligibleBefore: null },
  iso(giftAt),
);
const giftMsg = Number((db.prepare('SELECT id FROM mail_messages WHERE thread_id = ?').get(gift) as { id: number }).id);
for (const p of players) if (p.lastDay >= 3 && chance(0.7)) mail.claim(p.id, giftMsg, iso(Math.max(giftAt, start + p.lastDay * DAY) + 3_600_000));

const meta = { version: null, userAgent: 'Mozilla/5.0 (demo)', ipHash: null };
const reports: [string, string][] = [
  ['bug', 'The shield sound plays twice on my phone.'],
  ['balance', 'Vine feels weaker than the other staffs.'],
  ['idea', 'Could we have a practice mode with longer words?'],
  ['bug', 'My match result screen froze once.'],
  ['other', 'Love the game, thanks!'],
];
reports.forEach(([cat, text], i) => {
  const p = players[(i * 7) % players.length]!;
  const at = start + (4 + i * 2) * DAY;
  const thread = mail.create(p.id, cat as 'bug', text, meta, iso(at));
  if (i < 3) mail.reply(thread, 'gm', 'Thanks for the report, we are looking into it.', meta, 'answered', iso(at + 6 * 3_600_000), NO_ATTACHMENTS, gm.id);
  if (i === 0) mail.setStatus(thread, 'closed', iso(at + DAY), gm.id);
});
// 一位玩家被封鎖 3 天（GM 稽核紀錄）
const banned = players[players.length - 1]!;
mail.ban(gm.id, banned.id, iso(end + 3 * DAY), 3, iso(end - DAY));

// ---------- 造訪紀錄：進站 → 載入完成 → 點開場 → 按開始 ----------
inTransaction(db, () => {
  const steps = ['land', 'ready', 'enter', 'start'] as const;
  const keep = [1, 0.75, 0.62, 0.55];
  const browsers = players.map((p) => ({ hash: p.browser, day: p.joinDay, player: true }));
  // 只逛不玩的瀏覽器
  for (let i = 0; i < PLAYERS * 1.6; i++) browsers.push({ hash: `demo-visitor-${i}`, day: Math.floor(rnd() * DAYS), player: false });
  for (const b of browsers) {
    const at = start + b.day * DAY + between(8, 23) * 3_600_000;
    steps.forEach((kind, k) => {
      if (!b.player && !chance(keep[k]!)) return;
      if (!b.player && k > 0 && !chance(0.9)) return;
      visits.insert({ kind, clientHash: b.hash, isNew: 1, ref: k === 0 ? pick([null, 'google.com', 'reddit.com', 'ptt.cc']) : null, host: null, path: '/', touch: chance(0.3) ? 1 : 0, version: 'demo', ms: k === 1 ? Math.round(between(800, 4000)) : null }, at + k * 5_000, 'en');
    });
  }
});

// GM 的登入：替 GM_demo 建一個 session，印出可以貼到瀏覽器 console 的 cookie（GM 需是正式帳號，示範環境沒有 OAuth）
const gmSession = sessions.create(gm.id, null, null, 'Mozilla/5.0 (demo GM)', Date.now());

const count = (t: string) => Number((db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n);
console.log(`seed-demo: ${file}`);
console.log(`  users ${count('users')}，matches ${count('matches')}（真人對戰 ${pvp}），match_players ${count('match_players')}，coin_ledger ${count('coin_ledger')}，user_items ${count('user_items')}，mail_threads ${count('mail_threads')}，visit_events ${count('visit_events')}`);
console.log(`  GM 帳號：users.id = ${gm.id}（GM_demo）。以 GM 身分看後台：`);
console.log(`    1. 用 ADMIN_USER_IDS=${gm.id} npm run dev 啟動`);
console.log(`    2. 在 http://localhost:5173 開瀏覽器的 console，貼上：`);
console.log(`       document.cookie = "tw_session=${gmSession.token}; path=/"; location.reload();`);
db.close();
renameSync(partial, file);
