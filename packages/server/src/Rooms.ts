/**
 * v2.19 private rooms (spec v2.19 §3.1): a room code, members (humans) and bots, the host's
 * settings (mode, bot speed, word list — v2.23: built-in std / tier / 7000 range or custom) and — between START and the match's close —
 * one ordinary `Room`. The match itself runs exactly like a matched one (welcome → … → end);
 * it only writes through a sink that marks it private (no XP, no coins, no statistics).
 * Practice (`practice: true`) is a room of me + one bot that starts at once and that nobody
 * can join. The directory never touches the socket: ws.ts validates identities and calls in.
 */
import {
  MODES,
  NO_COSMETICS,
  ROOM_BOT_WEAPON_DEFAULT,
  ROOM_BOT_WPM_DEFAULT,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LEN,
  ROOM_EMPTY_MS,
  ROOM_IDLE_MS,
  ROOM_MEMBERS_MAX,
  ROOM_WORDS_MIN,
  WEAPON_IDS,
  clampBotWpm,
  normalizeRoomCode,
  parseBotWeapon,
  parseWordListPick,
  wordListId,
  type Cosmetics,
  type ErrorCode,
  type GameMode,
  type LobbyRoomState,
  type RoomBotOp,
  type RoomCode,
  type RoomMember,
  type RoomSettings,
  type StartBlock,
  type WeaponId,
} from '@typewizard/shared';
import { randomBotName } from './Bot.js';
import { isLive, type QueueClient } from './Matchmaker.js';
import { Room, genId, randomWeapon } from './Room.js';
import type { MatchSink } from './db/sink.js';
import { resolveWordList, type WordLists } from './words.js';

/** How often empty / idle rooms are swept (realtime). */
const SWEEP_MS = 5_000;
/** createRoom: at most this many per connection per minute. */
const CREATE_LIMIT = 5;
const CREATE_WINDOW_MS = 60_000;

/** Who a connection is when it enters a room (worked out by ws.ts, like `join`). */
export interface MemberInit {
  nick: string;
  weapon: WeaponId;
  level: number;
  cosmetics: Cosmetics;
}

export interface Member extends MemberInit {
  id: string;
  /** docs/SPEC-room-seat.md §2.2: null = the socket dropped mid-match; the member (and host) stays until the match closes. */
  client: QueueClient | null;
  joinedAt: number;
  /** Player id in the running match; null while waiting (or joined mid-match). */
  pid: string | null;
  /** docs/SPEC-room-ready.md: pressed 準備 (a non-host member; reset on joining, after every match and on a seat change). */
  ready: boolean;
  /** docs/SPEC-room-spectate.md: in a battle seat (false: a spectator seat — watches the matches). */
  seat: boolean;
}

export interface RoomBot {
  id: string;
  nick: string;
  weapon: WeaponId;
  level: number;
  /** v2.22: the host chose this bot's weapon: 'random' redraws skip it, and a change of the room's bot weapon clears it. */
  picked?: boolean;
}

export interface PrivateRoom {
  code: RoomCode;
  practice: boolean;
  createdAt: number;
  lastActiveAt: number;
  /** Since when nobody is in the room (null: somebody is). */
  emptySince: number | null;
  hostId: string | null;
  status: 'waiting' | 'playing';
  /** `words` is `settings.words` resolved (resolveWordList). */
  settings: RoomSettings;
  words: readonly string[];
  members: Map<string, Member>;
  bots: RoomBot[];
  game: Room | null;
}

export interface RoomDirectoryOptions {
  /** As Matchmaker: true = real timers (rooms tick themselves, sweep every 5 s); false = call tick(now). */
  realtime?: boolean;
  /** The server's sink; private matches go through a wrapper that marks them private. */
  sink?: MatchSink | null;
  /** Code generator randomness (tests). */
  rng?: () => number;
}

/** docs/SPEC-room-spectate.md §1.8: the same person, by resume's key — the account if there is one, else the browser id; neither: never. */
function sameKey(a: QueueClient['meta'], b: QueueClient['meta']): boolean {
  if (a?.userId != null) return a.userId === b?.userId;
  return !!a?.clientId && b?.userId == null && a.clientId === b?.clientId;
}

/** v2.33: the codes a room may fail with (the client words them; no text is sent). */
type RoomErrorCode = Extract<ErrorCode, `room_${string}`>;

export class RoomDirectory {
  private readonly rooms = new Map<RoomCode, PrivateRoom>();
  private readonly byClient = new Map<QueueClient, PrivateRoom>();
  private readonly creates = new WeakMap<QueueClient, number[]>();
  private readonly realtime: boolean;
  private readonly sink: MatchSink | null;
  private readonly rng: () => number;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** SPEC-match-lifecycle §3.1: the server is restarting — no new rooms, joins or matches (running matches play on). */
  private draining = false;

  constructor(
    /** v2.23: the built-in word lists (rooms and practice start with `std`, like the matchmaker). */
    private readonly lists: WordLists,
    opts: RoomDirectoryOptions = {},
  ) {
    this.realtime = opts.realtime ?? true;
    this.sink = opts.sink ?? null;
    this.rng = opts.rng ?? Math.random;
    if (this.realtime) {
      this.timer = setInterval(() => this.sweep(Date.now()), SWEEP_MS);
      this.timer.unref?.();
    }
  }

  get size(): number {
    return this.rooms.size;
  }

  /** A room by code (practice rooms included — tests; joinRoom refuses them). */
  get(code: string): PrivateRoom | undefined {
    const c = normalizeRoomCode(code);
    return c ? this.rooms.get(c) : undefined;
  }

  roomOf(client: QueueClient): PrivateRoom | null {
    return this.byClient.get(client) ?? null;
  }

  // ---------------------------------------------------------------- entering and leaving

  /** createRoom: a new room with `client` as host (practice: plus one bot, started at once). */
  create(client: QueueClient, init: MemberInit, opts: { settings?: unknown; practice?: boolean } = {}, now = Date.now()): PrivateRoom | null {
    if (this.draining) {
      this.fail(client, 'draining');
      return null;
    }
    const recent = (this.creates.get(client) ?? []).filter((t) => now - t < CREATE_WINDOW_MS);
    if (recent.length >= CREATE_LIMIT) {
      this.creates.set(client, recent);
      this.fail(client, 'room_rate_limited');
      return null;
    }
    recent.push(now);
    this.creates.set(client, recent);
    this.leave(client, now);

    const practice = opts.practice === true;
    const r: PrivateRoom = {
      code: this.newCode(),
      practice,
      createdAt: now,
      lastActiveAt: now,
      emptySince: null,
      hostId: null,
      status: 'waiting',
      settings: { mode: 'duel', botWpm: ROOM_BOT_WPM_DEFAULT, botWeapon: ROOM_BOT_WEAPON_DEFAULT, words: { kind: 'std' } },
      words: this.lists.std,
      members: new Map(),
      bots: [],
      game: null,
    };
    this.applySettings(r, opts.settings, client);
    if (practice) r.settings.mode = 'duel'; // me + one bot
    this.rooms.set(r.code, r);
    const m = this.addMember(r, client, init, now);
    console.log(`[private ${r.code}] ${practice ? 'practice' : 'room'} created by ${m.nick} (${this.rooms.size} rooms)`);
    if (practice) r.bots.push(this.newBot(r, m.level));
    const why = practice ? this.startBlock(r) : null;
    if (practice && why === null) this.startGame(r, now);
    else {
      this.broadcast(r);
      // A practice list too short to play: the room waits (the client shows why; a new list + START fixes it).
      if (why !== null) this.fail(client, 'room_cant_start');
    }
    return r;
  }

  /** joinRoom: enter by code (any case). Practice rooms do not exist for anyone else. */
  join(client: QueueClient, rawCode: unknown, init: MemberInit, now = Date.now()): PrivateRoom | null {
    if (this.draining) {
      this.fail(client, 'draining');
      return null;
    }
    const code = normalizeRoomCode(rawCode);
    const r = code ? this.rooms.get(code) : undefined;
    if (!r || r.practice) {
      this.fail(client, 'room_not_found');
      return null;
    }
    if (this.byClient.get(client) === r) {
      this.sendState(r, client);
      return r;
    }
    // docs/SPEC-room-spectate.md §1.8: the same person (resume's key) already in this room — this connection takes that member over.
    const twin = [...r.members.values()].find((m) => m.client && sameKey(m.client.meta, client.meta));
    if (twin) {
      this.leave(client, now);
      this.takeOver(r, twin, client, now);
      return r;
    }
    if (r.members.size >= ROOM_MEMBERS_MAX) {
      this.fail(client, 'room_full');
      return null;
    }
    this.leave(client, now);
    const m = this.addMember(r, client, init, now);
    r.lastActiveAt = now;
    this.broadcast(r);
    // docs/SPEC-room-spectate.md §1.3: during a match the newcomer is a spectator and starts watching at once.
    if (r.game) this.watch(r, m, now);
    return r;
  }

  /** leaveRoom / socket closed: out of the room (and of its match); the host passes on. */
  leave(client: QueueClient, now = Date.now()): void {
    const r = this.byClient.get(client);
    if (!r) return;
    this.byClient.delete(client);
    const m = this.memberOf(r, client);
    if (!m) return;
    r.game?.removeSpectator(client);
    r.members.delete(m.id);
    r.lastActiveAt = now;
    if (r.hostId === m.id) r.hostId = this.earliest(r)?.id ?? null;
    if (r.members.size === 0) r.emptySince = now;
    // Out of the match too: leaving the room with a seat is surrendering (SPEC-room-seat §1.3); an ended match just
    // loses the seat (the game may close here → back to waiting, broadcast there).
    if (r.game && m.pid && !r.game.surrender(m.pid, now)) r.game.removePlayer(m.pid, now);
    if (r.practice && r.members.size === 0 && !r.game) {
      this.delete(r, 'practice over');
      return;
    }
    if (this.rooms.has(r.code)) this.broadcast(r);
  }

  /**
   * docs/SPEC-room-seat.md §2.2: the socket closed. A member with a seat in the running match stays in the room (and stays
   * host) with no connection; its seat goes offline. Anyone else leaves as before.
   */
  drop(client: QueueClient, now = Date.now()): void {
    const r = this.byClient.get(client);
    const m = r && this.memberOf(r, client);
    if (!r || !m || !r.game || !m.pid || !r.game.detach(m.pid)) {
      this.leave(client, now);
      return;
    }
    this.byClient.delete(client);
    m.client = null;
    r.lastActiveAt = now;
  }

  /** docs/SPEC-room-seat.md §2.2: a connection holding the key to a dropped member's offline seat takes both back; true if it did. */
  resume(client: QueueClient, now = Date.now()): boolean {
    for (const r of this.rooms.values()) {
      if (!r.game) continue;
      const pid = r.game.offlineSeat(client.meta);
      const m = pid && [...r.members.values()].find((x) => x.client === null && x.pid === pid);
      if (!m) continue;
      this.leave(client, now);
      m.client = client;
      this.byClient.set(client, r);
      r.game.attach(pid, client, now);
      client.onMatched(r.game, pid);
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- the host's controls

  /** roomSettings (host): mode, bot speed (every bot follows), word list (a WordListPick). */
  setSettings(client: QueueClient, patch: unknown, now = Date.now()): void {
    const r = this.hostRoom(client);
    if (!r) return;
    r.lastActiveAt = now;
    this.applySettings(r, patch, client);
    if (r.practice) r.settings.mode = 'duel';
    this.broadcast(r);
  }

  /** roomBot (host): add a bot while there is room / remove one. */
  bot(client: QueueClient, op: unknown, now = Date.now()): void {
    const r = this.hostRoom(client);
    if (!r || r.practice) return;
    r.lastActiveAt = now;
    const o = (op ?? {}) as { add?: unknown; id?: unknown; weapon?: unknown };
    if (o.add === true) {
      if (this.seated(r) >= MODES[r.settings.mode].maxPlayers) {
        this.fail(client, 'room_full');
        return;
      }
      const host = r.hostId ? r.members.get(r.hostId) : undefined;
      r.bots.push(this.newBot(r, host?.level ?? 1));
    } else if (o.add === false && typeof o.id === 'string') {
      const i = r.bots.findIndex((b) => b.id === o.id);
      if (i < 0) return;
      r.bots.splice(i, 1);
    } else if (o.add === undefined && typeof o.id === 'string' && o.weapon !== undefined) {
      // v2.22: this bot's own weapon (one of the three; anything else is ignored).
      const w = o.weapon;
      const b = r.bots.find((x) => x.id === o.id);
      if (!b || typeof w !== 'string' || !WEAPON_IDS.includes(w as WeaponId)) return;
      b.weapon = w as WeaponId;
      b.picked = true;
    } else return;
    this.broadcast(r);
  }

  /** roomWeapon: my weapon for the next match (ws.ts has checked it is unlocked). */
  setWeapon(client: QueueClient, weapon: WeaponId, now = Date.now()): void {
    const r = this.byClient.get(client);
    const m = r && this.memberOf(r, client);
    if (!r || !m) return;
    r.lastActiveAt = now;
    m.weapon = weapon;
    this.broadcast(r);
  }

  /** docs/SPEC-room-ready.md: roomReady — a member (not the host) is ready or not; not during a match. */
  setReady(client: QueueClient, ready: unknown, now = Date.now()): void {
    const r = this.byClient.get(client);
    const m = r && this.memberOf(r, client);
    if (!r || !m || r.status !== 'waiting' || typeof ready !== 'boolean') return;
    r.lastActiveAt = now;
    m.ready = ready;
    this.broadcast(r);
  }

  /** docs/SPEC-room-spectate.md §1.7: roomCosmetics — my equipped cosmetics as ws.ts just read them from the account; while waiting. */
  setCosmetics(client: QueueClient, cosmetics: Cosmetics, now = Date.now()): void {
    const r = this.byClient.get(client);
    const m = r && this.memberOf(r, client);
    if (!r || !m || r.status !== 'waiting') return;
    r.lastActiveAt = now;
    m.cosmetics = cosmetics;
    this.broadcast(r);
  }

  /** docs/SPEC-room-spectate.md §1.1: roomSeat — take a free battle seat or move to the spectators; while waiting, not in practice. */
  setSeat(client: QueueClient, seat: unknown, now = Date.now()): void {
    const r = this.byClient.get(client);
    const m = r && this.memberOf(r, client);
    if (!r || !m || r.practice || r.status !== 'waiting' || typeof seat !== 'boolean' || m.seat === seat) return;
    if (seat && this.seated(r) >= MODES[r.settings.mode].maxPlayers) return;
    r.lastActiveAt = now;
    m.seat = seat;
    m.ready = false;
    this.broadcast(r);
  }

  /** docs/SPEC-room-spectate.md §1.4: roomKick (host, while waiting) — another human out of the room; they may come back by code. */
  kick(client: QueueClient, id: unknown, now = Date.now()): void {
    const r = this.hostRoom(client);
    if (!r || r.status !== 'waiting' || typeof id !== 'string' || id === r.hostId) return;
    const out = r.members.get(id)?.client;
    if (!out) return;
    out.send({ t: 'error', code: 'room_kicked' });
    this.leave(out, now);
  }

  /** startRoom (host): checks again what canStart said, then opens the match. */
  start(client: QueueClient, now = Date.now()): void {
    const r = this.hostRoom(client);
    if (!r) return;
    if (this.draining) {
      this.fail(client, 'draining');
      return;
    }
    r.lastActiveAt = now;
    if (r.practice && r.bots.length === 0) r.bots.push(this.newBot(r, r.members.get(r.hostId!)?.level ?? 1));
    const why = this.startBlock(r);
    if (why !== null) {
      this.fail(client, 'room_cant_start');
      return;
    }
    this.startGame(r, now);
  }

  // ---------------------------------------------------------------- time

  /** Fake-clock driver (realtime: false): every running match, then the sweep. */
  tick(now: number): void {
    if (!this.realtime) for (const r of [...this.rooms.values()]) r.game?.tickSafely(now);
    this.sweep(now);
  }

  /** SPEC-match-lifecycle §3.1: refuse createRoom / joinRoom / startRoom from now on. */
  drain(): void {
    this.draining = true;
  }

  /** Private matches still counting down or playing (the drain waits for these). */
  liveMatches(): Room[] {
    return [...this.rooms.values()].flatMap((r) => (r.game && isLive(r.game) ? [r.game] : []));
  }

  closeAll(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const r of [...this.rooms.values()]) {
      r.game?.close();
      this.delete(r, 'shutdown');
    }
  }

  /** Empty for ROOM_EMPTY_MS or idle for ROOM_IDLE_MS → gone (a running match first has to close). */
  sweep(now: number): void {
    for (const r of [...this.rooms.values()]) {
      if (r.game) {
        r.lastActiveAt = now;
        continue;
      }
      const empty = r.members.size === 0 && r.emptySince !== null && now - r.emptySince >= ROOM_EMPTY_MS;
      const idle = now - r.lastActiveAt >= ROOM_IDLE_MS;
      if (empty || idle) this.delete(r, empty ? 'empty' : 'idle');
    }
  }

  // ---------------------------------------------------------------- internals

  private startGame(r: PrivateRoom, now: number): void {
    const custom = r.settings.words.kind === 'custom';
    const wordList = wordListId(r.settings.words);
    const inner = this.sink;
    const sink: MatchSink | null = inner ? { write: (m) => inner.write({ ...m, private: true, customWords: custom }) } : null;
    const game = new Room(genId('r'), r.settings.mode, r.words, now, { sink, wordList });
    game.onClosed = () => this.gameClosed(r, game);
    // Bots first and silently, so the humans' `welcome` already has them (and their room names).
    for (const b of r.bots) {
      const s = game.addBot(r.settings.botWpm, b.weapon, now, true, b.level);
      s.nick = b.nick;
    }
    const members = this.ordered(r).filter((m) => m.seat);
    const pids = game.seat(
      members.map((m) => ({ client: m.client!, nick: m.nick, weapon: m.weapon, cosmetics: m.cosmetics })),
      0,
      now,
    );
    r.game = game;
    r.status = 'playing';
    members.forEach((m, i) => {
      m.pid = pids[i]!;
      m.client!.onMatched(game, m.pid);
    });
    for (const m of this.ordered(r)) if (!m.seat) this.watch(r, m, now);
    if (this.realtime) game.startTicking();
    console.log(`[private ${r.code}] match ${game.id} started: ${members.length} human(s) + ${r.bots.length} bot(s), ${r.settings.mode}, ${wordList} (${r.words.length} words)`);
    this.broadcast(r);
  }

  /** The match closed (results over / everybody left): back to waiting, same settings. */
  private gameClosed(r: PrivateRoom, game: Room): void {
    if (r.game !== game) return;
    r.game = null;
    r.status = 'waiting';
    // docs/SPEC-room-seat.md §1.3: members still disconnected at the close leave now (the host passes on).
    for (const m of [...r.members.values()]) {
      if (m.client) continue;
      r.members.delete(m.id);
      if (r.hostId === m.id) r.hostId = this.earliest(r)?.id ?? null;
      if (r.members.size === 0) r.emptySince = r.lastActiveAt; // the sweep's clock (it touches lastActiveAt while the match runs)
    }
    for (const m of r.members.values()) {
      m.pid = null;
      m.ready = false; // docs/SPEC-room-ready.md: every match is readied again
    }
    // 'random': every match draws again (the waiting rows show the next draw).
    if (r.settings.botWeapon === 'random') for (const b of r.bots) if (!b.picked) b.weapon = randomWeapon();
    if (!this.rooms.has(r.code)) return;
    if (r.practice && r.members.size === 0) {
      this.delete(r, 'practice over');
      return;
    }
    this.broadcast(r);
  }

  private addMember(r: PrivateRoom, client: QueueClient, init: MemberInit, now: number): Member {
    // docs/SPEC-room-spectate.md §1.1: a free battle seat while waiting, else a spectator seat.
    const seat = r.status === 'waiting' && this.seated(r) < MODES[r.settings.mode].maxPlayers;
    const m: Member = { ...init, id: genId('m'), client, joinedAt: now, pid: null, ready: false, seat };
    r.members.set(m.id, m);
    this.byClient.set(client, r);
    if (r.hostId === null) r.hostId = m.id;
    r.emptySince = null;
    return m;
  }

  /**
   * docs/SPEC-room-spectate.md §1.8: `client` becomes member `m` (id, seat, host, ready, nick, weapon, look unchanged); the old
   * connection is told `joined_elsewhere` and let go. In a match the seat goes over as a disconnect + resume would (Room.detach /
   * attach: welcome, no surrender); a spectator keeps watching on the new connection.
   */
  private takeOver(r: PrivateRoom, m: Member, client: QueueClient, now: number): void {
    const old = m.client!;
    this.byClient.delete(old);
    old.send({ t: 'error', code: 'joined_elsewhere' });
    m.client = client;
    this.byClient.set(client, r);
    r.lastActiveAt = now;
    this.sendState(r, client);
    const game = r.game;
    if (!game) return;
    game.removeSpectator(old);
    if (m.pid && game.getPlayer(m.pid)) {
      old.onRoomClosed(); // the old connection no longer holds the seat (its later close must not detach it)
      if (game.detach(m.pid)) {
        game.attach(m.pid, client, now);
        client.onMatched(game, m.pid);
      }
    } else this.watch(r, m, now);
  }

  /** docs/SPEC-room-spectate.md §1.3: `m` watches the running match as the earliest-joined human still playing in it. */
  private watch(r: PrivateRoom, m: Member, now: number): void {
    const game = r.game;
    const view = game && this.ordered(r).find((x) => x.pid !== null && game.getPlayer(x.pid))?.pid;
    if (game && view && m.client) game.addSpectator(m.client, view, now);
  }

  private newBot(r: PrivateRoom, level: number): RoomBot {
    return { id: genId('b'), nick: randomBotName([...[...r.members.values()].map((m) => m.nick), ...r.bots.map((b) => b.nick)]), weapon: this.botWeapon(r), level };
  }

  /** The room's bot weapon, or a fresh draw for 'random'. */
  private botWeapon(r: PrivateRoom): WeaponId {
    return r.settings.botWeapon === 'random' ? randomWeapon() : r.settings.botWeapon;
  }

  private newCode(): RoomCode {
    for (;;) {
      let c = '';
      for (let i = 0; i < ROOM_CODE_LEN; i++) c += ROOM_CODE_ALPHABET[Math.floor(this.rng() * ROOM_CODE_ALPHABET.length)];
      if (!this.rooms.has(c)) return c;
    }
  }

  private delete(r: PrivateRoom, why: string): void {
    if (!this.rooms.delete(r.code)) return;
    for (const m of r.members.values()) {
      if (!m.client) continue;
      if (this.byClient.get(m.client) === r) this.byClient.delete(m.client);
      m.client.send({ t: 'error', code: 'room_not_found' });
    }
    r.members.clear();
    console.log(`[private ${r.code}] deleted (${why}; ${this.rooms.size} rooms)`);
  }

  /** Unknown fields are ignored; a bad word list pick is refused with room_words (the rest still applies). */
  private applySettings(r: PrivateRoom, patch: unknown, client: QueueClient): void {
    if (!patch || typeof patch !== 'object') return;
    const p = patch as Record<string, unknown>;
    if (typeof p.mode === 'string' && Object.hasOwn(MODES, p.mode)) {
      r.settings.mode = p.mode as GameMode;
      // docs/SPEC-room-spectate.md §1.2: the battle seats never outnumber the mode — bots go first, then the latest humans stand up.
      while (this.seated(r) > MODES[r.settings.mode].maxPlayers) {
        const m = this.ordered(r).filter((x) => x.seat).at(-1);
        if (r.bots.length || !m) r.bots.pop();
        else {
          m.seat = false;
          m.ready = false;
        }
      }
    }
    if (p.botWpm !== undefined) r.settings.botWpm = clampBotWpm(p.botWpm);
    const bw = parseBotWeapon(p.botWeapon);
    if (bw !== null && bw !== r.settings.botWeapon) {
      r.settings.botWeapon = bw;
      // Every bot follows (random: each draws again), picks included.
      for (const b of r.bots) {
        b.weapon = this.botWeapon(r);
        b.picked = false;
      }
    }
    if (p.words !== undefined) {
      const pick = parseWordListPick(p.words);
      const list = pick && resolveWordList(pick, this.lists);
      if (!pick || !list) this.fail(client, 'room_words');
      else {
        r.words = list;
        // custom: the list as the server parsed it (what roomState shows and the match plays)
        r.settings.words = pick.kind === 'custom' ? { kind: 'custom', words: [...list] } : pick;
      }
    }
  }

  private hostRoom(client: QueueClient): PrivateRoom | null {
    const r = this.byClient.get(client);
    if (!r) {
      this.fail(client, 'room_not_found');
      return null;
    }
    const m = this.memberOf(r, client);
    if (!m || r.hostId !== m.id) {
      this.fail(client, 'room_not_host');
      return null;
    }
    return r;
  }

  /** docs/SPEC-room-spectate.md: the battle seats taken (humans seated + bots). */
  private seated(r: PrivateRoom): number {
    let n = r.bots.length;
    for (const m of r.members.values()) if (m.seat) n++;
    return n;
  }

  private ordered(r: PrivateRoom): Member[] {
    return [...r.members.values()].sort((a, b) => a.joinedAt - b.joinedAt);
  }

  private earliest(r: PrivateRoom): Member | undefined {
    return this.ordered(r)[0];
  }

  /** null = START may be pressed; else why not (v2.33: a code; the client words it under the button). */
  private startBlock(r: PrivateRoom): StartBlock | null {
    if (r.status === 'playing') return { code: 'playing' };
    const cfg = MODES[r.settings.mode];
    const n = this.seated(r);
    if (n < cfg.minPlayers) return { code: 'need', n: cfg.minPlayers - n };
    const min = ROOM_WORDS_MIN(r.settings.mode);
    if (r.words.length < min) return { code: 'words_min', min, have: r.words.length };
    // docs/SPEC-room-spectate.md §1.2: no all-bot match; only the battle seats have to be ready
    const seated = [...r.members.values()].filter((m) => m.seat);
    if (seated.length === 0) return { code: 'no_human' };
    // docs/SPEC-room-ready.md: every human but the host has pressed 準備
    const waiting = seated.filter((m) => m.id !== r.hostId && !m.ready).length;
    if (waiting > 0) return { code: 'not_ready', n: waiting };
    return null;
  }

  /** The room as `youId` sees it. */
  view(r: PrivateRoom, youId: string): LobbyRoomState {
    const why = this.startBlock(r);
    const members: RoomMember[] = [
      ...this.ordered(r).map((m) => ({
        id: m.id,
        nick: m.nick,
        level: m.level,
        ...(m.id === youId ? { weapon: m.weapon } : {}), // v2.34.7 §3: other humans' picks stay hidden until the start
        isBot: false,
        cosmetics: m.cosmetics,
        host: m.id === r.hostId,
        ...(!m.seat ? { spectator: true as const } : m.id !== r.hostId ? { ready: m.ready } : {}),
      })),
      ...r.bots.map((b) => ({ id: b.id, nick: b.nick, level: b.level, weapon: b.weapon, isBot: true, wpm: r.settings.botWpm, cosmetics: NO_COSMETICS, host: false })),
    ];
    return {
      code: r.code,
      practice: r.practice,
      youId,
      status: r.status,
      settings: { ...r.settings },
      wordCount: r.words.length,
      members,
      canStart: why === null,
      ...(why !== null ? { startBlock: why } : {}),
    };
  }

  /** The room's state again to `client` (a re-sent joinRoom for the room it is in). */
  resend(client: QueueClient): void {
    const r = this.byClient.get(client);
    if (r) this.sendState(r, client);
  }

  private sendState(r: PrivateRoom, client: QueueClient): void {
    const m = this.memberOf(r, client);
    if (m) client.send({ t: 'roomState', room: this.view(r, m.id) });
  }

  private broadcast(r: PrivateRoom): void {
    for (const m of r.members.values()) m.client?.send({ t: 'roomState', room: this.view(r, m.id) });
  }

  private memberOf(r: PrivateRoom, client: QueueClient): Member | undefined {
    return [...r.members.values()].find((x) => x.client === client);
  }

  private fail(client: QueueClient, code: RoomErrorCode | 'draining'): void {
    client.send({ t: 'error', code });
  }
}
