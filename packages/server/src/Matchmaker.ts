import { guideWordList, MATCH_LEVEL_RELAX_MS, MATCH_RATING_GAP, MATCH_RATING_GAP_MAX, RANKED_TROPHY_GAP, arenaBotLevel, rankBotWpm, arenaEase, MODES, NO_COSMETICS, TICK_MS, WORD_TIERS, wordListId, type Cosmetics, type GameMode, type WeaponId, type WordListPick, type GuideMatch } from '@typewizard/shared';
import type { MatchSink } from './db/sink.js';
import { Room, genId, type Client, type SeriesHook } from './Room.js';
import { Series } from './Series.js';
import { BOT_WPM_JITTER, BOT_WPM_MAX, BOT_WPM_MIN, NEWBIE_RD, RATING_START, botWpmFor, newbieFloorWpm, rankedTierRange } from './rating.js';
import { guideWords, resolveWordList, type WordLists } from './words.js';

export interface QueueClient extends Client {
  /** The client has been seated; its `welcome` has just been sent. */
  onMatched(room: Room, pid: string): void;
}

interface Ticket {
  client: QueueClient;
  nick: string;
  weapon: WeaponId;
  joinedAt: number;
  /** v2.16: level at join (client.meta.level, default 1). */
  level: number;
  /** v2.28: hidden rating at join (client.meta.rating, default 1000). */
  rating: number;
  /** docs/SPEC-newbie-bot.md: a new account's recent real WPM (empty: the rating alone decides the fill bot). */
  recentWpm: number[];
  /** docs/SPEC-trophies.md: the arena (the fill bot's ease and level) and the trophies (the fill bot shows some near them). */
  arena: number;
  trophies: number | null;
  /** v2.18: equipped cosmetics at join. */
  cosmetics: Cosmetics;
  /** v2.20: never bot-filled; waits for real players however long it takes. */
  humansOnly: boolean;
  /** v2.34.8: the account (client.meta.userId); tickets of the same account never group. */
  userId: number | null;
  /**
   * docs/SPEC-newcomer-path.md §1.5: a duel ticket of an account with fewer than NEWCOMER_MATCHES rated duels (client.meta.newcomer).
   * Unless humansOnly, such a ticket is bot-filled at join and never queued, so a queued ticket with it set is always humansOnly.
   */
  newcomer: boolean;
  /** docs/SPEC-ranked-season.md §1: a ranked duel ticket — groups only with ranked tickets, by trophies (§4.3); its fill bot follows the trophies (§4.1). */
  ranked: boolean;
  /**
   * docs/SPEC-game-guide.md §1.2 (docs/SPEC-first-match-teaches.md §1.1): which game-guide match a public casual duel (not
   * ranked, not humansOnly) is — the account's (client.meta.guide), or GUIDE_ALWAYS's for any such duel; 0: none. A guide
   * ticket is seated alone at join in a guide room, never queued.
   */
  guide: GuideMatch | 0;
}

export interface MatchmakerOptions {
  /**
   * true (default): rooms and the queue run on real timers.
   * false: nothing ticks by itself; call `tick(now)` (tests with a fake clock).
   */
  realtime?: boolean;
  /** Where finished matches go (v2.12: the server's SQLite sink; tests pass none). */
  sink?: MatchSink | null;
  /** v2.29: draws the duel's word tier and the fill bot's ± BOT_WPM_JITTER WPM (default Math.random; tests pass a fixed sequence). */
  rng?: () => number;
  /**
   * docs/SPEC-game-guide.md §1.1: every public casual duel (one human + a fill bot) is game-guide match n, whatever the account
   * (test servers; default: env GUIDE_ALWAYS=1|2|3; 0: off).
   */
  guideAlways?: GuideMatch | 0;
}

/** docs/SPEC-game-guide.md §1.1: GUIDE_ALWAYS=1|2|3 (anything else: 0, off). */
function envGuideAlways(): GuideMatch | 0 {
  const v = process.env.GUIDE_ALWAYS;
  return v === '1' || v === '2' || v === '3' ? (Number(v) as GuideMatch) : 0;
}

/** SPEC-match-lifecycle §3.1: how long a restart waits for live matches (the longest is about 190 s). */
export const DRAIN_MAX_MS = 200_000;

/**
 * SPEC-match-lifecycle §3.1–§3.2: one check of a drain that started at `startedAt` — `left`: matches still live
 * (0: the process may exit). From DRAIN_MAX_MS on, or with `force` (a second signal), the live ones are aborted.
 * docs/SPEC-pve-entrance.md §1.8: live player dungeon runs are waited for and aborted the same way.
 */
export function drainStep(live: readonly { abort(now: number): void }[], startedAt: number, now: number, force = false): { left: number; aborted: number } {
  if (!force && now - startedAt < DRAIN_MAX_MS) return { left: live.length, aborted: 0 };
  for (const r of live) r.abort(now);
  return { left: 0, aborted: live.length };
}

/** A room still counting down or playing (an ended one only shows its results). */
export const isLive = (r: Room): boolean => !r.closed && r.phase !== 'ended';

/** v2.29: a single list as WordLists (std and every tier the same words) — tests and sims. */
export function singleWordLists(words: readonly string[]): WordLists {
  const w = [...words];
  return { std: w, tier0: w, tiers: Array.from({ length: WORD_TIERS }, () => w), v7000: null, first2: w, first3: w };
}

/**
 * Per-mode queues. A room is only created once a ticket can be grouped with
 * `minPlayers` players (or it waited `botFillAfterMs`, then bots fill the gap),
 * and the whole group is seated at once so everybody gets `welcome` together.
 * v2.17.1 (three phases, by each ticket's own wait): 0–4 s only players within
 * MATCH_RATING_GAP rating (v2.28; levels before); from MATCH_LEVEL_RELAX_MS anyone; from
 * botFillAfterMs every human still queued is taken first, bots fill the rest.
 * docs/SPEC-newcomer-path.md §1.5: a newcomer's duel (fewer than NEWCOMER_MATCHES rated duels, not humansOnly)
 * skips all of that — it is bot-filled at join and never queued.
 */
export class Matchmaker {
  private readonly rooms = new Map<string, Room>();
  private readonly queues: Record<GameMode, Ticket[]> = { duel: [], ffa: [] };
  /** docs/SPEC-ranked-bo3.md: ranked series under way (between games and in them). */
  private readonly series = new Set<Series>();
  /** v2.19: shared with the RoomDirectory (attachWebSocket builds one from these by default). */
  readonly realtime: boolean;
  readonly sink: MatchSink | null;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Time of the previous queue tick (to re-announce tickets that just relaxed). */
  private lastQueueTick: number | null = null;
  /** v2.29: the built-in lists; FFA plays `lists.std`. */
  readonly lists: WordLists;
  /** v2.29: tiers 2..WORD_TIERS resolved once (`tierWords[t]`; ranked duels draw from these). */
  private readonly tierWords = new Map<number, readonly string[]>();
  private readonly rng: () => number;
  /** docs/SPEC-game-guide.md §1.1 (MatchmakerOptions.guideAlways). */
  private readonly guideAlways: GuideMatch | 0;
  /** SPEC-match-lifecycle §3.1: the server is restarting — no new matches (`resume` still works). */
  private draining = false;

  constructor(
    /** loadWordLists(); a plain array is wrapped with singleWordLists (tests). */
    lists: WordLists | readonly string[],
    opts: MatchmakerOptions = {},
  ) {
    this.lists = Array.isArray(lists) ? singleWordLists(lists as readonly string[]) : (lists as WordLists);
    for (let t = 2; t <= WORD_TIERS; t++) {
      const w = resolveWordList({ kind: 'tier', from: t, to: t }, this.lists);
      if (!w || !w.length) throw new Error(`word tier ${t} is empty`);
      this.tierWords.set(t, w);
    }
    this.rng = opts.rng ?? Math.random;
    this.guideAlways = opts.guideAlways ?? envGuideAlways();
    this.realtime = opts.realtime ?? true;
    this.sink = opts.sink ?? null;
    if (this.realtime) {
      this.timer = setInterval(() => this.tickQueues(Date.now()), TICK_MS * 2);
      this.timer.unref?.();
    }
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  roomList(): Room[] {
    return [...this.rooms.values()];
  }

  queueLength(mode: GameMode): number {
    return this.queues[mode].length;
  }

  join(client: QueueClient, nick: string, mode: GameMode, weapon: WeaponId, now = Date.now(), cosmetics: Cosmetics = NO_COSMETICS, humansOnly = false, ranked = false): void {
    this.cancel(client, now);
    if (this.draining) {
      client.send({ t: 'error', code: 'draining' });
      return;
    }
    const cfg = MODES[mode];
    // FFA rooms still counting down take late joiners directly.
    if (cfg.lateJoin) {
      for (const r of this.rooms.values()) {
        if (r.mode === mode && r.isJoinable) {
          const p = r.addHuman(client, nick, weapon, now, cosmetics);
          client.onMatched(r, p.id);
          return;
        }
      }
    }
    const ticket: Ticket = { client, nick, weapon, joinedAt: now, level: client.meta?.level ?? 1, rating: client.meta?.rating ?? RATING_START, recentWpm: (client.meta?.ratingDev ?? 0) > NEWBIE_RD ? (client.meta?.recentWpm ?? []) : [], arena: client.meta?.arena ?? 1, trophies: client.meta?.trophies ?? null, cosmetics, humansOnly, userId: client.meta?.userId ?? null, newcomer: mode === 'duel' && client.meta?.newcomer === true, ranked: mode === 'duel' && ranked, guide: mode === 'duel' && !ranked && !humansOnly ? this.guideAlways || (client.meta?.guide ?? 0) : 0 };
    // docs/SPEC-game-guide.md §1.2: a game-guide match is seated at join with its bot, like a newcomer's duel (it is one too).
    if (ticket.guide) {
      this.seatGroup(mode, [ticket], now);
      return;
    }
    // docs/SPEC-newcomer-path.md §1.5: a newcomer's duel opens with a fill bot right now — it never looks at the queued
    // humans and never enters the queue (so nobody queued is ever grouped with it). humansOnly keeps queueing.
    if (ticket.newcomer && !humansOnly && !ticket.ranked) {
      this.seatGroup(mode, [ticket], now);
      return;
    }
    this.queues[mode].push(ticket);
    this.announce(mode, now);
    this.tryMatch(mode, now, false);
  }

  /** docs/SPEC-queue-weapon.md: the queued client's ticket plays `weapon` from now on (its place and wait are kept); true if it is queued. */
  setWeapon(client: QueueClient, weapon: WeaponId): boolean {
    for (const q of Object.values(this.queues)) {
      const t = q.find((x) => x.client === client);
      if (t) {
        t.weapon = weapon;
        return true;
      }
    }
    return false;
  }

  /** Removes the client from every queue (cancel or disconnect). */
  cancel(client: QueueClient, now = Date.now()): boolean {
    let removed = false;
    for (const mode of Object.keys(this.queues) as GameMode[]) {
      const q = this.queues[mode];
      const i = q.findIndex((t) => t.client === client);
      if (i >= 0) {
        q.splice(i, 1);
        removed = true;
        this.announce(mode, now);
      }
    }
    return removed;
  }

  /** docs/SPEC-ranked-bo3.md §4: `client`'s key holds a seat in a series under way (a start pressed again takes it back). */
  inSeries(client: QueueClient): boolean {
    for (const s of this.series) if (s.holds(client)) return true;
    return false;
  }

  /** docs/SPEC-ranked-bo3.md §2: this game's weapon; false: no series pick for it, or not allowed. */
  pickWeapon(client: QueueClient, weapon: WeaponId, now = Date.now()): boolean {
    for (const s of this.series) if (s.holds(client)) return s.pickWeapon(client, weapon, now);
    return false;
  }

  /** docs/SPEC-ranked-bo3.md §4: the leave button between games gives up the series; true if it did. */
  leaveSeries(client: QueueClient, now = Date.now()): boolean {
    for (const s of [...this.series]) if (s.holds(client)) return s.surrender(client, now);
    return false;
  }

  /** The connection is gone: its series seat stays, offline. */
  dropSeries(client: QueueClient): void {
    for (const s of this.series) s.drop(client);
  }

  /** v2.39.2 §4.4: a new connection holding the key to an offline seat (Room.offlineSeat) takes it back; true if it did. */
  resume(client: QueueClient, now = Date.now()): boolean {
    // docs/SPEC-ranked-bo3.md §4: a series first (its pick, its gap, or its live game's seat)
    for (const s of this.series) if (s.resume(client, now)) return true;
    for (const r of this.rooms.values()) {
      const pid = r.offlineSeat(client.meta);
      if (pid === null) continue;
      r.attach(pid, client, now);
      client.onMatched(r, pid);
      return true;
    }
    return false;
  }

  /** Fake-clock driver: advances queues and (in non-realtime mode) every room. */
  tick(now: number): void {
    this.tickQueues(now);
    if (!this.realtime) for (const r of [...this.rooms.values()]) r.tickSafely(now);
    if (!this.realtime) for (const s of [...this.series]) s.tick(now);
  }

  /** SPEC-match-lifecycle §3.1: stop matchmaking — every queued ticket gets `draining`, and so does every later join. */
  drain(): void {
    this.draining = true;
    for (const q of Object.values(this.queues)) for (const t of q.splice(0)) t.client.send({ t: 'error', code: 'draining' });
    for (const s of [...this.series]) s.drain();
  }

  /** Public matches still counting down or playing (the drain waits for these). */
  liveMatches(): Room[] {
    return [...this.rooms.values()].filter(isLive);
  }

  closeAll(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const r of [...this.rooms.values()]) r.close();
    this.series.clear();
  }

  private tickQueues(now: number): void {
    if (this.realtime) for (const s of [...this.series]) s.tick(now);
    const prev = this.lastQueueTick ?? now;
    this.lastQueueTick = now;
    for (const mode of Object.keys(this.queues) as GameMode[]) {
      this.tryMatch(mode, now, true);
      // v2.17.1: a ticket that crossed MATCH_LEVEL_RELAX_MS since the last tick
      // sees a different compatible count (rooms opened above already announced).
      const crossed = (t: Ticket) => prev - t.joinedAt < MATCH_LEVEL_RELAX_MS && now - t.joinedAt >= MATCH_LEVEL_RELAX_MS;
      if (this.queues[mode].some(crossed)) this.announce(mode, now);
    }
  }

  /** Tickets `anchor` may be grouped with (itself first, then queue order). */
  private compatible(mode: GameMode, q: readonly Ticket[], anchor: Ticket, now: number): Ticket[] {
    const relaxed = now - anchor.joinedAt >= MATCH_LEVEL_RELAX_MS;
    // v2.34.8: never the same account (relaxed too); null = no account, no limit.
    const same = (t: Ticket) => t.userId !== null && t.userId === anchor.userId;
    // docs/SPEC-match-limits.md §4: a relaxed duel still stays within MATCH_RATING_GAP_MAX (unless both wait for humans only)
    // docs/SPEC-ranked-season.md §4.3: ranked only with ranked, within RANKED_TROPHY_GAP trophies (never relaxed)
    const within = (t: Ticket) => {
      if (t.ranked !== anchor.ranked) return false;
      if (anchor.ranked) return Math.abs((t.trophies ?? 0) - (anchor.trophies ?? 0)) <= RANKED_TROPHY_GAP;
      const gap = Math.abs(t.rating - anchor.rating);
      if (!relaxed) return gap <= MATCH_RATING_GAP;
      return mode !== 'duel' || (anchor.humansOnly && t.humansOnly) || gap <= MATCH_RATING_GAP_MAX;
    };
    return [anchor, ...q.filter((t) => t !== anchor && !same(t) && within(t))];
  }

  /** Opens every room the queue allows now (oldest tickets first); true if any was created. */
  private tryMatch(mode: GameMode, now: number, allowBotFill: boolean): boolean {
    let any = false;
    for (;;) {
      const q = this.queues[mode];
      let opened = false;
      for (const anchor of q) {
        if (this.tryAnchor(mode, anchor, now, allowBotFill)) {
          opened = true;
          break;
        }
      }
      if (!opened) break;
      any = true;
    }
    return any;
  }

  /** A room around `anchor`: full with compatible players, or bot-filled once it waited botFillAfterMs. */
  private tryAnchor(mode: GameMode, anchor: Ticket, now: number, allowBotFill: boolean): boolean {
    const cfg = MODES[mode];
    const q = this.queues[mode];
    const candidates = this.compatible(mode, q, anchor, now);
    const full = candidates.length >= cfg.minPlayers;
    const timedOut = allowBotFill && !anchor.humansOnly && now >= anchor.joinedAt + cfg.botFillAfterMs;
    if (!full && !timedOut) return false;
    // Humans before bots: this relies on MATCH_LEVEL_RELAX_MS <= botFillAfterMs,
    // so by the time bots are added `candidates` is already relaxed and holds
    // every human in the queue it may meet (v2.17.1; the inequality is asserted in test/data/progression.test.ts;
    // a duel: those within MATCH_RATING_GAP_MAX).

    const group = candidates.slice(0, cfg.maxPlayers);
    for (const t of group) q.splice(q.indexOf(t), 1);
    this.seatGroup(mode, group, now);
    if (q.length) this.announce(mode, now);
    return true;
  }

  /** Opens a room for `group` (already out of the queue), fills the empty seats with bots and seats everyone. */
  private seatGroup(mode: GameMode, group: Ticket[], now: number): void {
    const cfg = MODES[mode];
    const mean = group.reduce((a, t) => a + t.rating, 0) / group.length;
    // v2.29 §1.1: a public duel draws one tier from rankedTierRange(mean of the humans' rating), uniformly (docs/SPEC-match-limits.md);
    // FFA is not rated and keeps the standard list.
    const drawTier = (): WordListPick => {
      if (mode !== 'duel') return { kind: 'std' };
      const { from, to } = rankedTierRange(mean);
      const tier = from + Math.min(to - from, Math.floor(this.rng() * (to - from + 1)));
      return { kind: 'tier', from: tier, to: tier };
    };
    const ranked = group[0]!.ranked;
    const bots = Math.max(0, cfg.minPlayers - group.length);
    // v2.28 §1.3: a duel's fill bot types at the break-even WPM of the group's mean rating, ±5; v2.33.8: of the mean − the ease (docs/SPEC-trophies.md: the arena's), ± BOT_WPM_JITTER (2)
    // (FFA is not rated: its bots keep the random BOT_WPMS).
    // docs/SPEC-newbie-bot.md: one new account alone keeps a bot at least as fast as its recent matches say
    // docs/SPEC-trophies.md §1.5 / §1.7: the fill bot's ease and level follow the (mean) arena; its trophies are near the humans'
    const arena = Math.round(group.reduce((a, t) => a + t.arena, 0) / group.length);
    const ease = arenaEase(arena);
    const shown = group.filter((t) => t.trophies !== null);
    const fillTrophies = shown.length ? shown.reduce((a, t) => a + t.trophies!, 0) / shown.length : undefined;
    // docs/SPEC-newbie-bot.md's floor is for casual duels only (ranked: the speed table below)
    const floor = !ranked && group.length === 1 ? newbieFloorWpm(group[0]!.recentWpm, ease) : null;
    // docs/SPEC-rank-speed-table.md §1.1: a ranked fill bot types the speed table's WPM at the humans' (mean) trophies, no ease
    const base = ranked ? Math.round(rankBotWpm(group.reduce((a, t) => a + (t.trophies ?? 0), 0) / group.length)) : Math.max(botWpmFor(mean - ease), floor ?? 0);
    const fillWpm = mode === 'duel' ? Math.min(BOT_WPM_MAX, Math.max(BOT_WPM_MIN, base + Math.floor(this.rng() * (2 * BOT_WPM_JITTER + 1)) - BOT_WPM_JITTER)) : undefined;
    const fillLevel = mode === 'duel' ? arenaBotLevel(arena, this.rng) : undefined;
    if (ranked) {
      // docs/SPEC-ranked-bo3.md: a ranked duel is a series — it opens each game's room itself (a fresh word tier each game, §8.4)
      const bot = bots ? { wpm: fillWpm!, level: fillLevel!, trophies: fillTrophies === undefined ? undefined : Math.max(0, Math.round(fillTrophies + (this.rng() * 2 - 1) * 150)) } : undefined;
      const s = new Series(
        [...group.map((t) => ({ client: t.client, nick: t.nick, weapon: t.weapon, cosmetics: t.cosmetics })), ...(bot ? [{ client: null, nick: '', weapon: 'wand' as const, bot }] : [])],
        {
          openRoom: (hook, at) => this.openRoom(mode, at, drawTier(), true, hook),
          sink: this.sink,
          rng: this.rng,
          onOver: (x) => this.series.delete(x),
        },
        now,
      );
      this.series.add(s);
      console.log(`[series ${s.id}] matched ${group.length} human(s) + ${bots} bot(s)${bot ? ` @ ${bot.wpm} wpm` : ''}`);
      return;
    }
    // docs/SPEC-game-guide.md §1.3 (docs/SPEC-first-match-teaches.md §1.3–§1.4): a game-guide match plays its own words
    // (word_list guideWordList(n)) against the GuideBot (1–2) or the softened fill bot (3; the fill WPM above as for anyone)
    const guide = group.length === 1 ? group[0]!.guide : 0;
    const pick = guide ? null : drawTier();
    const room = pick ? this.openRoom(mode, now, pick, ranked) : this.openGuideRoom(now, guide as GuideMatch);
    const pids = room.seat(group, bots, now, fillWpm, fillLevel, fillTrophies);
    group.forEach((t, i) => t.client.onMatched(room, pids[i]!));
    console.log(`[room ${room.id}] matched ${group.length} human(s) + ${bots} bot(s)${fillWpm && bots ? ` @ ${fillWpm} wpm` : ''} words=${pick ? wordListId(pick) : guideWordList(guide as GuideMatch)}`);
  }

  private openRoom(mode: GameMode, now: number, pick: WordListPick, ranked = false, series?: SeriesHook): Room {
    const words = pick.kind === 'tier' && pick.from === pick.to ? this.tierWords.get(pick.from)! : resolveWordList(pick, this.lists)!;
    return this.track(new Room(genId('r'), mode, words, now, { sink: this.sink, wordList: wordListId(pick), ranked, ...(series ? { series } : {}) }), mode);
  }

  /** docs/SPEC-game-guide.md §1.3: game-guide match `n` — a duel on its words (guideWords), logged as word_list guideWordList(n). */
  private openGuideRoom(now: number, n: GuideMatch): Room {
    return this.track(new Room(genId('r'), 'duel', guideWords(this.lists, n), now, { sink: this.sink, wordList: guideWordList(n), guide: n }), 'duel');
  }

  /** Keeps `room` until it closes (and ticks it in realtime). */
  private track(room: Room, mode: GameMode): Room {
    room.onClosed = (r) => {
      this.rooms.delete(r.id);
      console.log(`[room ${r.id}] closed (${this.rooms.size} rooms open)`);
    };
    this.rooms.set(room.id, room);
    if (this.realtime) room.startTicking();
    console.log(`[room ${room.id}] opened mode=${mode} (${this.rooms.size} rooms open)`);
    return room;
  }

  private announce(mode: GameMode, now: number): void {
    const cfg = MODES[mode];
    const q = this.queues[mode];
    for (const t of q) {
      // v2.17.1: count = players this ticket could be grouped with now (itself included).
      const count = this.compatible(mode, q, t, now).length;
      t.client.send({ t: 'queued', mode, count, needed: cfg.minPlayers, queuedAt: t.joinedAt });
    }
  }
}
