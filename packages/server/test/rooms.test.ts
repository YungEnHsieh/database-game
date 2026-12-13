/**
 * v2.19 private rooms, custom word lists and practice (spec v2.19 §5): the RoomDirectory on a
 * fake clock with fake connections, the WebSocket messages end to end (no accounts), the
 * private match rows in an in-memory database, the island spacing for 12-letter names.
 * Never touches a database file. Run with: npm test
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import {
  MODES,
  NO_COSMETICS,
  ROOM_CODE_ALPHABET,
  ROOM_EMPTY_MS,
  ROOM_IDLE_MS,
  ROOM_MEMBERS_MAX,
  ROOM_WORDS_MAX,
  ROOM_WORDS_MIN,
  ISLAND_RADIUS,
  TICK_MS,
  WEAPON_IDS,
  WORLD_H,
  WORLD_W,
  clampBotWpm,
  isValidWord,
  normalizeRoomCode,
  parseWordList,
  type Cosmetics,
  type LobbyRoomState,
  type MatchRecord,
  type RoomState,
  type S2C,
} from '@typewizard/shared';
import { Matchmaker, type QueueClient } from '../src/Matchmaker.js';
import { Room } from '../src/Room.js';
import { RoomDirectory, type MemberInit } from '../src/Rooms.js';
import { openDb } from '../src/db/open.js';
import { ProgressionQueries } from '../src/db/progression.js';
import { coinMismatches, readMatches, xpMismatches } from '../src/db/read.js';
import { SqliteSink } from '../src/db/store.js';
import { BODY_RX, EDGE_GAP, PLATE_BOTTOM, bodiesClear, generateIslands, labelsClear, plateHalfW } from '../src/islands.js';
import { loadWordLists } from '../src/words.js';
import { attachWebSocket } from '../src/ws.js';

const lists = loadWordLists();
const words = lists.std;
// ------------------------------------------------------------ fakes

class Fake implements QueueClient {
  msgs: S2C[] = [];
  room: Room | null = null;
  pid: string | null = null;
  meta: { clientId: string | null; userAgent: string | null; userId: number | null; level: number };
  constructor(userId: number | null = null) {
    this.meta = { clientId: null, userAgent: 'rooms-test', userId, level: 1 };
  }
  send(m: S2C): void {
    this.msgs.push(m);
  }
  onRoomClosed(): void {
    this.room = null;
    this.pid = null;
  }
  onMatched(room: Room, pid: string): void {
    this.room = room;
    this.pid = pid;
  }
  /** Latest roomState. */
  get state(): LobbyRoomState | null {
    for (let i = this.msgs.length - 1; i >= 0; i--) {
      const m = this.msgs[i]!;
      if (m.t === 'roomState') return m.room;
    }
    return null;
  }
  /** v2.33: an error carries a code and never text. */
  textlessErrors(): boolean {
    return this.msgs.every((m) => m.t !== 'error' || (m.code !== undefined && m.message === undefined));
  }
  errors(): string[] {
    return this.msgs.filter((m): m is Extract<S2C, { t: 'error' }> => m.t === 'error').map((m) => m.code ?? '');
  }
  lastError(): string | undefined {
    return this.errors().at(-1);
  }
  welcomes(): Extract<S2C, { t: 'welcome' }>[] {
    return this.msgs.filter((m): m is Extract<S2C, { t: 'welcome' }> => m.t === 'welcome');
  }
  clear(): void {
    this.msgs = [];
  }
}

const who = (nick: string, level = 1): MemberInit => ({ nick, weapon: 'wand', level, cosmetics: NO_COSMETICS });
const T0 = 10_000_000;

/** Ticks the directory (and its matches) until `done` or `maxMs` passed; returns the new now. */
function run(dir: RoomDirectory, now: number, maxMs: number, done: () => boolean = () => false): number {
  const end = now + maxMs;
  while (now < end && !done()) {
    now += TICK_MS;
    dir.tick(now);
  }
  return now;
}

/** Plays the room's running match to its close (every human ready; the bots win or the clock runs out). */
function playOut(dir: RoomDirectory, code: string, now: number, ...humans: Fake[]): number {
  const r = dir.get(code)!;
  const game = r.game!;
  for (const h of humans) if (h.pid && h.room === game) game.handleReady(h.pid, now);
  now = run(dir, now, MODES[r.settings.mode].durationMs + 60_000, () => r.game === null);
  assert(r.game === null, `the match of ${code} should have closed`);
  return now;
}

// ------------------------------------------------------------ 1–4 directory

function testCreateJoinLeave(): void {
  const dir = new RoomDirectory(lists, { realtime: false });
  const host = new Fake();
  const r = dir.create(host, who('Wen'), {}, T0)!;
  const st = host.state!;
  assert(r && new RegExp(`^[${ROOM_CODE_ALPHABET}]{5}$`).test(st.code), `code is 5 letters of the alphabet (${st.code})`);
  assert(!/[ILOQ]/.test(ROOM_CODE_ALPHABET) && ROOM_CODE_ALPHABET.length === 22, 'alphabet without I L O Q');
  assert(st.members.length === 1 && st.members[0]!.id === st.youId && st.members[0]!.host, 'roomState.youId is the host');
  assert(st.status === 'waiting' && !st.canStart && JSON.stringify(st.startBlock) === '{"code":"need","n":1}', `alone in a duel: cannot start (${JSON.stringify(st.startBlock)})`);
  const codes = new Set<string>();
  for (let i = 0; i < 4; i++) {
    const f = new Fake();
    codes.add(dir.create(f, who(`X${i}`), {}, T0)!.code);
  }
  assert(codes.size === 4 && !codes.has(st.code), 'every room gets its own code');

  // 2. joining
  const guest = new Fake();
  assert(dir.join(guest, st.code.toLowerCase(), who('Ming'), T0 + 1), 'a lower-case code joins');
  assert(guest.state!.members.length === 2 && host.state!.members.length === 2, 'both see two members');
  assert(guest.state!.youId !== host.state!.youId && !guest.state!.members.find((m) => m.id === guest.state!.youId)!.host, 'the guest is not host');
  // docs/SPEC-room-ready.md: the guest has to press 準備 first
  assert(!host.state!.canStart && JSON.stringify(host.state!.startBlock) === '{"code":"not_ready","n":1}', `two humans, guest not ready: not_ready 1 (${JSON.stringify(host.state!.startBlock)})`);
  assert(guest.state!.members.find((m) => m.id === guest.state!.youId)!.ready === false && host.state!.members.find((m) => m.host)!.ready === undefined, 'the guest carries ready: false; the host none');
  dir.setReady(guest, true, T0 + 1);
  assert(host.state!.canStart && host.state!.startBlock === undefined, 'two humans in a duel, guest ready: canStart');
  dir.setReady(guest, false, T0 + 1);
  assert(!host.state!.canStart && host.state!.startBlock?.code === 'not_ready', 'guest not ready again (docs/SPEC-room-spectate.md §1.9: leaving the room page sends this): not_ready');
  dir.setReady(guest, 'yes', T0 + 1);
  assert(!host.state!.canStart, 'a non-boolean ready is ignored');
  dir.setReady(guest, true, T0 + 1);
  const nobody = new Fake();
  assert(!dir.join(nobody, 'ZZZZZ', who('N'), T0) && nobody.lastError() === 'room_not_found', 'unknown code → room_not_found');
  assert(!dir.join(nobody, 'AB', who('N'), T0) && nobody.lastError() === 'room_not_found', 'malformed code → room_not_found');
  const third = new Fake();
  assert(dir.join(third, st.code, who('Third'), T0) && third.state!.members.find((m) => m.id === third.state!.youId)!.spectator === true, 'docs/SPEC-room-spectate.md: a third human in a duel → spectator');
  dir.leave(third, T0);
  const solo = new Fake();
  const practice = dir.create(solo, who('Solo'), { practice: true, settings: { botWpm: 30 } }, T0)!;
  assert(practice.practice && practice.status === 'playing', 'a practice room starts at once');
  assert(!dir.join(nobody, practice.code, who('N'), T0) && nobody.lastError() === 'room_not_found', 'a practice code → room_not_found');

  // 3. the host leaves → the earliest member takes over; everyone gone → 60 s → deleted
  const late = new Fake();
  dir.setSettings(host, { mode: 'ffa' }, T0 + 2);
  assert(dir.join(late, st.code, who('Late'), T0 + 3), 'a third joins once the room is FFA');
  guest.clear();
  dir.leave(host, T0 + 4);
  const g = guest.state!;
  assert(g.members.length === 2 && g.members.find((m) => m.host)!.id === g.youId, 'host left → the earliest member (Ming) is host, broadcast');
  assert(late.state!.members.find((m) => m.host)!.nick === 'Ming', 'the others see the new host');
  dir.leave(guest, T0 + 5);
  assert(late.state!.members[0]!.host && late.state!.members[0]!.nick === 'Late', 'and again');
  dir.leave(late, T0 + 6);
  dir.tick(T0 + 6 + ROOM_EMPTY_MS - 1000);
  assert(dir.get(st.code), 'empty room still there before 60 s');
  dir.tick(T0 + 6 + ROOM_EMPTY_MS);
  assert(!dir.get(st.code), 'empty room deleted after 60 s');

  // idle 2 h (somebody in it, nobody doing anything) → deleted, the member is told
  const idler = new Fake();
  const idle = dir.create(idler, who('Idle'), {}, T0 + 10)!;
  dir.tick(T0 + 10 + ROOM_IDLE_MS - 1000);
  assert(dir.get(idle.code), 'idle room kept before 2 h');
  dir.tick(T0 + 10 + ROOM_IDLE_MS);
  assert(!dir.get(idle.code) && idler.lastError() === 'room_not_found' && dir.roomOf(idler) === null, 'idle 2 h → deleted, member told');
  // a client in one room that creates another leaves the first
  const a = new Fake();
  const b = new Fake();
  const ra = dir.create(a, who('A'), {}, T0)!;
  dir.join(b, ra.code, who('B'), T0);
  const rb = dir.create(b, who('B'), {}, T0 + 1)!;
  assert(dir.roomOf(b) === rb && ra.members.size === 1, 'createRoom leaves the old room');
  // createRoom rate limit: 5 a minute per connection
  const spam = new Fake();
  for (let i = 0; i < 5; i++) dir.create(spam, who('S'), {}, T0 + 100 + i);
  assert(spam.errors().length === 0, '5 creates in a minute are fine');
  assert(dir.create(spam, who('S'), {}, T0 + 200) === null && spam.lastError() === 'room_rate_limited', 'the 6th within a minute is refused');
  assert(dir.create(spam, who('S'), {}, T0 + 100 + 60_001) !== null, 'a minute later it works again');
  dir.closeAll();
}

function testSettings(): void {
  const dir = new RoomDirectory(lists, { realtime: false });
  const host = new Fake();
  const guest = new Fake();
  const r = dir.create(host, who('Wen', 7), {}, T0)!;
  dir.join(guest, r.code, who('Ming'), T0);
  guest.clear();
  dir.setSettings(guest, { botWpm: 80 }, T0);
  assert(guest.lastError() === 'room_not_host' && r.settings.botWpm === 45, 'non-host settings → room_not_host, unchanged');
  dir.bot(guest, { add: true }, T0);
  assert(guest.lastError() === 'room_not_host' && r.bots.length === 0, 'non-host bot → room_not_host');
  dir.start(guest, T0);
  assert(guest.lastError() === 'room_not_host' && r.status === 'waiting', 'non-host start → room_not_host');
  assert([clampBotWpm(150), clampBotWpm(7), clampBotWpm(57), clampBotWpm(62.6), clampBotWpm('x')].join() === '100,20,55,65,45', 'clampBotWpm');

  dir.setSettings(host, { mode: 'ffa', unknown: 1 }, T0);
  dir.bot(host, { add: true }, T0);
  const botId = r.bots[0]!.id;
  assert(r.bots[0]!.level === 7, 'a bot takes the host level');
  dir.setSettings(host, { botWpm: 150 }, T0);
  let st = guest.state!;
  assert(st.settings.botWpm === 100 && st.members.find((m) => m.isBot)!.wpm === 100, 'botWpm clamped to 100 and every bot follows');
  dir.setSettings(host, { botWpm: 7 }, T0);
  assert(guest.state!.members.find((m) => m.isBot)!.wpm === 20, 'botWpm clamped to 20');
  st = guest.state!;
  assert(!st.canStart && st.startBlock?.code === 'not_ready' && st.members.length === 3, 'FFA with 3 (2 humans + bot), guest not ready: not_ready');
  dir.setReady(guest, true, T0);
  st = guest.state!;
  assert(st.canStart && st.members.length === 3, 'FFA with 3 (2 humans + bot), guest ready: canStart');
  dir.setSettings(host, { mode: 'duel' }, T0);
  st = guest.state!;
  assert(st.canStart && st.members.length === 2 && r.bots.length === 0, `docs/SPEC-room-spectate.md: back to duel with 3 → the bot goes, the battle seats fit the mode (${JSON.stringify(st.startBlock)})`);
  dir.setReady(guest, false, T0);
  dir.start(host, T0);
  assert(host.lastError() === 'room_cant_start' && r.status === 'waiting', 'startRoom re-checks → room_cant_start');
  dir.setReady(guest, true, T0);
  dir.bot(host, { add: true }, T0);
  assert(host.lastError() === 'room_full' && r.bots.length === 0, 'no bot past maxPlayers');
  assert(host.textlessErrors() && guest.textlessErrors() && host.errors().length > 0, 'v2.33: room errors carry a code and no message text');
  dir.bot(host, { add: false, id: botId }, T0);
  assert(r.bots.length === 0 && guest.state!.canStart, 'bot removed → duel can start');
  // bot weapon: WEAPON_IDS or 'random' only; every bot follows
  assert(host.state!.settings.botWeapon === 'random', 'botWeapon defaults to random');
  dir.setSettings(host, { mode: 'ffa' }, T0);
  dir.bot(host, { add: true }, T0);
  dir.setSettings(host, { botWeapon: 'frost' }, T0);
  assert(host.state!.settings.botWeapon === 'frost' && host.state!.members.filter((m) => m.isBot).every((m) => m.weapon === 'frost'), 'botWeapon frost → the bot shows frost');
  dir.setSettings(host, { botWeapon: 'laser' }, T0);
  dir.setSettings(host, { botWeapon: 3 }, T0);
  assert(host.state!.settings.botWeapon === 'frost', 'unknown botWeapon ignored');
  dir.setSettings(host, { botWeapon: 'random' }, T0);
  assert(host.state!.settings.botWeapon === 'random' && (WEAPON_IDS as readonly string[]).includes(host.state!.members.find((m) => m.isBot)!.weapon), 'random: the bot shows its drawn weapon');
  // v2.22: each bot can have its own weapon; a pick survives the random redraw and a change of the room's setting clears it
  dir.bot(host, { add: true }, T0);
  const [b1, b2] = r.bots;
  dir.bot(host, { id: b1!.id, weapon: 'fire' }, T0);
  dir.bot(host, { id: b2!.id, weapon: 'laser' }, T0);
  assert(r.bots[0]!.weapon === 'fire' && r.bots[0]!.picked === true, 'a bot takes its own weapon');
  assert(r.bots[1]!.picked !== true, 'an unknown weapon is ignored');
  dir.bot(guest, { id: b1!.id, weapon: 'frost' }, T0);
  assert(r.bots[0]!.weapon === 'fire', 'only the host picks a bot weapon');
  dir.setSettings(host, { botWeapon: 'wand' }, T0);
  assert(r.bots.every((b) => b.weapon === 'wand' && !b.picked), 'changing the room bot weapon makes every bot follow again');
  dir.bot(host, { id: b1!.id, weapon: 'frost' }, T0);
  dir.setSettings(host, { botWeapon: 'random' }, T0);
  assert(!r.bots[0]!.picked, 'a settings change resets the picks too');
  dir.bot(host, { add: false, id: r.bots[1]!.id }, T0);
  dir.bot(host, { add: false, id: r.bots[0]!.id }, T0);
  dir.bot(host, { add: true }, T0);
  dir.bot(host, { add: false, id: r.bots[0]!.id }, T0);
  dir.setSettings(host, { mode: 'duel' }, T0);
  // weapons
  dir.setWeapon(guest, 'fire', T0);
  assert(guest.state!.members.find((m) => m.nick === 'Ming')!.weapon === 'fire', 'roomWeapon is broadcast');
  // word lists
  const customOf = (x: LobbyRoomState) => (x.settings.words.kind === 'custom' ? x.settings.words.words : null);
  dir.setSettings(host, { words: { kind: 'custom', words: 'ax be cat dog egg fig gum hat ink jam'.split(' ') } }, T0);
  st = host.state!;
  assert(customOf(st)?.length === 10 && st.wordCount === 10 && !st.canStart && JSON.stringify(st.startBlock) === '{"code":"words_min","min":22,"have":10}', `short list blocks start (${JSON.stringify(st.startBlock)})`);
  dir.setSettings(host, { words: 42 }, T0);
  assert(host.lastError() === 'room_words', 'a pick that is not an object → room_words');
  // v2.23: a bad pick is refused and the list stays as it was
  for (const bad of [null, 'ax be', ['ax'], { kind: 'tier', from: -1, to: 2 }, { kind: 'tier', from: 3, to: 9 }, { kind: 'v7000', from: 0, to: 1 }, { kind: 'tier', from: 5, to: 2 }, { kind: 'v7000', from: 1, to: 7 }, { kind: 'custom', words: 'ax' }, { kind: 'custom', words: [1, 2] }, { kind: 'nope' }]) {
    host.clear();
    dir.setSettings(host, { words: bad }, T0);
    assert(host.lastError() === 'room_words' && customOf(host.state!)?.length === 10, `bad pick ${JSON.stringify(bad)} → room_words, list unchanged`);
  }
  dir.setSettings(host, { words: { kind: 'tier', from: 2, to: 5 } }, T0);
  const t25 = new Set(lists.tiers.slice(1, 5).flat());
  assert(host.state!.settings.words.kind === 'tier' && host.state!.wordCount === t25.size && host.state!.canStart, `tier 2–5: wordCount = the union (${t25.size})`);
  dir.setSettings(host, { words: { kind: 'v7000', from: 1, to: 1 } }, T0);
  if (lists.v7000) assert(host.state!.wordCount === lists.v7000[0]!.length, '7000 L1: wordCount = the level file');
  else assert(host.lastError() === 'room_words' && host.state!.settings.words.kind === 'tier', '7000 words not installed → room_words');
  // 8 KB: words after the first 8192 characters are not read
  const filler = Array.from({ length: 800 }, (_, i) => `w${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`).join(' ');
  const text = `${'a'.repeat(0)}${filler}`.padEnd(8190, ' ') + ' zebrazebra';
  dir.setSettings(host, { words: { kind: 'custom', words: text.split(' ') } }, T0);
  assert(!r.words!.includes('zebrazebra') && r.words!.length <= ROOM_WORDS_MAX, 'the server cuts the text at 8 KB (and keeps ≤ 500 words)');
  dir.setSettings(host, { words: { kind: 'std' } }, T0);
  assert(host.state!.settings.words.kind === 'std' && host.state!.wordCount === words.length, 'std → the standard list');
  dir.closeAll();
}

// ------------------------------------------------------------ 5 parseWordList

/** v2.34.7 §3: each human sees only their own weapon (and the bots'); the others' picks show at the start. */
function testHiddenWeapons(): void {
  const dir = new RoomDirectory(lists, { realtime: false });
  const a = new Fake();
  const b = new Fake();
  const r = dir.create(a, { ...who('A'), weapon: 'fire' }, {}, T0)!;
  dir.join(b, r.code, { ...who('B'), weapon: 'frost' }, T0);
  dir.setSettings(a, { mode: 'ffa' }, T0);
  dir.bot(a, { add: true }, T0);
  const shown = (f: Fake) => Object.fromEntries(f.state!.members.map((m) => [m.isBot ? 'bot' : m.nick, m.weapon]));
  const sa = shown(a);
  const sb = shown(b);
  assert(a.state!.members.length === 3 && sa.A === 'fire' && sa.bot !== undefined && !('weapon' in a.state!.members.find((m) => m.nick === 'B')!), `A sees its own and the bot's weapon, not B's (${JSON.stringify(sa)})`);
  assert(sb.B === 'frost' && sb.bot === sa.bot && !('weapon' in b.state!.members.find((m) => m.nick === 'A')!), `B sees its own and the bot's weapon, not A's (${JSON.stringify(sb)})`);
}

function testParseWordList(): void {
  const r = parseWordList('Apple, banana;cherry\n\tdate、eggs，fig  apple APPLE hello-world 123 supercalifragilistic a ox twelveletters abcdefghijkl', 'duel');
  assert(r.words.join() === 'apple,banana,cherry,date,eggs,fig,a,ox,twelveletters,abcdefghijkl', `split / lower-case / dedupe / order (${r.words.join()})`);
  assert(r.ignored.join() === 'hello-world,123,supercalifragilistic' && r.ignoredCount === 3, `ignored listed (${r.ignored.join()})`);
  assert(r.minLen === 1 && r.maxLen === 13, '1 and 13 letters are valid');
  const edge = parseWordList('ab abcdefghijklmn x abcdefghijklmno', 'duel');
  assert(edge.words.join() === 'ab,abcdefghijklmn,x' && edge.ignored.join() === 'abcdefghijklmno', 'docs/SPEC-first-match-teaches.md: 1 and 14 letters in, 15 out');
  assert(!r.ok && r.min === 22 && ROOM_WORDS_MIN('duel') === 22 && ROOM_WORDS_MIN('ffa') === 40, 'min words: duel 22, FFA 40');
  const many = parseWordList(Array.from({ length: 7 }, (_, i) => `bad${i}`).join(' '), 'duel');
  assert(many.ignored.length === 5 && many.ignoredCount === 7, 'at most 5 ignored pieces listed');
  const twentyTwo = Array.from({ length: 22 }, (_, i) => `word${String.fromCharCode(97 + i)}`).join(' ');
  assert(parseWordList(twentyTwo, 'duel').ok && !parseWordList(twentyTwo, 'ffa').ok, '22 words: enough for a duel, not FFA');
  const letters = (n: number) => Array.from({ length: n }, (_, i) => String.fromCharCode(97 + (i % 26)) + String.fromCharCode(97 + Math.floor(i / 26) % 26) + String.fromCharCode(97 + Math.floor(i / 676)));
  const big = parseWordList(letters(600).join(' '), 'ffa');
  assert(big.words.length === ROOM_WORDS_MAX && big.tooMany && big.ok, 'more than 500 → the first 500');
  assert(parseWordList('x'.repeat(9000), 'duel').cut, 'text over 8 KB is cut');
  assert(parseWordList('', 'duel').words.length === 0 && parseWordList('   ,,, ', 'duel').ignoredCount === 0, 'empty text: nothing, nothing ignored');
  // v2.23: isValidWord is 2–14 like parseWordList; docs/SPEC-first-match-teaches.md §1.3: 1–14
  assert(words.every(isValidWord) && words.length > 2000, `standard list: ${words.length} words, all isValidWord`);
  assert(isValidWord('ox') && isValidWord('a') && isValidWord('abcdefghijklmn') && !isValidWord('') && !isValidWord('abcdefghijklmno') && !isValidWord('Ox') && !isValidWord('A'), 'isValidWord 1–14, lower case');
  assert(normalizeRoomCode(' krake ') === 'KRAKE' && normalizeRoomCode('KRAKI') === null && normalizeRoomCode('KRAK') === null, 'normalizeRoomCode');
}

// ------------------------------------------------------------ 6–8 matches

const CUSTOM = 'ax be ox cat dog emu fox gnu hen ibex jay koala lynx mole newt orca puma quail raven seal toad urchin viper wombat yak zebu bison crab deer abcdefghijkl eel elk gull hare kiwi lark mink moth owl wren'.split(' ');

function testMatches(): void {
  const dir = new RoomDirectory(lists, { realtime: false });
  const host = new Fake();
  const guest = new Fake();
  const r = dir.create(host, who('Wen'), { settings: { mode: 'ffa', botWpm: 55, botWeapon: 'fire', words: { kind: 'custom', words: CUSTOM } } }, T0)!;
  dir.join(guest, r.code, who('Ming'), T0);
  dir.bot(host, { add: true }, T0);
  dir.bot(host, { add: true }, T0);
  const botNames = r.bots.map((b) => b.nick);
  let now = T0 + 1000;
  dir.start(host, now);
  assert(host.lastError() === 'room_cant_start' && r.status === 'waiting', 'docs/SPEC-room-ready.md: the guest is not ready → room_cant_start');
  dir.setReady(guest, true, now);
  dir.start(host, now);
  assert(r.status === 'playing' && r.game && host.room === r.game && guest.room === r.game, 'start: both seated in one Room');
  const game = r.game!;
  const w = host.welcomes().at(-1)!;
  const bots = w.state.players.filter((p) => p.isBot);
  assert(bots.length === 2 && w.state.players.length === 4, 'welcome already has both bots');
  assert(bots.map((p) => p.nick).sort().join() === [...botNames].sort().join(), 'bots keep the names shown in the room');
  assert(bots.every((p) => game.getBot(p.id)?.wpm === 55), 'bots type at the room speed');
  assert(bots.every((p) => p.weapon === 'fire'), 'botWeapon fire: every bot of the match has the fire staff');
  assert(game.islands.every((i) => CUSTOM.includes(i.name)) && w.state.islands.length === MODES.ffa.islands, 'every island name is from the custom list');
  // v2.24: every island also carries its next name; names and next names are all different at the start.
  const atStart = game.islands.flatMap((i) => [i.name, i.nextName]);
  assert(game.islands.every((i) => i.name !== i.nextName && CUSTOM.includes(i.nextName)) && new Set(atStart).size === atStart.length, 'v2.24: names and next names all distinct at the start');
  assert(w.state.islands.every((i) => i.nextName === game.islands[i.id]!.nextName), 'v2.24: the welcome carries nextName');
  assert(host.state!.status === 'playing' && !host.state!.canStart, 'roomState playing after start');

  // 7. joining mid-match: a spectator (docs/SPEC-room-spectate.md), not in the match
  const late = new Fake();
  assert(dir.join(late, r.code, who('Late'), now) && late.state!.status === 'playing' && late.room === null, 'mid-match join: in the room, not in the match');
  assert(late.welcomes()[0]?.spectator === true && late.state!.members.find((m) => m.nick === 'Late')!.spectator === true, 'mid-match join: a spectator, watching');
  // every rename of the whole match stays inside the custom list
  const renamed: string[] = [];
  // v2.24: a rename takes the announced next name and announces a new one that nothing else on the map uses.
  const announced = new Map(game.islands.map((i) => [i.id, i.nextName]));
  const badRenames: string[] = [];
  game.onEvent = (m) => {
    if (m.t !== 'rename') return;
    renamed.push(m.name, m.nextName);
    const isl = game.islands[m.islandId]!;
    const inUse = game.islands.flatMap((i) => [i.name, ...i.graceNames.filter((g) => m.at < g.until).map((g) => g.name), ...(i === isl ? [] : [i.nextName])]);
    if (m.name !== announced.get(m.islandId) || isl.name !== m.name || isl.nextName !== m.nextName || inUse.includes(m.nextName)) badRenames.push(`${m.name}/${m.nextName}`);
    announced.set(m.islandId, m.nextName);
  };
  now = playOut(dir, r.code, now, host, guest);
  assert(renamed.length > 0 && renamed.every((n) => CUSTOM.includes(n)), `renames only from the custom list (${renamed.length / 2} renames)`);
  assert(badRenames.length === 0, `v2.24: each rename takes the announced nextName and draws an unused one (${badRenames.slice(0, 3).join(', ')})`);
  assert(host.state!.status === 'waiting' && r.game === null && host.room === null, 'match closed → roomState waiting, game null');
  assert(late.state!.status === 'waiting', 'the late joiner sees waiting too');
  // docs/SPEC-room-ready.md: a match resets everyone's 準備
  assert(late.state!.startBlock?.code === 'not_ready' && late.state!.startBlock.n === 1 && late.state!.members.every((m) => !m.ready), `after the match nobody is ready (${JSON.stringify(late.state!.startBlock)})`);
  dir.setSeat(late, true, now); // a free FFA battle seat
  dir.setReady(guest, true, now);
  dir.setReady(late, true, now);
  assert(late.state!.canStart, 'both ready again: canStart');
  // again, same room — the late joiner plays this time
  host.clear();
  late.clear();
  dir.start(host, now);
  assert(r.status === 'playing', 'second match started');
  dir.setReady(guest, false, now);
  assert(late.state!.members.find((m) => m.nick === 'Ming')!.ready === true, 'roomReady during a match does nothing');
  const w2 = late.welcomes()[0];
  assert(w2 && w2.state.players.length === 5 && w2.state.players.some((p) => p.nick === 'Late'), 'second match: the late joiner is in its welcome');
  now = playOut(dir, r.code, now, host, guest, late);
  assert(r.status === 'waiting', 'second match closed too');
  dir.closeAll();
}

function testPractice(): void {
  const dir = new RoomDirectory(lists, { realtime: false });
  const me = new Fake();
  const r = dir.create(me, who('Solo'), { practice: true, settings: { botWpm: 30, botWeapon: 'frost', mode: 'ffa' } }, T0)!;
  const w = me.welcomes()[0];
  assert(w, 'practice: welcome right after createRoom');
  const bots = w.state.players.filter((p) => p.isBot);
  assert(w.state.mode === 'duel' && w.state.players.length === 2 && bots.length === 1, 'practice is me vs one bot (duel)');
  assert(r.game!.getBot(bots[0]!.id)!.wpm === 30, 'the bot types at the chosen 30 WPM');
  assert(bots[0]!.weapon === 'frost', 'the practice bot has the chosen weapon (frost)');
  assert(me.state!.practice, 'roomState.practice');
  let now = playOut(dir, r.code, T0, me);
  assert(me.state!.status === 'waiting', 'practice match over → waiting');
  me.clear();
  dir.start(me, now);
  assert(me.welcomes().length === 1 && r.status === 'playing', 'startRoom plays again');
  // leaving mid-match surrenders (SPEC-room-seat): the match settles at GO and closes, then the practice room goes
  dir.leave(me, now + 1000);
  assert(dir.get(r.code) && r.game, 'practice: the surrendered match first plays to GO');
  run(dir, now + 1000, 120_000, () => !dir.get(r.code));
  assert(!dir.get(r.code), 'practice room gone once its match closed');
  // a list too short for practice: the room waits and says why
  const me2 = new Fake();
  const r2 = dir.create(me2, who('Solo2'), { practice: true, settings: { words: { kind: 'custom', words: ['ax', 'be', 'cat'] } } }, T0)!;
  assert(r2.status === 'waiting' && me2.lastError() === 'room_cant_start' && me2.welcomes().length === 0, 'practice with 3 words does not start');
  dir.closeAll();
}

// ------------------------------------------------------------ 9 records

function testRecords(): void {
  const db = openDb(':memory:');
  const mkUser = () => Number((db.prepare("INSERT INTO users (kind, created_at, last_seen_at) VALUES ('guest', 'a', 'a') RETURNING id").get() as { id: number }).id);
  const uid = mkUser();
  const sink = new SqliteSink(db, { quiet: true });
  const pq = new ProgressionQueries(db);

  // one public match first (XP, coins, a WPM)
  let rec: MatchRecord | null = null;
  let now = T0;
  const pub = new Room('pub', 'duel', words, now, { sink, onRecord: (x) => (rec = x) });
  const pc = new Fake(uid);
  const [ppid] = pub.seat([{ client: pc, nick: 'Pub', weapon: 'wand' }], 1, now);
  pub.handleReady(ppid!, now);
  for (let i = 0; i < 40_000 && !rec; i++) pub.tick((now += TICK_MS));
  pub.close();
  const xp1 = Number((db.prepare('SELECT xp FROM users WHERE id = ?').get(uid) as { xp: number }).xp);
  const coins1 = Number((db.prepare('SELECT coins FROM users WHERE id = ?').get(uid) as { coins: number }).coins);
  const prof1 = pq.profile(uid, xp1);
  assert(prof1.totals.matches === 1 && xp1 > 0, 'public match counted, XP given');

  // then a private one with a custom list, through the directory's sink wrapper
  const dir = new RoomDirectory(lists, { realtime: false, sink });
  const me = new Fake(uid);
  const r = dir.create(me, who('Priv'), { practice: true, settings: { botWpm: 100, words: { kind: 'custom', words: CUSTOM } } }, now)!;
  now = playOut(dir, r.code, now, me);
  const end = me.msgs.find((m): m is Extract<S2C, { t: 'end' }> => m.t === 'end')!;
  assert(end && end.award === undefined, 'private match: end without award');
  const row = db.prepare('SELECT id, private, custom_words, word_list FROM matches WHERE id = ?').get(end.record.id) as { id: string; private: number; custom_words: number; word_list: string };
  assert(row && row.private === 1 && row.custom_words === 1 && row.word_list === 'custom', 'matches.private = 1, custom_words = 1, word_list custom');
  const mp = db.prepare('SELECT xp_gain, coin_gain FROM match_players WHERE match_id = ? AND human = 1').get(end.record.id) as { xp_gain: number; coin_gain: number };
  assert(mp.xp_gain === 0 && mp.coin_gain === 0, 'xp_gain = 0, coin_gain = 0');
  assert(Number((db.prepare('SELECT xp FROM users WHERE id = ?').get(uid) as { xp: number }).xp) === xp1, 'users.xp unchanged');
  assert(Number((db.prepare('SELECT coins FROM users WHERE id = ?').get(uid) as { coins: number }).coins) === coins1, 'users.coins unchanged');
  const prof2 = pq.profile(uid, xp1);
  assert(prof2.totals.matches === 1 && prof2.recent.length === 1 && pq.records(uid).matches === 1, 'ProgressionQueries: the private match is not counted');
  assert(readMatches(db).length === 1 && readMatches(db)[0]!.id !== end.record.id, 'readMatches: public only by default');
  assert(readMatches(db, { private: true }).map((m) => m.id).join() === end.record.id, 'readMatches {private: true}: the private one');
  // default list → custom_words 0
  me.clear();
  dir.setSettings(me, { words: { kind: 'std' } }, now);
  dir.start(me, now);
  now = playOut(dir, r.code, now, me);
  const end2 = me.msgs.find((m): m is Extract<S2C, { t: 'end' }> => m.t === 'end')!;
  const row2 = db.prepare('SELECT private, custom_words, word_list FROM matches WHERE id = ?').get(end2.record.id) as { private: number; custom_words: number; word_list: string };
  assert(row2.private === 1 && row2.custom_words === 0 && row2.word_list === 'std', 'standard list: custom_words = 0, word_list std');
  // v2.23: a room on tier 2–5 → 'tier:2-5'; a practice room starts on std; the public match was 'std'
  const fresh = new Fake(uid);
  const pr = dir.create(fresh, who('Fresh'), { practice: true, settings: { botWpm: 100 } }, now)!;
  assert(pr.settings.words.kind === 'std', 'practice defaults to the standard list');
  now = playOut(dir, pr.code, now, fresh);
  me.clear();
  dir.setSettings(me, { words: { kind: 'tier', from: 2, to: 5 } }, now);
  dir.start(me, now);
  now = playOut(dir, r.code, now, me);
  const end3 = me.msgs.find((m): m is Extract<S2C, { t: 'end' }> => m.t === 'end')!;
  const lists3 = db.prepare('SELECT word_list FROM matches ORDER BY ended_at, id').all().map((x) => x.word_list).join();
  assert(end3.record.wordList === 'tier:2-5' && lists3 === 'std,custom,std,std,tier:2-5', `matches.word_list in order: ${lists3}`);
  assert(readMatches(db, { private: true, wordList: 'tier:2-5' }).map((m) => m.id).join() === end3.record.id, 'MatchFilter.wordList');
  assert(readMatches(db)[0]!.wordList === 'std', 'the quick-match record reads back word_list std');
  assert(xpMismatches(db).length === 0 && coinMismatches(db).length === 0, 'db:rebuild invariants hold');
  dir.closeAll();
  db.close();
}

// ------------------------------------------------------------ 10 islands

function testIslands(): void {
  const long = Array.from({ length: 30 }, (_, i) => 'abcdefghijk' + String.fromCharCode(97 + (i % 26)) + (i >= 26 ? 'x' : '')).map((w) => w.slice(0, 12));
  assert(plateHalfW(9) === 115 && plateHalfW(12) === 148, 'plateHalfW: 9 → 115, 12 → 148');
  // v2.24: the plate now carries the next-name line (labelsClear and the bottom bound use this).
  assert(PLATE_BOTTOM === 203, 'PLATE_BOTTOM: 175 + 28 for the next-name line');
  let bad = 0;
  let touching = 0;
  let nearEdge = 0;
  // v2.20: a fixed-seed RNG (mulberry32) and no tolerance — the layout checks whole-unit positions.
  let seed = 2020;
  const rng = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let n = 0; n < 300; n++) {
    const isl = generateIslands(MODES.duel.islands, long, undefined, rng);
    for (let i = 0; i < isl.length; i++)
      for (let j = i + 1; j < isl.length; j++) {
        if (!labelsClear(isl[i]!, isl[j]!, plateHalfW(12))) bad++;
        if (!bodiesClear(isl[i]!, isl[j]!)) touching++;
      }
    for (const p of isl) if (Math.min(p.x, WORLD_W - p.x) - BODY_RX < EDGE_GAP) nearEdge++;
  }
  assert(bad === 0, `12-letter duel maps: no plate overlaps (${bad} overlapping pairs in 300 maps)`);
  // v2.22.2: the painted islands keep sky between them and beside the left / right edge.
  assert(touching === 0, `12-letter duel maps: island bodies keep their gap (${touching} pairs too close in 300 maps)`);
  assert(nearEdge === 0, `12-letter duel maps: island bodies clear the side edges (${nearEdge} islands too close in 300 maps)`);
  // v2.23: 14-letter names (the longest any list has), duel and FFA, 200 seeds each.
  const long14 = Array.from({ length: 40 }, (_, i) => `abcdefghijkl${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`);
  assert(plateHalfW(14) === 170 && long14.every((w) => w.length === 14), 'plateHalfW: 14 → 170');
  let bad14 = 0;
  for (let n = 0; n < 200; n++) {
    const isl = generateIslands(MODES.duel.islands, long14, undefined, rng);
    for (let i = 0; i < isl.length; i++) for (let j = i + 1; j < isl.length; j++) if (!labelsClear(isl[i]!, isl[j]!, plateHalfW(14))) bad14++;
  }
  assert(bad14 === 0, `14-letter duel maps: no plate overlaps (${bad14} overlapping pairs in 200 maps)`);
  // FFA (12 islands) already falls back to the crowded layout at 9 letters (plates may overlap there:
  // SPEC-v2.23 §7); at 14 it must still lay out: 12 islands on the map, centres ≥ 3.2 radii apart.
  let crowded = 0;
  for (let n = 0; n < 200; n++) {
    const isl = generateIslands(MODES.ffa.islands, long14, undefined, rng);
    if (isl.length !== MODES.ffa.islands || isl.some((p) => p.x - BODY_RX < 0 || p.x + BODY_RX > WORLD_W || p.y < 0 || p.y > WORLD_H)) crowded++;
    for (let i = 0; i < isl.length; i++) for (let j = i + 1; j < isl.length; j++) if (Math.hypot(isl[i]!.x - isl[j]!.x, isl[i]!.y - isl[j]!.y) < ISLAND_RADIUS * 3.2 - 1) crowded++;
  }
  assert(crowded === 0, `14-letter FFA maps: 12 islands on the map, centres apart (${crowded} problems in 200 maps)`);
}

// ------------------------------------------------------------ docs/SPEC-room-spectate.md §4

/** My own row in the latest roomState. */
const meIn = (f: Fake) => f.state!.members.find((m) => m.id === f.state!.youId)!;

/** §4.1: the third human in a duel spectates; the ninth human is refused. */
function testSpectatorSeats(): void {
  const dir = new RoomDirectory(lists, { realtime: false });
  const a = new Fake();
  const b = new Fake();
  const c = new Fake();
  const r = dir.create(a, who('A'), {}, T0)!;
  dir.join(b, r.code, who('B'), T0);
  dir.join(c, r.code, who('C'), T0);
  assert(meIn(a).spectator === undefined && meIn(b).spectator === undefined, 'host and the second human take the two battle seats');
  assert(meIn(c).spectator === true && meIn(c).ready === undefined, 'the third human is a spectator (no ready)');
  const more = Array.from({ length: 5 }, () => new Fake());
  for (const [i, f] of more.entries()) assert(dir.join(f, r.code, who(`S${i}`), T0), `human ${i + 4} joins`);
  assert(r.members.size === ROOM_MEMBERS_MAX && more.every((f) => meIn(f).spectator === true), '8 humans: 2 seated, 6 spectators');
  const ninth = new Fake();
  assert(!dir.join(ninth, r.code, who('N'), T0) && ninth.lastError() === 'room_full', 'the ninth human → room_full');
  dir.closeAll();
}

/** §4.2: sitting down and standing up. */
function testSeatChange(): void {
  const dir = new RoomDirectory(lists, { realtime: false });
  const a = new Fake();
  const b = new Fake();
  const c = new Fake();
  const r = dir.create(a, who('A'), {}, T0)!;
  dir.join(b, r.code, who('B'), T0);
  dir.join(c, r.code, who('C'), T0);
  dir.setSeat(c, true, T0);
  assert(meIn(c).spectator === true, 'battle seats full: roomSeat does nothing');
  dir.setReady(b, true, T0);
  dir.setSeat(b, false, T0);
  assert(meIn(b).spectator === true && !r.members.get(meIn(b).id)!.ready, 'B stands up: a spectator, ready reset');
  dir.setSeat(c, true, T0);
  assert(meIn(c).spectator === undefined && meIn(c).ready === false, 'C takes the free seat (not ready)');
  dir.setReady(c, true, T0);
  dir.setSeat(c, false, T0);
  dir.setSeat(c, true, T0);
  assert(meIn(c).ready === false, 'a seat change resets ready');
  dir.setSeat(c, 'yes', T0);
  assert(meIn(c).spectator === undefined, 'a non-boolean seat is ignored');
  dir.setReady(c, true, T0);
  dir.start(a, T0);
  assert(r.status === 'playing', 'started');
  dir.setSeat(b, true, T0);
  dir.setSeat(c, false, T0);
  assert(meIn(b).spectator === true && meIn(c).spectator === undefined, 'roomSeat during a match does nothing');
  dir.closeAll();
}

/** §4.3: what blocks START with spectators around. */
function testSpectatorStart(): void {
  const dir = new RoomDirectory(lists, { realtime: false });
  const a = new Fake();
  const b = new Fake();
  const c = new Fake();
  const r = dir.create(a, who('A'), {}, T0)!;
  dir.join(b, r.code, who('B'), T0);
  dir.join(c, r.code, who('C'), T0);
  assert(JSON.stringify(a.state!.startBlock) === '{"code":"not_ready","n":1}', `the seated guest not ready → not_ready 1 (${JSON.stringify(a.state!.startBlock)})`);
  dir.setReady(b, true, T0);
  assert(a.state!.canStart, 'the spectator does not have to be ready');
  dir.setSeat(a, false, T0);
  assert(JSON.stringify(a.state!.startBlock) === '{"code":"need","n":1}', 'host stands up → one battle seat short');
  dir.setSeat(c, true, T0);
  assert(JSON.stringify(a.state!.startBlock) === '{"code":"not_ready","n":1}', `host spectating: C sat down (not ready), B still ready (${JSON.stringify(a.state!.startBlock)})`);
  dir.setReady(b, true, T0);
  dir.setReady(c, true, T0);
  assert(a.state!.canStart, 'host spectating, both friends ready → can start');
  dir.start(a, T0);
  assert(r.status === 'playing' && b.room === r.game && c.room === r.game && a.room === null && a.welcomes()[0]?.spectator === true, 'the friends play, the host watches');
  // only bots in the battle seats
  const h = new Fake();
  const r2 = dir.create(h, who('H'), {}, T0)!;
  dir.setSeat(h, false, T0);
  dir.bot(h, { add: true }, T0);
  dir.bot(h, { add: true }, T0);
  assert(r2.bots.length === 2 && JSON.stringify(h.state!.startBlock) === '{"code":"no_human"}', `only bots seated → no_human (${JSON.stringify(h.state!.startBlock)})`);
  dir.start(h, T0);
  assert(h.lastError() === 'room_cant_start' && r2.status === 'waiting', 'no all-bot match');
  dir.closeAll();
}

/** §4.4: watching a match. */
function testSpectating(): void {
  const dir = new RoomDirectory(lists, { realtime: false });
  const a = new Fake();
  const b = new Fake();
  const c = new Fake();
  const r = dir.create(a, who('A'), {}, T0)!;
  dir.join(b, r.code, who('B'), T0);
  dir.join(c, r.code, who('C'), T0);
  dir.setReady(b, true, T0);
  let now = T0 + 1000;
  dir.start(a, now);
  const game = r.game!;
  const w = c.welcomes()[0];
  assert(w?.spectator === true && w.selfId === a.pid && c.room === null && c.pid === null, 'the spectator gets welcome { spectator, selfId = the earliest seated human } and no seat');
  assert(game.players().length === 2 && !game.players().some((p) => p.nick === 'C'), 'the spectator is not a player');
  // to GO
  game.handleReady(a.pid!, now);
  game.handleReady(b.pid!, now);
  now = run(dir, now, 30_000, () => game.phase === 'playing');
  assert(game.phase === 'playing' && c.msgs.some((m) => m.t === 'phase' && m.phase === 'playing'), 'the spectator gets the broadcasts');
  // a private message (feedback) goes to its player only
  game.handleSubmit(a.pid!, game.islands[game.getPlayer(b.pid!)!.islandId]!.name.toUpperCase(), now, now); // an ultimate without rage
  assert(a.msgs.some((m) => m.t === 'feedback') && !c.msgs.some((m) => m.t === 'feedback'), 'feedback reaches the player, not the spectator');
  // joining mid-match: welcome at once
  const d = new Fake();
  dir.join(d, r.code, who('D'), now);
  assert(d.welcomes()[0]?.spectator === true && d.welcomes()[0]!.selfId === a.pid && d.welcomes()[0]!.state.phase === 'playing', 'a mid-match joiner watches at once');
  // the spectators leave / drop: the match goes on
  dir.leave(d, now);
  dir.drop(c, now);
  assert(r.game === game && game.phase === 'playing' && r.members.size === 2, 'a spectator leaving or dropping changes nothing in the match');
  const e = new Fake();
  dir.join(e, r.code, who('E'), now);
  now = playOut(dir, r.code, now);
  assert(game.record !== null && game.record.players.length === 2 && game.record.players.every((p) => p.nick === 'A' || p.nick === 'B'), 'the record has the two players only');
  assert(e.msgs.some((m) => m.t === 'end'), 'the spectator sees the end');
  assert(e.state!.status === 'waiting' && meIn(e).spectator === true && meIn(b).spectator === undefined && meIn(b).ready === false, 'back to waiting: same seats, ready reset');
  // both players gone mid-match: the match closes (the spectator does not keep it open)
  dir.setReady(b, true, now);
  dir.start(a, now);
  const g2 = r.game!;
  g2.handleReady(a.pid!, now);
  g2.handleReady(b.pid!, now);
  now = run(dir, now, 30_000, () => g2.phase === 'playing');
  dir.leave(a, now);
  dir.leave(b, now);
  assert(r.game === null && g2.closed && e.state!.status === 'waiting', 'both players left → the match closes with a spectator still watching');
  dir.closeAll();
}

/** §4.5: the host sends someone out. */
function testKick(): void {
  const dir = new RoomDirectory(lists, { realtime: false });
  const a = new Fake();
  const b = new Fake();
  const c = new Fake();
  const r = dir.create(a, who('A'), {}, T0)!;
  dir.join(b, r.code, who('B'), T0);
  dir.join(c, r.code, who('C'), T0);
  const cid = meIn(c).id;
  dir.kick(b, cid, T0);
  assert(b.lastError() === 'room_not_host' && r.members.size === 3, 'a non-host kick → room_not_host');
  dir.kick(a, meIn(a).id, T0);
  assert(r.members.size === 3 && r.hostId === meIn(a).id, 'kicking myself does nothing');
  dir.kick(a, cid, T0);
  assert(c.lastError() === 'room_kicked' && dir.roomOf(c) === null && r.members.size === 2 && a.state!.members.length === 2, 'kicked: room_kicked, one member fewer');
  assert(dir.join(c, r.code, who('C'), T0) && r.members.size === 3, 'the kicked one can come back by code');
  dir.setReady(b, true, T0);
  dir.start(a, T0);
  dir.kick(a, meIn(c).id, T0);
  dir.kick(a, meIn(b).id, T0);
  assert(r.members.size === 3 && r.status === 'playing', 'no kicks during a match');
  dir.closeAll();
}

/** §1.8: the same person (userId, else clientId) in one room once — a second connection takes the member over. */
function testSamePerson(): void {
  const dir = new RoomDirectory(lists, { realtime: false });
  const browser = (cid: string) => {
    const f = new Fake();
    f.meta.clientId = cid;
    return f;
  };
  const a1 = new Fake(1);
  const b1 = new Fake(2);
  const r = dir.create(a1, who('A'), {}, T0)!;
  dir.join(b1, r.code, who('B'), T0);
  dir.setReady(b1, true, T0);
  const bId = meIn(b1).id;
  const b2 = new Fake(2);
  assert(dir.join(b2, r.code, { ...who('B-again'), weapon: 'fire' }, T0), 'the same account joins again');
  assert(r.members.size === 2 && meIn(b2).id === bId && meIn(b2).ready === true && meIn(b2).spectator === undefined && meIn(b2).nick === 'B', 'one member: same id, seat, ready, nick');
  assert(b1.lastError() === 'joined_elsewhere' && dir.roomOf(b1) === null && dir.roomOf(b2) === r, 'the old connection is told joined_elsewhere and let go');
  dir.drop(b1, T0);
  dir.leave(b1, T0);
  assert(r.members.size === 2 && r.members.get(bId)!.client === b2, 'the old connection closing later changes nothing');
  const a2 = new Fake(1);
  const hostId = r.hostId;
  dir.join(a2, r.code, who('A'), T0);
  assert(r.members.size === 2 && r.hostId === hostId && meIn(a2).host && a1.lastError() === 'joined_elsewhere', 'the host taken over: still host');
  // the browser id when there is no account; different accounts stay two people
  const c1 = browser('00000000000000c1');
  dir.join(c1, r.code, who('C'), T0);
  const c2 = browser('00000000000000c1');
  dir.join(c2, r.code, who('C'), T0);
  assert(r.members.size === 3 && meIn(c2).spectator === true && c1.lastError() === 'joined_elsewhere', 'same clientId (no account): taken over');
  const d = new Fake(3);
  const e = new Fake(4);
  dir.join(d, r.code, who('D'), T0);
  dir.join(e, r.code, who('E'), T0);
  assert(r.members.size === 5 && !d.errors().length && !e.errors().length, 'different accounts: two people');
  dir.leave(d, T0);
  dir.leave(e, T0);
  // in a match: a player's new connection takes the seat back (welcome, no leave / surrender); a spectator keeps watching
  let now = T0 + 1000;
  dir.start(a2, now);
  const game = r.game!;
  game.handleReady(a2.pid!, now);
  game.handleReady(b2.pid!, now);
  now = run(dir, now, 30_000, () => game.phase === 'playing');
  const pid = b2.pid!;
  const b3 = new Fake(2);
  dir.join(b3, r.code, who('B'), now);
  const w = b3.welcomes()[0];
  assert(w && w.selfId === pid && w.spectator === undefined && b3.room === game && b3.pid === pid, 'the player\'s new connection gets its seat\'s welcome');
  assert(b2.lastError() === 'joined_elsewhere' && b2.room === null && b2.pid === null, 'the old connection no longer holds the seat');
  const own = game.islands[game.getPlayer(pid)!.islandId]!.name;
  game.handleSubmit(pid, own, now, now);
  assert(game.getPlayer(pid)!.shieldUntil > now && !game.getPlayer(pid)!.offline, 'the new connection plays on (shield up, online)');
  const c3 = browser('00000000000000c1');
  dir.join(c3, r.code, who('C'), now);
  assert(c3.welcomes()[0]?.spectator === true && c3.welcomes()[0]!.selfId === a2.pid, 'the spectator\'s new connection watches on');
  b2.clear();
  c2.clear();
  now = run(dir, now, 2_000);
  assert(b2.msgs.length === 0 && c2.msgs.length === 0 && c3.msgs.some((m) => m.t === 'snapshot'), 'the old connections get no match messages');
  dir.drop(b2, now);
  assert(r.game === game && game.phase === 'playing' && !game.getPlayer(pid)!.offline, 'the old connection closing does not touch the seat');
  now = playOut(dir, r.code, now);
  assert(!game.events.some((ev) => ev.type === 'leave') && game.record!.players.every((p) => !p.leftEarly), 'no leave, no surrender in the record');
  dir.closeAll();
}

// ------------------------------------------------------------ WebSocket

async function testWebSocket(): Promise<void> {
  const mm = new Matchmaker(words, { realtime: false });
  const dir = new RoomDirectory(lists, { realtime: false });
  const server = createServer((_q, res) => res.writeHead(404).end());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const wss = attachWebSocket(server, mm, { resolveCookie: () => null, wsOriginOk: () => true }, dir);
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;
  const open = async () => {
    const ws = new WebSocket(url);
    const got: S2C[] = [];
    ws.on('message', (d) => got.push(JSON.parse(String(d)) as S2C));
    await new Promise((r, j) => (ws.once('open', r), ws.once('error', j)));
    return { ws, got, send: (m: object) => ws.send(JSON.stringify(m)) };
  };
  const until = async (cond: () => boolean, what: string) => {
    for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
    assert(cond(), `ws: ${what}`);
  };
  const lastState = (got: S2C[]) => [...got].reverse().find((m): m is Extract<S2C, { t: 'roomState' }> => m.t === 'roomState')?.room;
  const a = await open();
  const b = await open();
  a.send({ t: 'createRoom', nick: 'Wen', weapon: 'wand' });
  await until(() => !!lastState(a.got), 'createRoom → roomState');
  const code = lastState(a.got)!.code;
  b.send({ t: 'joinRoom', code: code.toLowerCase(), nick: 'Ming', weapon: 'frost' });
  await until(() => lastState(a.got)?.members.length === 2, 'joinRoom → both get the new roomState');
  b.send({ t: 'roomWeapon', weapon: 'fire' });
  await until(() => lastState(b.got)?.members[1]?.weapon === 'fire', 'roomWeapon broadcast');
  a.send({ t: 'roomSettings', settings: { words: { kind: 'custom', words: CUSTOM } } });
  await until(() => {
    const w = lastState(b.got)?.settings.words;
    return w?.kind === 'custom' && w.words.length === CUSTOM.length;
  }, 'roomSettings words broadcast');
  b.send({ t: 'startRoom' });
  await until(() => b.got.some((m) => m.t === 'error' && m.code === 'room_not_host'), 'non-host startRoom refused');
  a.send({ t: 'startRoom' });
  await until(() => a.got.some((m) => m.t === 'error' && m.code === 'room_cant_start'), 'ws: B not ready → room_cant_start');
  b.send({ t: 'roomReady', ready: true });
  await until(() => lastState(a.got)?.canStart === true, 'ws: roomReady → the host can start');
  a.send({ t: 'startRoom' });
  await until(() => a.got.some((m) => m.t === 'welcome') && b.got.some((m) => m.t === 'welcome'), 'startRoom → welcome to both');
  const welcome = a.got.find((m): m is Extract<S2C, { t: 'welcome' }> => m.t === 'welcome')!;
  assert((welcome.state as RoomState).islands.every((i) => CUSTOM.includes(i.name)), 'ws: the match uses the custom list');
  // `leave` surrenders (SPEC-room-seat; in the countdown it takes effect at GO): B goes offline, still a member
  b.send({ t: 'leave' });
  await until(() => a.got.some((m) => m.t === 'offline' && m.offline), 'leave → B offline in the match');
  assert(dir.get(code)!.members.size === 2, 'ws: leave keeps the room membership');
  // A leaves too → at GO both surrender, the match ends and closes → both back to waiting
  a.send({ t: 'leave' });
  await until(() => [...dir.get(code)!.members.values()].every((m) => dir.get(code)!.game?.getPlayer(m.pid!)?.offline === true), 'A surrendered too');
  run(dir, Date.now(), 120_000, () => dir.get(code)!.game === null);
  await until(() => lastState(b.got)?.status === 'waiting', 'everyone surrendered → the match closed → waiting');
  assert(dir.get(code)!.members.size === 2, 'ws: both still members');
  // leaveRoom leaves the room; closing the socket too
  b.send({ t: 'leaveRoom' });
  await until(() => lastState(a.got)?.members.length === 1, 'leaveRoom → the other sees one member');
  a.ws.close();
  await until(() => dir.get(code)?.members.size === 0, 'socket closed → out of the room');
  // v2.26.3: leaveRoom mid-match as the last human closes the match — the "back to waiting"
  // roomState must not reach the one who left (the client would take it as a room it is in).
  const c = await open();
  c.send({ t: 'createRoom', nick: 'C', weapon: 'wand' });
  await until(() => !!lastState(c.got), 'C created a room');
  const c1 = lastState(c.got)!.code;
  c.send({ t: 'roomBot', add: true });
  await until(() => lastState(c.got)?.members.length === 2, 'C added a bot');
  c.send({ t: 'startRoom' });
  await until(() => c.got.some((m) => m.t === 'welcome'), 'C started the match');
  const before = c.got.length;
  c.send({ t: 'leaveRoom' });
  await until(() => dir.get(c1)?.members.size === 0, 'leaveRoom mid-match → out of the room');
  // SPEC-room-seat: that is a surrender — the match settles at GO and closes
  run(dir, Date.now(), 120_000, () => dir.get(c1)?.game === null);
  assert(dir.get(c1)!.game === null, 'ws: leaveRoom by the last human → the match settles and closes');
  await new Promise((r) => setTimeout(r, 50));
  assert(!c.got.slice(before).some((m) => m.t === 'roomState'), 'ws: no roomState after leaveRoom');
  // a quick-match join leaves the private room
  c.send({ t: 'createRoom', nick: 'C', weapon: 'wand' });
  await until(() => !!lastState(c.got), 'C created a room');
  const cc = lastState(c.got)!.code;
  c.send({ t: 'join', nick: 'C', mode: 'duel', weapon: 'wand' });
  await until(() => dir.get(cc)?.members.size === 0, 'join (quick match) leaves the private room');
  // docs/SPEC-room-spectate.md §4.4: a spectator's ready / input / submit reach no match
  const p1 = await open();
  const p2 = await open();
  const sp = await open();
  p1.send({ t: 'createRoom', nick: 'P1', weapon: 'wand' });
  await until(() => !!lastState(p1.got), 'P1 created a room');
  const c3 = lastState(p1.got)!.code;
  p2.send({ t: 'joinRoom', code: c3, nick: 'P2', weapon: 'wand' });
  sp.send({ t: 'joinRoom', code: c3, nick: 'Sp', weapon: 'wand' });
  await until(() => lastState(sp.got)?.members.length === 3, 'a third joins');
  assert(lastState(sp.got)!.members.find((m) => m.id === lastState(sp.got)!.youId)!.spectator === true, 'ws: the third is a spectator');
  p2.send({ t: 'roomReady', ready: true });
  await until(() => lastState(p1.got)?.canStart === true, 'P2 ready');
  p1.send({ t: 'startRoom' });
  await until(() => sp.got.some((m) => m.t === 'welcome' && m.spectator === true), 'ws: the spectator gets its welcome');
  const g3 = dir.get(c3)!.game!;
  const p1pid = p1.got.find((m): m is Extract<S2C, { t: 'welcome' }> => m.t === 'welcome')!.selfId;
  run(dir, Date.now(), 60_000, () => g3.phase === 'playing');
  assert(g3.phase === 'playing', 'ws: the match is playing');
  const own = g3.islands[g3.getPlayer(p1pid)!.islandId]!.name;
  sp.send({ t: 'ready' });
  sp.send({ t: 'input', text: own, cts: 0 });
  sp.send({ t: 'submit', text: own, cts: 0 });
  await new Promise((r) => setTimeout(r, 80));
  assert(!g3.events.some((e) => e.type === 'input' || e.type === 'submit') && g3.getPlayer(p1pid)!.shieldUntil === 0, 'ws: the spectator\'s input and submit change nothing');
  for (const x of [p1, p2, sp]) x.ws.close();
  c.ws.close();
  b.ws.close();
  await new Promise<void>((r) => wss.close(() => r()));
  mm.closeAll();
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
}

/** docs/SPEC-room-spectate.md §1.7: roomCosmetics reads the account's equipped cosmetics again (the session lookup), while waiting. */
async function testRoomCosmetics(): Promise<void> {
  const mm = new Matchmaker(words, { realtime: false });
  const dir = new RoomDirectory(lists, { realtime: false });
  // The session lookup stands in for the database: whatever the account wears now (equip in /wizard changes it).
  let equipped: Cosmetics = { ...NO_COSMETICS, weaponSkins: {} };
  const resolveCookie = (c: string | undefined) =>
    c ? { userId: 7, kind: 'full' as const, handle: 'Dresser', xp: 0, rating: 1000, weapons: [...WEAPON_IDS], cosmetics: equipped } : null;
  const server = createServer((_q, res) => res.writeHead(404).end());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const wss = attachWebSocket(server, mm, { resolveCookie, wsOriginOk: () => true }, dir);
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;
  const open = async (cookie?: string) => {
    const ws = new WebSocket(url, cookie ? { headers: { cookie } } : {});
    const got: S2C[] = [];
    ws.on('message', (d) => got.push(JSON.parse(String(d)) as S2C));
    await new Promise((r, j) => (ws.once('open', r), ws.once('error', j)));
    return { ws, got, send: (m: object) => ws.send(JSON.stringify(m)) };
  };
  const until = async (cond: () => boolean, what: string) => {
    for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
    assert(cond(), `roomCosmetics: ${what}`);
  };
  const lastState = (got: S2C[]) => [...got].reverse().find((m): m is Extract<S2C, { t: 'roomState' }> => m.t === 'roomState')?.room;
  const host = await open();
  const me = await open('tw_session=x');
  host.send({ t: 'createRoom', nick: 'H', weapon: 'wand' });
  await until(() => !!lastState(host.got), 'room created');
  const code = lastState(host.got)!.code;
  me.send({ t: 'joinRoom', code, nick: 'x', weapon: 'wand' });
  await until(() => lastState(host.got)?.members.length === 2, 'the dresser joined');
  me.send({ t: 'roomReady', ready: true });
  await until(() => lastState(host.got)?.canStart === true, 'ready');
  const dresser = (got: S2C[]) => lastState(got)!.members.find((m) => m.nick === 'Dresser')!;
  assert(dresser(host.got).cosmetics.hat === null, 'no hat at first');
  equipped = { ...NO_COSMETICS, hat: 'hat_wanderer', body: 'body_wanderer', weaponSkins: {} };
  me.send({ t: 'roomCosmetics', cosmetics: { hat: 'hat_dragonkin' } }); // anything the client sends is ignored
  await until(() => dresser(host.got).cosmetics.hat === 'hat_wanderer', 'the host sees the new hat');
  const d = dresser(me.got);
  assert(d.cosmetics.hat === 'hat_wanderer' && d.cosmetics.body === 'body_wanderer' && d.ready === true && d.spectator === undefined, 'everyone gets it; ready and seat unchanged');
  // during a match: nothing
  host.send({ t: 'startRoom' });
  await until(() => me.got.some((m) => m.t === 'welcome'), 'started');
  equipped = { ...NO_COSMETICS, weaponSkins: {} };
  me.send({ t: 'roomCosmetics' });
  await new Promise((r) => setTimeout(r, 60));
  assert([...dir.get(code)!.members.values()].find((m) => m.nick === 'Dresser')!.cosmetics.hat === 'hat_wanderer', 'roomCosmetics during a match does nothing');
  // a connection without a session: nothing
  const guestHost = dir.get(code)!.members.get(lastState(host.got)!.youId)!;
  host.send({ t: 'roomCosmetics' });
  await new Promise((r) => setTimeout(r, 30));
  assert(guestHost.cosmetics.hat === null, 'no session: nothing');
  host.ws.close();
  me.ws.close();
  await new Promise<void>((r) => wss.close(() => r()));
  mm.closeAll();
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
}

const log = console.log;
const logError = console.error;
// Room / server logs would drown the test report.
before(() => {
  console.log = () => {};
  console.error = () => {};
});
after(() => {
  console.log = log;
  console.error = logError;
});
test('rooms: create, join, leave', testCreateJoinLeave);
test('rooms: settings', testSettings);
test('rooms: hidden weapons', testHiddenWeapons);
test('rooms: parseWordList', testParseWordList);
test('rooms: matches', testMatches);
test('rooms: practice', testPractice);
test('rooms: records', testRecords);
test('rooms: islands', testIslands);
test('rooms: WebSocket', testWebSocket);
test('rooms: spectator seats', testSpectatorSeats);
test('rooms: seat change', testSeatChange);
test('rooms: start with spectators', testSpectatorStart);
test('rooms: spectating', testSpectating);
test('rooms: kick', testKick);
test('rooms: roomCosmetics', testRoomCosmetics);
test('rooms: same person once per room', testSamePerson);
