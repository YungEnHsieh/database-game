/**
 * The /ws endpoint (moved out of index.ts in v2.15 so tests can run it): one Conn
 * per socket, C2S dispatch, heartbeat. v2.15 §6: the session cookie of the
 * upgrade request decides who the connection is — a session joins under its
 * handle (msg.nick ignored; a guest's is Guest_XXXX) or, a full account without one,
 * is refused with `error handle_required`; cookie-less connections (old clients,
 * ?auto=1) play as a Guest_XXXX of their own (SPEC-ws-hardening §4; msg.nick is never used).
 * v2.18 §3.3: a session joins only with an unlocked weapon (`error weapon_locked`).
 * v2.19: private rooms (createRoom / joinRoom / leaveRoom / roomSettings / roomBot /
 * roomWeapon / startRoom; docs/SPEC-room-spectate.md: roomSeat / roomKick / roomCosmetics) go to the RoomDirectory; a spectator is never
 * `conn.room` / `conn.pid`, so its ready / input / submit reach no match; `leave` leaves only the match, while
 * `join` and `leaveRoom` leave the private room too. docs/SPEC-room-seat.md: leaving a live match is surrendering;
 * closing the socket is a disconnect (the seat stays offline, a private member keeps its place).
 * SPEC-ws-hardening: 32 KB messages, a token bucket per connection (over: dropped undecoded; > 200 drops in 10 s: 1008),
 * a foreign Origin refused at the upgrade (403), a message that throws closes only its connection (1011).
 * docs/SPEC-demo-sandbox.md: `sandbox` messages (SANDBOX=1 only, else `error sandbox_off`) drive the connection's own
 * Sandbox, never `conn.room`; while I have no match my ready / input / submit go to it; leaving (leave, any join, close) ends it.
 * docs/SPEC-pve-m1-slice.md §2.1: `dungeon` messages (DUNGEON=1 only, else `error dungeon_off`) drive the connection's own
 * DungeonSession the same way: while I have no match my input / submit go to it first, then to the sandbox; a sandbox
 * start closes it and its start closes the sandbox; its own `leave`, any join (join / createRoom / joinRoom / leaveRoom) and
 * closing the socket end it.
 * docs/SPEC-pve-entrance.md (index.ts passes a DungeonRuns whenever the server has its account database — docs/SPEC-pve-launch.md
 * §1; none: `enter` / `abandon` answer `dungeon_off`):
 * the player path's runs belong to the account — `enter` (checks in the appendix's order, decision 9) starts one held by
 * this connection; connecting takes back a run nobody holds; `join`, `enter` and `resume` take it from another connection
 * (that one hears `joined_elsewhere`); `abandon` gives up the run this connection holds. While I have no match my input /
 * submit go to the run I hold first. createRoom / joinRoom / leaveRoom / a sandbox or dev start and closing the socket let
 * go of it (it plays on); the match's `leave` and the dev `leave` / `set` never touch it.
 * docs/SPEC-server-guard.md: a global and a per-IP cap on open connections — over either, the socket is accepted, sent
 * `error server_full` / `network_full` and closed with 1013, before any Conn exists.
 */
import type { Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  DUNGEON_WEAPONS,
  MODES,
  NO_COSMETICS,
  RANKED_MIN_WEAPONS,
  decode,
  encode,
  levelOf,
  normalizeRoomCode,
  parseWeapon,
  type C2S,
  type DungeonWeaponId,
  type S2C,
  type WeaponId,
} from '@typewizard/shared';
import { isLive, type Matchmaker, type QueueClient } from './Matchmaker.js';
import { RoomDirectory, type MemberInit } from './Rooms.js';
import { roomHealth, type Room } from './Room.js';
import { Sandbox } from './Sandbox.js';
import { DungeonSession, parseDungeonStart } from './dungeon/DungeonSession.js';
import type { DungeonRuns } from './dungeon/DungeonRuns.js';
import type { Auth, WsIdentity } from './auth/routes.js';
import { DEFAULT_LIMITS, RateLimiter, WS_WINDOW_MS } from './auth/ratelimit.js';
import { guestName } from './auth/users.js';
import { loadWordLists } from './words.js';
import { RATING_START } from './rating.js';

interface Conn extends QueueClient {
  ws: WebSocket;
  /** v2.15: Cookie header of the upgrade request (the session is re-resolved at each join). */
  cookie: string | undefined;
  /** v2.15: account behind the connection's session cookie (null: none — old clients, ?auto=1, sims). */
  user: WsIdentity | null;
  room: Room | null;
  pid: string | null;
  alive: boolean;
  /** SPEC-ws-hardening §4: the nick of a connection without a session (Guest_XXXX, fixed for the connection). */
  guestNick: string;
  /** SPEC-ws-hardening §3: messages dropped by the rate limit since dropsSince (a 10 s window). */
  drops: number;
  dropsSince: number;
  /** docs/SPEC-demo-sandbox.md: this connection's /demo sandbox (made on the first `sandbox` message). */
  sandbox: Sandbox | null;
  /** docs/SPEC-pve-m1-slice.md §2.1: this connection's dungeon run (made on a valid `dungeon` start). */
  dungeon: DungeonSession | null;
}

/** SPEC-ws-hardening §3: messages beyond the bucket are dropped; more than this many in DROP_WINDOW_MS closes with 1008. */
const DROP_CLOSE = 200;
const DROP_WINDOW_MS = 10_000;

/**
 * docs/SPEC-server-guard.md §1.1: open /ws connections allowed at once (0 = no cap). Measured 2026-11-15 on the 1-core
 * 1 GB VPS through Caddy (docs/OPS.md 〈容量〉): 800 duelling connections is the last healthy level (CPU is the limit — Caddy
 * costs as much as the game server) and the cap (owner 2026-11-15); the ×0.7 safe level, 600, is where the alert goes out
 * instead (WS_WARN_SHARE). Raise it with WS_MAX_CONNS after a resize, and measure again.
 */
export const WS_MAX_CONNS = 800;
/** §1.5: an alert goes out when the open connections reach this share of the global cap (800 → 600), rounded down. */
export const WS_WARN_SHARE = 0.75;
/** §1.5: …at most once per this long. */
export const WS_WARN_EVERY_MS = 30 * 60_000;
/** …and from one client IP, as a share of the global cap (rounded down; a school may share one exit IP). */
export const WS_PER_IP_SHARE = 0.25;

/** Connection caps (0 = no cap). */
export interface WsLimits {
  total: number;
  perIp: number;
  /** §1.5: alert level (0 or absent = no alert). */
  warn?: number;
}

/**
 * docs/SPEC-server-guard.md §1.1: WS_MAX_CONNS / WS_MAX_CONNS_PER_IP (non-negative integers; unset or invalid = the
 * default). The per-IP default is the global cap × WS_PER_IP_SHARE, rounded down (0 — no per-IP cap — when that is 0).
 */
export function wsLimits(env: Record<string, string | undefined>): WsLimits {
  const read = (v: string | undefined): number | null => {
    if (v === undefined || v.trim() === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
  };
  const total = read(env.WS_MAX_CONNS) ?? WS_MAX_CONNS;
  return {
    total,
    perIp: read(env.WS_MAX_CONNS_PER_IP) ?? Math.floor(total * WS_PER_IP_SHARE),
    warn: read(env.WS_WARN_CONNS) ?? Math.floor(total * WS_WARN_SHARE),
  };
}

/** Tests: the open connections counted against the caps (`ips`: distinct IP keys holding at least one). */
const guardCounts = new WeakMap<WebSocketServer, () => { open: number; ips: number }>();
export function wsGuardCounts(wss: WebSocketServer): { open: number; ips: number } {
  return guardCounts.get(wss)!();
}

export function attachWebSocket(
  http: Server,
  matchmaker: Matchmaker,
  auth: Pick<Auth, 'resolveCookie' | 'wsOriginOk'> & Partial<Pick<Auth, 'onMail' | 'onBanned' | 'wsIpKey' | 'placeRanked'>>,
  /** v2.19: private rooms (default: the built-in lists, the matchmaker's sink and clock mode). */
  rooms: RoomDirectory = new RoomDirectory(loadWordLists(), { sink: matchmaker.sink, realtime: matchmaker.realtime }),
  /** docs/SPEC-server-guard.md §1.1 (default: the built-in caps; index.ts passes wsLimits(process.env)). */
  limits: WsLimits = wsLimits({}),
  /** §1.5: where the "connections reached the alert level" message goes (index.ts: the Discord alert channel). */
  alert: (text: string) => void = () => {},
  /** docs/SPEC-pve-launch.md §1: the player path's runs — given whenever the server has its account database (absent: the path is off). */
  extra: { dungeons?: DungeonRuns | null } = {},
): WebSocketServer {
  const dungeons = extra.dungeons ?? null;
  // SPEC-ws-hardening §2 / §6.1: the largest legal message (a custom word list) is ~24 KB; ws closes bigger ones with 1009.
  const wss = new WebSocketServer({ server: http, path: '/ws', maxPayload: 32 * 1024, verifyClient: ({ req }, cb) => cb(auth.wsOriginOk(req), 403) });
  const conns = new Set<Conn>();
  const limiter = new RateLimiter(DEFAULT_LIMITS, WS_WINDOW_MS);
  let seq = 0;
  /** SPEC-ws-hardening §5.4: logged (when anything is non-zero) and reset every 60 s. */
  const health = { dropped: 0, closedRate: 0, msgErrors: 0, full: 0, ipFull: 0 };
  /**
   * docs/SPEC-server-guard.md §1.1: open connections against the caps, and per IP key (ip_hash; memory only). Counted
   * apart from `conns` (a taken-over socket leaves `conns` before it closes) and given back on 'close' (terminate too).
   */
  let open = 0;
  const perIp = new Map<string, number>();
  let warnedAt = -Infinity;
  guardCounts.set(wss, () => ({ open, ips: perIp.size }));

  /**
   * Out of the queue and the current match (the `leave` message: the private room stays). docs/SPEC-room-seat.md §2.3:
   * leaving a live match is surrendering (public or private); an ended match just loses the seat.
   */
  const leaveMatch = (c: Conn) => {
    c.sandbox?.close();
    matchmaker.cancel(c);
    if (c.room && c.pid && !c.room.surrender(c.pid)) c.room.removePlayer(c.pid);
    // docs/SPEC-ranked-bo3.md §4: between a series' games, leaving gives it up (in a game the room's surrender above did)
    matchmaker.leaveSeries(c);
    c.room = null;
    c.pid = null;
  };
  /** …the connection is gone instead (socket closed, a tab taken over): the live seat stays offline (Room.detach). */
  const dropMatch = (c: Conn) => {
    matchmaker.cancel(c);
    matchmaker.dropSeries(c); // docs/SPEC-ranked-bo3.md §4: the series seat stays, offline
    if (c.room && c.pid && !c.room.detach(c.pid)) c.room.removePlayer(c.pid);
    c.room = null;
    c.pid = null;
  };
  /** A connection of the same account as `c` (never one without a session). */
  const sameAccount = (a: Conn, b: Conn) => a !== b && a.meta!.userId !== null && a.meta!.userId === b.meta!.userId;
  /** docs/SPEC-pve-entrance.md §1.8: the account's live player run (null: none, or no session). */
  const runOf = (c: Conn) => {
    const uid = c.meta?.userId;
    return dungeons && typeof uid === 'number' ? dungeons.liveOf(uid) : null;
  };
  /**
   * …takes `c` back — whoever else held it hears `joined_elsewhere` first, then `c` gets its whole state (`dgWelcome`,
   * resumed). false: the account has none.
   */
  const takeRun = (c: Conn): boolean => {
    const run = runOf(c);
    if (!run) return false;
    if (run.holder && run.holder !== c) run.holder.send({ t: 'error', code: 'joined_elsewhere' });
    dungeons!.take(c, run);
    return true;
  };
  /** Appendix (連上): a run of my account that NO connection holds takes this connection back (as an offline match seat). */
  const takeOfflineRun = (c: Conn): boolean => {
    const run = runOf(c);
    if (!run || run.holder !== null) return false;
    dungeons!.take(c, run);
    return true;
  };
  /** A key's offline seat, public or private, takes this connection back (its welcome is sent); else an offline player run. */
  const resumeSeat = (c: Conn) => matchmaker.resume(c) || rooms.resume(c) || takeOfflineRun(c);
  // docs/SPEC-mail-ops.md §1.8: every open connection of the accounts concerned (null: every connection with an account) hears `mail`.
  const offMail = auth.onMail?.((ids) => {
    for (const c of conns) {
      const u = c.meta?.userId;
      if (typeof u === 'number' && (ids === null || ids.includes(u))) c.send({ t: 'mail' });
    }
  });
  // SPEC-name-moderation §1.4: a GM's ban closes the account's open connections (a live match takes it as a disconnect);
  // the `mail` push first makes the page re-read /api/me, which now answers 401 (signed out).
  const offBanned = auth.onBanned?.((id) => {
    for (const c of conns) {
      if (c.meta?.userId !== id) continue;
      c.send({ t: 'mail' });
      c.ws.close(1008, 'banned');
    }
  });

  wss.on('connection', (ws, req) => {
    // docs/SPEC-server-guard.md §1.2: over a cap (global first) → one `error`, closed with 1013; no Conn, no cookie, no seat.
    const ipKey = auth.wsIpKey?.(req) ?? null;
    const full: 'server_full' | 'network_full' | null =
      limits.total > 0 && open >= limits.total ? 'server_full' : ipKey !== null && limits.perIp > 0 && (perIp.get(ipKey) ?? 0) >= limits.perIp ? 'network_full' : null;
    if (full) {
      if (full === 'server_full') health.full++;
      else health.ipFull++;
      ws.on('error', () => {});
      ws.send(encode({ t: 'error', code: full }));
      ws.close(1013, full);
      return;
    }
    open++;
    // §1.5: one log line and one alert when the alert level is reached, then quiet for WS_WARN_EVERY_MS.
    if (limits.warn && open >= limits.warn && Date.now() - warnedAt >= WS_WARN_EVERY_MS) {
      warnedAt = Date.now();
      console.warn(`[ws] warn conns=${open} warn=${limits.warn} cap=${limits.total}`);
      alert(`🟠 typewizard-server 連線數 ${open}，到達示警線 ${limits.warn}（上限 ${limits.total || '不限'}）。接近上限代表該升級機器或調高 WS_MAX_CONNS（docs/OPS.md〈容量〉）。`);
    }
    if (ipKey !== null) perIp.set(ipKey, (perIp.get(ipKey) ?? 0) + 1);
    ws.once('close', () => {
      open--;
      if (ipKey === null) return;
      const n = (perIp.get(ipKey) ?? 1) - 1;
      if (n > 0) perIp.set(ipKey, n);
      else perIp.delete(ipKey);
    });

    const ua = req.headers['user-agent'];
    // v2.39.2 §4.3: the client's id comes with the connection (/ws?cid=…), the key of a public seat without an account.
    const cid = new URL(req.url ?? '', 'http://x').searchParams.get('cid');
    const conn: Conn = {
      ws,
      meta: { clientId: cid && /^[0-9a-f]{16}$/.test(cid) ? cid : null, userAgent: typeof ua === 'string' ? ua.slice(0, 300) : null, userId: null, level: 1 },
      cookie: req.headers.cookie,
      user: null,
      room: null,
      pid: null,
      alive: true,
      guestNick: guestName(),
      drops: 0,
      dropsSince: 0,
      sandbox: null,
      dungeon: null,
      send(msg: S2C) {
        if (ws.readyState === ws.OPEN) ws.send(encode(msg));
      },
      onRoomClosed() {
        conn.room = null;
        conn.pid = null;
      },
      onMatched(room, pid) {
        conn.room = room;
        conn.pid = pid;
      },
    };

    /**
     * …and out of the private room too (join, createRoom / joinRoom, leaveRoom, socket closed).
     * v2.26.3: the room first — it removes me from the match itself, after taking me off its
     * member list, so the "match closed" roomState that may follow is not sent to me.
     */
    const leaveAll = (keepRun = false) => {
      rooms.leave(conn);
      leaveMatch(conn);
      // docs/SPEC-pve-m1-slice.md §2.1: any join, a room, a sandbox or a new run ends the dungeon run
      conn.dungeon?.close();
      conn.dungeon = null;
      // docs/SPEC-pve-entrance.md decision 2: …and lets go of the player run it holds (it plays on, the offline count starts)
      if (!keepRun) dungeons?.release(conn);
    };

    /** docs/SPEC-ranked-bo3.md §4: back to my series under way (from another tab: that tab is taken out, as a public seat is). */
    const backToSeries = () => {
      for (const c of conns) {
        if (!sameAccount(c, conn)) continue;
        dropMatch(c);
        c.send({ t: 'error', code: 'joined_elsewhere' });
      }
      matchmaker.resume(conn);
    };
    /** v2.34.8: one seat per account — this join takes it from the account's other tabs (queue or public match; private rooms stay). */
    const takeSeatFromOtherTabs = () => {
      for (const c of conns) {
        if (!sameAccount(c, conn)) continue;
        if (matchmaker.cancel(c) || (c.room && !rooms.roomOf(c))) {
          dropMatch(c); // the seat goes offline; this tab takes it back just below
          c.send({ t: 'error', code: 'joined_elsewhere' });
        }
      }
    };
    /**
     * docs/SPEC-pve-entrance.md (appendix: 進關 while a public match of the account is live, series included): taken back to
     * it the way `join` does; true if it was. Nothing changes when there is none.
     */
    const backToMatch = (): boolean => {
      if (conn.room && conn.pid && conn.room.phase !== 'ended' && !rooms.roomOf(conn) && conn.room.rewelcome(conn.pid)) return true;
      if (matchmaker.inSeries(conn)) {
        backToSeries();
        return true;
      }
      const seated = (c: Conn) => c.room !== null && c.pid !== null && !rooms.roomOf(c) && isLive(c.room);
      const live = [...conns].some((c) => sameAccount(c, conn) && seated(c)) || matchmaker.liveMatches().some((r) => r.offlineSeat(conn.meta) !== null);
      if (!live) return false;
      leaveAll(true);
      takeSeatFromOtherTabs();
      return matchmaker.resume(conn);
    };
    /** Re-reads the session (a revoked / deleted / renamed account must not keep the identity it had at connect time). */
    const refreshUser = () => {
      if (!conn.user) return;
      conn.user = auth.resolveCookie(conn.cookie);
      conn.meta!.userId = conn.user?.userId ?? null;
    };

    /**
     * docs/SPEC-pve-entrance.md §1.2, §1.8, appendix decision 9: the player path's `enter` — a run directory (docs/SPEC-pve-launch.md §1: the account database) → session → handle → back
     * to a live run or public match → draining → stage open → weapon owned; then a new run (docs/SPEC-no-newcomer-gates.md
     * §1.4: no newcomer refusal).
     */
    const enter = (msg: { stage?: unknown; weapon?: unknown }) => {
      if (!dungeons) return conn.send({ t: 'error', code: 'dungeon_off' });
      refreshUser();
      const user = conn.user;
      if (!user) return conn.send({ t: 'error', code: 'dungeon_no_session' });
      if (user.kind === 'full' && user.handle === null) return conn.send({ t: 'error', code: 'handle_required' });
      if (runOf(conn)) {
        // out of my queue, private room, sandbox and dev run as any start (keeping the run I may hold), then back to the run
        leaveAll(true);
        takeRun(conn);
        return;
      }
      if (backToMatch()) return;
      if (dungeons.draining) return conn.send({ t: 'error', code: 'draining' });
      const stage = msg.stage;
      if (!dungeons.canEnter(stage, dungeons.cleared(user.userId))) return conn.send({ t: 'error', code: 'dungeon_locked' });
      // the current staff (an unknown id reads as the wand, as `join`), one the account owns
      const weapon = parseWeapon(msg.weapon);
      if (!user.weapons.includes(weapon) || !(DUNGEON_WEAPONS as readonly string[]).includes(weapon)) return conn.send({ t: 'error', code: 'weapon_locked', weapon });
      // the account's queue tickets in other tabs are cancelled (they hear joined_elsewhere); this tab leaves everything
      for (const c of conns) if (sameAccount(c, conn) && matchmaker.cancel(c)) c.send({ t: 'error', code: 'joined_elsewhere' });
      // docs/SPEC-pve-launch.md §1: at most START_LIMIT new runs a minute per account (checked last: only a start that would happen counts)
      if (!dungeons.mayStart(user.userId)) return conn.send({ t: 'error', code: 'dungeon_rate_limited' });
      leaveAll();
      dungeons.start(conn, user.userId, stage, weapon as DungeonWeaponId, { nick: user.handle ?? conn.guestNick, level: levelOf(user.xp), cosmetics: user.cosmetics });
    };

    /**
     * Who this connection plays as (shared by join and the room messages): the session is
     * re-resolved; a full account without a handle is refused (null, error sent); the level
     * and cosmetics are fixed now. `weapon` is returned as asked — the caller checks the lock.
     */
    const identify = (msg: { nick?: unknown; weapon?: unknown; clientId?: unknown; phone?: unknown }): (MemberInit & { locked: boolean }) | null => {
      // v2.15: a revoked / deleted / renamed account must not keep the identity it had at connect time.
      if (conn.user) {
        conn.user = auth.resolveCookie(conn.cookie);
        conn.meta!.userId = conn.user?.userId ?? null;
      }
      // A session plays under its handle (msg.nick ignored); a full account without one may not join yet.
      if (conn.user?.kind === 'full' && conn.user.handle === null) {
        conn.send({ t: 'error', code: 'handle_required' });
        return null;
      }
      const nick = conn.user?.handle ?? conn.guestNick;
      conn.meta!.clientId = typeof msg.clientId === 'string' && /^[0-9a-f]{16}$/.test(msg.clientId) ? msg.clientId : null;
      // docs/SPEC-mobile-playable.md §1.8: phone mode, for match_players.phone only (not a boolean / not sent: unknown).
      conn.meta!.phone = typeof msg.phone === 'boolean' ? msg.phone : null;
      const weapon = parseWeapon(msg.weapon);
      // v2.16: the level is fixed at join for the whole match (no session: level 1).
      conn.meta!.level = conn.user ? levelOf(conn.user.xp) : 1;
      // v2.28: and the hidden rating the matchmaker groups by (no session: 1000).
      conn.meta!.rating = conn.user?.rating ?? RATING_START;
      // docs/SPEC-newbie-bot.md: and, for a new account, how fast it really types (the fill bot keeps up with it)
      conn.meta!.ratingDev = conn.user?.ratingDev;
      // docs/SPEC-mobile-playable.md §1.8: …of this join's kind of device (phone mode, else the others)
      conn.meta!.recentWpm = conn.user?.recentWpm?.[conn.meta!.phone === true ? 'phone' : 'desktop'] ?? [];
      // docs/SPEC-newcomer-path.md §1.5: and whether it has fewer than NEWCOMER_MATCHES rated duels (no session: false)
      conn.meta!.newcomer = conn.user?.newcomer ?? false;
      // docs/SPEC-game-guide.md §1.2: and which game-guide match its casual duel is (no session: 0, none)
      conn.meta!.guide = conn.user?.guide ?? 0;
      // docs/SPEC-trophies.md: the arena (fill bot ease and level) and the trophies the match intro shows (no session: none)
      conn.meta!.arena = conn.user?.arena;
      conn.meta!.trophies = conn.user?.trophies ?? undefined;
      // docs/SPEC-ranked-bo3.md §2: the weapons a ranked series lets it pick (no session: all)
      conn.meta!.weapons = conn.user?.weapons;
      // v2.18: so are the equipped cosmetics (no session: none).
      return { nick, weapon, level: conn.meta!.level, cosmetics: conn.user?.cosmetics ?? NO_COSMETICS, locked: !unlocked(weapon) };
    };
    /** v2.18 §3.3: a session may only use an unlocked weapon (no session: no gate). */
    const unlocked = (w: WeaponId) => !conn.user || conn.user.weapons.includes(w);
    /** v2.19: rooms do not refuse a locked weapon — it falls back to the wand, with the usual error. */
    const roomIdentity = (msg: { nick?: unknown; weapon?: unknown; clientId?: unknown; phone?: unknown }): MemberInit | null => {
      const id = identify(msg);
      if (!id) return null;
      const { locked, ...init } = id;
      if (!locked) return init;
      conn.send({ t: 'error', code: 'weapon_locked', weapon: init.weapon });
      return { ...init, weapon: 'wand' };
    };

    conn.user = auth.resolveCookie(conn.cookie);
    conn.meta!.userId = conn.user?.userId ?? null;
    conns.add(conn);
    // v2.39.2 §4.4: an offline seat of mine in a live match takes this connection back (SPEC-room-seat: private ones too).
    resumeSeat(conn);
    ws.on('pong', () => (conn.alive = true));
    // SPEC-ws-hardening §2: a frame over maxPayload (or any malformed one) is an 'error' here, then 'close' — unhandled,
    // it would take the whole process down.
    ws.on('error', () => {});

    const key = String(++seq);
    ws.on('message', (data) => {
      // SPEC-ws-hardening §3: over the bucket → dropped before decoding; dropping on and on → closed.
      const now = Date.now();
      if (!limiter.take('ws', key, now)) {
        health.dropped++;
        if (now - conn.dropsSince > DROP_WINDOW_MS) {
          conn.dropsSince = now;
          conn.drops = 0;
        }
        if (++conn.drops > DROP_CLOSE && ws.readyState === ws.OPEN) {
          health.closedRate++;
          ws.close(1008, 'rate');
        }
        return;
      }
      let t = '?';
      try {
        const msg = decode<C2S>(data.toString());
        if (!msg) return;
        t = String(msg.t).slice(0, 20);
        onMessage(msg);
      } catch (err) {
        // SPEC-ws-hardening §5.2: only this connection goes (the close path keeps a public seat, as any disconnect).
        health.msgErrors++;
        console.error(`[ws] message error ${t}`, err);
        ws.close(1011);
      }
    });

    const onMessage = (msg: C2S) => {
      switch (msg.t) {
        case 'join': {
          // v2.39.2 §3.2: already seated in a live public match (START pressed during the match-found animation):
          // the seat's welcome again — leaving it would leave the opponent alone.
          if (conn.room && conn.pid && conn.room.phase !== 'ended' && !rooms.roomOf(conn) && conn.room.rewelcome(conn.pid)) break;
          // docs/SPEC-ranked-bo3.md §4: a key with a seat in a series under way goes back to it (from another tab: that tab is taken
          // out, as a public seat is)
          if (matchmaker.inSeries(conn)) {
            backToSeries();
            break;
          }
          // docs/SPEC-pve-entrance.md §1.8: my account's live player run takes this connection back instead (no ticket)
          refreshUser();
          if (runOf(conn)) {
            leaveAll(true);
            takeRun(conn);
            break;
          }
          leaveAll();
          const mode = typeof msg.mode === 'string' && Object.hasOwn(MODES, msg.mode) ? msg.mode : 'duel';
          const id = identify(msg);
          if (!id) break;
          if (id.locked) {
            conn.send({ t: 'error', code: 'weapon_locked', weapon: id.weapon });
            break;
          }
          takeSeatFromOtherTabs();
          // SPEC-match-lifecycle §2.2: one key, one public seat — a live match of mine (left, dropped, or just taken
          // from my other tab above) takes this connection back instead of a new queue ticket.
          if (matchmaker.resume(conn)) break;
          // docs/SPEC-ranked-season.md §2, §3.2: a ranked duel needs RANKED_MIN_WEAPONS weapons and a season; the first one of the
          // season takes the starting trophies (no session: no limit, as weapons)
          const ranked = msg.ranked === true && mode === 'duel';
          if (ranked && conn.user) {
            const rank = conn.user.weapons.length >= RANKED_MIN_WEAPONS ? (auth.placeRanked?.(conn.user.userId) ?? null) : null;
            if (!rank) {
              conn.send({ t: 'error', code: 'ranked_locked' });
              break;
            }
            conn.meta!.trophies = rank.trophies;
            conn.meta!.arena = rank.arena;
          }
          matchmaker.join(conn, id.nick, mode, id.weapon, Date.now(), id.cosmetics, msg.humansOnly === true, ranked);
          break;
        }
        case 'createRoom': {
          leaveAll();
          const init = roomIdentity(msg);
          if (init) rooms.create(conn, init, { settings: msg.settings, practice: msg.practice === true });
          break;
        }
        case 'joinRoom': {
          // Already in that room (a re-sent joinRoom): just the state again, no seat change.
          const cur = rooms.roomOf(conn);
          if (cur && cur.code === normalizeRoomCode(msg.code)) {
            rooms.resend(conn);
            break;
          }
          const init = roomIdentity(msg);
          if (!init) break;
          leaveAll(); // v2.27: room first, then the match (as leaveAll) — no stale roomState from the old room
          rooms.join(conn, msg.code, init);
          break;
        }
        case 'leaveRoom':
          leaveAll();
          break;
        case 'roomSettings':
          rooms.setSettings(conn, msg.settings);
          break;
        case 'roomBot':
          rooms.bot(conn, msg);
          break;
        case 'roomWeapon': {
          const w = parseWeapon(msg.weapon);
          if (!unlocked(w)) {
            conn.send({ t: 'error', code: 'weapon_locked', weapon: w });
            rooms.setWeapon(conn, 'wand');
          } else rooms.setWeapon(conn, w);
          break;
        }
        case 'roomReady':
          rooms.setReady(conn, msg.ready);
          break;
        case 'roomSeat':
          rooms.setSeat(conn, msg.seat);
          break;
        case 'roomKick':
          rooms.kick(conn, msg.id);
          break;
        case 'roomCosmetics':
          // docs/SPEC-room-spectate.md §1.7: the account's equipped cosmetics, read again (nothing from the client is trusted)
          if (!conn.user) break;
          conn.user = auth.resolveCookie(conn.cookie);
          conn.meta!.userId = conn.user?.userId ?? null;
          if (conn.user) rooms.setCosmetics(conn, conn.user.cosmetics);
          break;
        case 'startRoom':
          rooms.start(conn);
          break;
        case 'cancel':
          matchmaker.cancel(conn);
          break;
        case 'queueWeapon': {
          // docs/SPEC-queue-weapon.md: change the queued ticket's weapon (not queued: nothing)
          const w = parseWeapon(msg.weapon);
          if (!unlocked(w)) conn.send({ t: 'error', code: 'weapon_locked', weapon: w });
          else matchmaker.setWeapon(conn, w);
          break;
        }
        case 'pickWeapon': {
          // docs/SPEC-ranked-bo3.md §2: this game's weapon in a series (an unlocked one; the series refuses one already used)
          const w = parseWeapon(msg.weapon);
          if (!unlocked(w)) conn.send({ t: 'error', code: 'weapon_locked', weapon: w });
          else matchmaker.pickWeapon(conn, w);
          break;
        }
        case 'ready':
          if (conn.room && conn.pid) conn.room.handleReady(conn.pid);
          else conn.sandbox?.ready();
          break;
        case 'input': {
          const run = dungeons?.heldBy(conn);
          if (conn.room && conn.pid) conn.room.handleInput(conn.pid, msg.text, Number(msg.cts) || 0);
          else if (run) run.input(msg.text, Number(msg.cts) || 0);
          else if (conn.dungeon) conn.dungeon.input(msg.text, Number(msg.cts) || 0);
          else conn.sandbox?.input(msg.text, Number(msg.cts) || 0);
          break;
        }
        case 'submit': {
          const run = dungeons?.heldBy(conn);
          if (conn.room && conn.pid) conn.room.handleSubmit(conn.pid, msg.text, Number(msg.cts) || 0);
          else if (run) run.submit(msg.text, Number(msg.cts) || 0);
          else if (conn.dungeon) conn.dungeon.submit(msg.text, Number(msg.cts) || 0);
          else conn.sandbox?.submit(msg.text, Number(msg.cts) || 0);
          break;
        }
        case 'sandbox':
          if (process.env.SANDBOX !== '1') {
            conn.send({ t: 'error', code: 'sandbox_off' });
            break;
          }
          if (msg.op === 'start') leaveAll(); // out of any queue, match or private room first
          conn.sandbox ??= new Sandbox(conn, matchmaker.lists.std);
          conn.sandbox.handle(msg as unknown as Record<string, unknown>);
          break;
        case 'dungeon': {
          // docs/SPEC-pve-entrance.md: the player path (docs/SPEC-pve-launch.md §1: whenever there is an account database)
          if (msg.op === 'enter') {
            enter(msg);
            break;
          }
          if (msg.op === 'abandon') {
            const run = dungeons?.heldBy(conn);
            if (!dungeons) conn.send({ t: 'error', code: 'dungeon_off' });
            else if (!run) conn.send({ t: 'error', code: 'no_seat' });
            else run.abandon();
            break;
          }
          // the dev path (DUNGEON=1): never touches a player run — its `leave` and `set` only reach this connection's dev run
          if (process.env.DUNGEON !== '1') {
            conn.send({ t: 'error', code: 'dungeon_off' });
            break;
          }
          if (msg.op === 'start') {
            const start = parseDungeonStart(msg as unknown as Record<string, unknown>);
            if (!start) break; // §3.3: an unknown stage or weapon is ignored, no answer
            leaveAll(); // out of any queue, match, private room, sandbox or earlier run first
            // the account's level (no session: 1) and its equipped cosmetics, read again; weapons are not checked (dev only)
            if (conn.user) {
              conn.user = auth.resolveCookie(conn.cookie);
              conn.meta!.userId = conn.user?.userId ?? null;
            }
            const wizard = { nick: conn.user?.handle ?? conn.guestNick, level: conn.user ? levelOf(conn.user.xp) : 1, cosmetics: conn.user?.cosmetics ?? NO_COSMETICS };
            conn.dungeon = new DungeonSession(conn, matchmaker.lists.std, start, wizard);
          } else if (msg.op === 'leave') {
            conn.dungeon?.close();
            conn.dungeon = null;
          } else conn.dungeon?.handle(msg as unknown as Record<string, unknown>);
          break;
        }
        case 'resume': {
          // v2.39.2 §4.4: the client was in a match when its socket dropped. If the server has not seen the old socket die
          // yet (half-open, up to the 30 s heartbeat) my seat still looks connected: take it over — same key as Room.offlineSeat.
          if (conn.room && conn.pid) break; // already seated (taken back at connect)
          // docs/SPEC-pve-entrance.md: my account's live player run — already mine: nothing; else taken over (the old one, even
          // if it still looks connected, hears joined_elsewhere)
          if (dungeons?.heldBy(conn)) break;
          refreshUser();
          if (takeRun(conn)) break;
          const me = conn.meta!;
          const mine = (c: Conn) => (c.meta!.userId !== null ? c.meta!.userId === me.userId : c.meta!.clientId !== null && c.meta!.clientId === me.clientId);
          for (const c of conns) {
            if (c === conn || !c.room || !c.pid || c.room.phase === 'ended' || !mine(c)) continue;
            // SPEC-room-seat §2.3: the old socket counts as dropped (a private member keeps its place in the room).
            rooms.drop(c);
            dropMatch(c);
            conns.delete(c);
            c.ws.terminate();
          }
          if (!resumeSeat(conn)) conn.send({ t: 'error', code: 'no_seat' });
          break;
        }
        case 'leave':
          leaveMatch(conn); // SPEC-room-seat: a surrender while the match is live; the private room stays (the client goes back to it)
          break;
        case 'ping':
          conn.send({ t: 'pong', n: msg.n, st: Date.now() });
          if (conn.room && conn.pid && msg.rtt !== undefined) conn.room.handleRtt(conn.pid, Number(msg.rtt));
          break;
      }
    };

    ws.on('close', () => {
      conns.delete(conn);
      // SPEC-room-seat §2.3: a disconnect, not a surrender — the live seat stays offline, a private member stays in its room.
      rooms.drop(conn);
      dropMatch(conn);
      conn.sandbox?.close();
      conn.dungeon?.close();
      // docs/SPEC-pve-entrance.md §1.8: a disconnect — the player run plays on without me (given up after OFFLINE_ABANDON_MS)
      dungeons?.release(conn);
    });
  });

  // Drop dead sockets (no pong within 30s).
  const heartbeat = setInterval(() => {
    for (const c of conns) {
      if (!c.alive) {
        c.ws.terminate();
        continue;
      }
      c.alive = false;
      c.ws.ping();
    }
  }, 30_000);
  heartbeat.unref();
  const healthLog = setInterval(() => {
    if (!conns.size && !health.dropped && !health.closedRate && !health.msgErrors && !roomHealth.aborted && !health.full && !health.ipFull) return;
    console.log(
      `[ws] conns=${conns.size} dropped=${health.dropped} closed_rate=${health.closedRate} msg_errors=${health.msgErrors} rooms_aborted=${roomHealth.aborted} full=${health.full} ip_full=${health.ipFull}`,
    );
    health.dropped = health.closedRate = health.msgErrors = roomHealth.aborted = health.full = health.ipFull = 0;
  }, 60_000);
  healthLog.unref();
  wss.on('close', () => {
    offMail?.();
    offBanned?.();
    clearInterval(heartbeat);
    clearInterval(healthLog);
    rooms.closeAll();
  });
  return wss;
}
