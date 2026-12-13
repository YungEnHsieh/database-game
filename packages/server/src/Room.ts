import {
  ATTACK_BASE,
  KILL_SCORE,
  LIVE_DODGER_CHANCE,
  LIVE_PROFILE,
  MODES,
  NAME_GRACE_MS,
  RAGE_MAX,
  MATCH_INTRO_MS,
  READY_TIMEOUT_MS,
  RAGE_HIT_DEALT,
  RAGE_ULT_BLOCKED,
  RAGE_BLOCKED,
  RAGE_DODGE,
  RAGE_MISS,
  VINE_WAKE_MS,
  VINE_LIFESTEAL,
  RESPAWN_MS,
  RESULTS_MS,
  SCORCH_WAVE_SPEED,
  SHIELD_BREAK_INVULN_MS,
  SHIELD_CD_MS,
  SHIELD_MS,
  SNAPSHOT_INTERVAL_MS,
  SPAWN_SHIELD_MS,
  GUIDE_PROFILE,
  GUIDE3_ATTACK_SCALE,
  type GuideMatch,
  FROST_THAW_SHATTER_DMG,
  FROST_STACK_DECAY_MS,
  FROST_STACKS_TO_FREEZE,
  TELEPORT_CHANNEL_PER_STACK_MS,
  TELEPORT_DELAY_MS,
  TICK_MS,
  TICK_SYNC_INTERVAL_MS,
  WEAPONS,
  WEAPON_IDS,
  isTrialWeapon,
  scaledDamage,
  addRage,
  clearRage,
  attackFor,
  botWeapons,
  hpMaxFor,
  isAllCaps,
  caseKey,
  applyScorch,
  addVineLayer,
  rootAwake,
  burnClearsVines,
  liveGraceNames,
  summarize,
  toMatchRecord,
  sanitizeInput,
  shotArriveMs,
  burstOf,
  burstShare,
  gustCovers,
  gustPower,
  gustReach,
  NO_COSMETICS,
  type BotProfileId,
  type Cosmetics,
  type DeathCause,
  type EndReason,
  type GameMode,
  type Island,
  type MatchEvent,
  type MatchAward,
  type MatchEventBody,
  type MatchMeta,
  type MatchRecord,
  type ModeConfig,
  type Phase,
  type PlayerState,
  type RankEntry,
  type RoomState,
  type S2C,
  type SeriesView,
  type ScorchItem,
  type Shot,
  type WeaponId,
} from '@typewizard/shared';
import { BOT_PROFILES, Bot, parseBotProfile, randomBotName } from './Bot.js';
import { randomBotLooks } from './bot/looks.js';
import {
  addFrostStack,
  clearFrostStacks,
  decideSubmit,
  freezePlayer,
  settleTick,
  type DotAccumulator,
} from './combat.js';
import { NameQueue, generateIslands } from './islands.js';
import { GuideBot } from './GuideBot.js';
import type { MatchSink, StoredMatch } from './db/sink.js';
import { appVersion } from './matchlog.js';

/** Transport abstraction so Room never touches WebSocket directly. */
export interface Client {
  send(msg: S2C): void;
  /** Called when the room is torn down; the client should return to the lobby. */
  onRoomClosed(): void;
  /**
   * Match-log identity of a human connection (v2.10; v2.15: + account id, written to
   * match_players.user_id only; v2.16: + level at join, default 1; v2.28: + hidden rating, matchmaking only;
   * docs/SPEC-mobile-playable.md §1.8: + phone mode as the last join said it (null: not said), match_players.phone only).
   */
  meta?: { clientId: string | null; userAgent: string | null; userId?: number | null; level?: number; rating?: number; ratingDev?: number; recentWpm?: number[]; newcomer?: boolean; /** docs/SPEC-game-guide.md §1.2: which game-guide match its public casual duel is (0: none). */ guide?: GuideMatch | 0; trophies?: number; arena?: number; phone?: boolean | null; /** docs/SPEC-ranked-bo3.md §2: the weapons a series may pick from (no session: all). */ weapons?: WeaponId[] };
}

export interface RoomOptions {
  /** Gets every finished match (v2.12: the server's SQLite sink; tests and simulations pass none). */
  sink?: MatchSink | null;
  /** Profile of fill bots (default: BOT_PROFILE env, else the live bot, LIVE_PROFILE: human4, docs/SPEC-bot-human4.md). */
  botProfile?: BotProfileId;
  /** docs/SPEC-bot-dodger.md §3: the chance a fill bot (`seat`) is the dodger while `botProfile` is the live one (tests set it). */
  dodgerChance?: number;
  /** Gets the finished match's record (v2.11.1: calibration collects them in memory). */
  onRecord?: (rec: MatchRecord) => void;
  /** v2.23: the record's wordList (wordListId of the room's pick; default 'std', the matchmaker's list). */
  wordList?: string;
  /** docs/SPEC-ranked-season.md §1: a ranked public duel (the sink moves trophies only for these). */
  ranked?: boolean;
  /** docs/SPEC-ranked-bo3.md: this room is a game of a ranked series (Series.ts). */
  series?: SeriesHook;
  /**
   * v2.23.1: random source for the island layout, the name queue and the spawn islands (tests pass a
   * seeded one; default: layout and spawns Math.random, names secureRandom).
   */
  rng?: () => number;
  /** docs/SPEC-demo-sandbox.md §1.2: the room's clock (default Date.now; the sandbox's can stand still). */
  clock?: () => number;
  /** docs/SPEC-demo-sandbox.md §1.2: the mode's rules (default MODES[mode]; the sandbox respawns and never times out). */
  cfg?: ModeConfig;
  /**
   * docs/SPEC-game-guide.md §1.1 (docs/SPEC-first-match-teaches.md §1.4): game-guide match n — its fill bot is the GuideBot
   * (1–2: fire staff, slow, weak) or the real fill bot softened (3: §1.5), the snapshot says `guide: n`; every rule of the mode
   * is as usual.
   */
  guide?: GuideMatch;
}

/**
 * docs/SPEC-ranked-bo3.md: how a series game talks to its series — at the end, `game` takes the result before the write (what
 * the write is told: series id, game number, a sweep bonus) and `ended` gets the write's award and returns what each seat's `end`
 * carries (the series as that seat sees it, and the award — the whole series' when it is over); a surrender gives up the series.
 */
export interface SeriesHook {
  game(rec: MatchRecord): NonNullable<StoredMatch['series']>;
  ended(award: MatchAward | null): { award: MatchAward | null; view: (pid: string) => SeriesView };
  surrendered(pid: string): void;
}

/** docs/SPEC-demo-sandbox.md §1.2: what `Room.dev` may do (only the sandbox calls it). */
export type DevOp =
  | { op: 'set'; pid: string; hp?: number; rage?: number; weapon?: WeaponId; frostStacks?: number; shieldCdMs?: number }
  | { op: 'end'; winnerPid: string }
  | { op: 'auto'; on: boolean }
  | { op: 'god'; on: boolean }
  /** docs/SPEC-wind-staff.md §4: a seat played by the bots' AI at this WPM from now on (the sandbox's watch mode). */
  | { op: 'ai'; pid: string; wpm: number };

export interface Seat {
  client: Client;
  nick: string;
  weapon: WeaponId;
  /** v2.18: equipped cosmetics (default none). */
  cosmetics?: Cosmetics;
}

interface Entry {
  state: PlayerState;
  client: Client | null;
  bot: Bot | null;
  /** docs/SPEC-game-guide.md §1.4: the guide bot of game-guide matches 1–2 (then `bot` is null). */
  guideBot?: GuideBot;
  /** docs/SPEC-game-guide.md §1.4: every bolt of this seat flies this long, whatever the distance (the GuideBot's). */
  flightMs?: number;
  dot: DotAccumulator;
  /** Human sent `ready` (bots are always ready). */
  ready: boolean;
  /** `phone` (docs/SPEC-mobile-playable.md §1.8): goes to match_players.phone only, never into a message (null: bots, not said). */
  meta: { clientId: string | null; userAgent: string | null; userId: number | null; level: number; phone: boolean | null };
  /** Seat time, ms after the room opened. */
  joinedAtMs: number;
  /** Scorch damage not yet written as a `dot` event (v2.12). */
  dotAgg: { by: string; dmg: number; ms: number } | null;
  /** v2.31: vine damage (and the owner's lifesteal) not yet written, per vine owner. */
  vineAgg: Map<string, { dmg: number; heal: number; ms: number }>;
  /** v2.31: lifesteal fraction carried between ticks, per vine owner. */
  vineHealFrac: Map<string, number>;
  /** v2.39: a teleport was submitted — no new root until a real landing (an interrupted or failed channel brings none back). */
  waitLanding?: boolean;
  /** SPEC-rage-skill §1.2: when the last teleport was submitted (0: none since spawn / death) — a reactive dodge took off after the shot. */
  teleportedAt: number;
  /** SPEC-tick-order §2.3 (server only): when the current shield went up (0: none) — it blocks shots arriving in [shieldFrom, shieldUntil). */
  shieldFrom: number;
  /** docs/SPEC-room-seat.md §2.1: surrendered (offline, never taken back); in the countdown it leaves at GO. */
  surrendered?: boolean;
}

/** A projectile's victim at launch (null: fired at an empty island). */
interface Aim {
  pid: string | null;
}

const HP_TIMELINE_MS = 5000;

// Fill-bot typing speeds for real matches, one drawn uniformly per bot.
// v2.11.1 measured a 45 WPM bot against the user (≈ 50); v2.17.2 widens the spread.
const BOT_WPMS = [45, 55, 65, 75, 85];

let idCounter = 0;
export function genId(prefix: string): string {
  idCounter = (idCounter + 1) % 1_000_000;
  return `${prefix}${idCounter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function randomWeapon(): WeaponId {
  // docs/SPEC-star-staff.md: no fill bot takes a trial weapon
  return randomOf(WEAPON_IDS.filter((w) => !isTrialWeapon(w)));
}

function randomOf<T>(xs: readonly T[]): T {
  return xs[Math.floor(Math.random() * xs.length)]!;
}

/** Dev knobs (v2.18.4): `BOT_WEAPON=frost` / `BOT_WPM=60` pin the fill bots in a live server; unset = random. */
function envBotWeapon(): WeaponId | undefined {
  const w = process.env.BOT_WEAPON;
  return w && (WEAPON_IDS as readonly string[]).includes(w) ? (w as WeaponId) : undefined;
}
function envBotWpm(): number | undefined {
  const n = Number(process.env.BOT_WPM);
  return Number.isFinite(n) && n >= 10 && n <= 150 ? n : undefined;
}

/** SPEC-ws-hardening §5.4: rooms aborted by a tick error since ws.ts last logged (it reads and resets this). */
export const roomHealth = { aborted: 0 };

/**
 * One match. Rooms are only created once matchmaking is complete, so they
 * start directly in 'countdown'.
 */
export class Room {
  readonly cfg: ModeConfig;
  readonly islands: Island[];
  readonly shots: Shot[] = [];
  phase: Phase = 'countdown';
  phaseEndsAt: number;
  /** When the countdown proper started; 0 while waiting for `ready` (phaseEndsAt is then the ready deadline). */
  countdownStartedAt = 0;
  /** Set once the room has been torn down and must not be used. */
  closed = false;
  onClosed: ((room: Room) => void) | null = null;
  /** Observer for every broadcast and private message (tests / metrics). */
  onEvent: ((msg: S2C, toPid?: string) => void) | null = null;

  private readonly entries = new Map<string, Entry>();
  /** docs/SPEC-room-spectate.md: connections watching (a private room's spectator seats): every broadcast, never a seat. */
  private readonly spectators = new Set<Client>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastTickAt: number;
  private lastSnapshotAt = 0;
  private lastSyncAt = 0;
  private shotSeq = 0;
  /** v2.23 §1.12: this match's island names, shuffled (each word once before any repeats). */
  private readonly names: NameQueue;
  /** v2.23.1: layout and spawn picks (RoomOptions.rng). */
  private readonly rng: () => number;
  /** Renames this match (metrics). */
  renames = 0;
  readonly botProfile: BotProfileId;
  private readonly dodgerChance: number;
  private readonly sink: MatchSink | null;
  private readonly onRecord: ((rec: MatchRecord) => void) | null;
  private readonly wordList: string;
  /** docs/SPEC-ranked-season.md §1. */
  readonly ranked: boolean;
  /** docs/SPEC-game-guide.md §1.1: which game-guide match this is (0: none). */
  readonly guide: GuideMatch | 0;
  private readonly series: SeriesHook | null;
  private readonly createdAt: number;
  private playStartedAt = 0;
  /** Player order of the match record / hpTimeline (fixed when play starts). */
  private order: string[] = [];
  /** Players who left during play, kept for the match record. */
  private readonly departed = new Map<string, Entry>();
  private readonly aims = new Map<number, Aim>();
  /** v2.33.6: marking ultimates in flight: who they strike, and that player's death count at the mark (a death in between = a miss). */
  private readonly marks = new Map<number, { pid: string; deaths: number }>();
  /** docs/SPEC-wind-staff.md: how far each gust's front had got at the last tick (world units). */
  private readonly gustFronts = new Map<number, number>();
  private lastHpSampleAt = 0;
  private islandNamesAtStart: string[] = [];
  /** The record of the finished match (after `end`). */
  record: MatchRecord | null = null;
  /** Raw event stream of the current match (v2.12; cleared when play starts). */
  events: MatchEvent[] = [];
  /** Participants of the finished match (after `end`; summarize's input). */
  meta: MatchMeta | null = null;
  /** Events are only collected from the start of play to the end. */
  private recording = false;
  /** RoomOptions.clock: what a method called without `now` reads. */
  private readonly clock: () => number;
  /** docs/SPEC-demo-sandbox.md §1.2 (`dev`): the bots' AI runs (always, outside the sandbox); every tick ends with full HP. */
  private devAuto = true;
  private devGod = false;

  constructor(
    readonly id: string,
    readonly mode: GameMode,
    words: readonly string[],
    now = Date.now(),
    opts: RoomOptions = {},
  ) {
    this.sink = opts.sink ?? null;
    this.onRecord = opts.onRecord ?? null;
    this.botProfile = opts.botProfile ?? (process.env.BOT_PROFILE ? parseBotProfile(process.env.BOT_PROFILE) : LIVE_PROFILE);
    this.dodgerChance = opts.dodgerChance ?? LIVE_DODGER_CHANCE;
    this.wordList = opts.wordList ?? 'std';
    this.ranked = opts.ranked === true;
    this.guide = opts.guide ?? 0;
    this.series = opts.series ?? null;
    this.createdAt = now;
    this.clock = opts.clock ?? Date.now;
    this.cfg = opts.cfg ?? MODES[mode];
    this.rng = opts.rng ?? Math.random;
    this.names = new NameQueue(words, opts.rng);
    this.islands = generateIslands(this.cfg.islands, words, undefined, this.rng, this.names);
    this.phaseEndsAt = now + READY_TIMEOUT_MS;
    this.lastTickAt = now;
  }

  // ---------------------------------------------------------------- lifecycle

  startTicking(): void {
    if (!this.timer) this.timer = setInterval(() => this.tickSafely(this.clock()), TICK_MS);
  }

  /** SPEC-ws-hardening §5.1: a tick that throws aborts this room only (match_aborted, no record) — the others play on. */
  tickSafely(now: number): void {
    try {
      this.tick(now);
    } catch (err) {
      const into = this.phase === 'playing' ? Math.round((now - this.playStartedAt) / 1000) : 0;
      console.error(`[room] tick error ${this.id} (${this.mode}, ${this.phase}, ${into} s)`, err);
      roomHealth.aborted++;
      this.abort(now);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const e of this.entries.values()) e.client?.onRoomClosed();
    this.entries.clear();
    this.spectators.clear();
    this.onClosed?.(this);
  }

  // ---------------------------------------------------------------- queries

  get playerCount(): number {
    return this.entries.size;
  }

  get humanCount(): number {
    let n = 0;
    for (const e of this.entries.values()) if (!e.state.isBot) n++;
    return n;
  }

  /** Late joins skip the queue: FFA only, during the countdown. */
  get isJoinable(): boolean {
    return !this.closed && this.cfg.lateJoin && this.phase === 'countdown' && this.entries.size < this.cfg.maxPlayers;
  }

  getPlayer(pid: string): PlayerState | undefined {
    return this.entries.get(pid)?.state;
  }

  getBot(pid: string): Bot | undefined {
    return this.entries.get(pid)?.bot ?? undefined;
  }

  /** docs/SPEC-game-guide.md §1.4: the guide bot of seat `pid` (tests). */
  getGuideBot(pid: string): GuideBot | undefined {
    return this.entries.get(pid)?.guideBot;
  }

  /** When play started (0 before). */
  get playStartedAtMs(): number {
    return this.playStartedAt;
  }

  players(): PlayerState[] {
    return [...this.entries.values()].map((e) => e.state);
  }

  islandById(id: number): Island | undefined {
    return this.islands[id];
  }

  isLivingEnemyOf(selfId: string, pid: string): boolean {
    if (pid === selfId) return false;
    return !!this.entries.get(pid)?.state.alive;
  }

  snapshot(now: number): RoomState {
    return {
      mode: this.mode,
      phase: this.phase,
      phaseEndsAt: this.phaseEndsAt,
      countdownStartedAt: this.countdownStartedAt,
      now,
      islands: this.islands,
      players: this.players(),
      shots: this.shots,
      wordList: this.wordList,
      ...(this.guide ? { guide: this.guide } : {}),
    };
  }

  // ---------------------------------------------------------------- players

  /**
   * Seats a whole matched group at once (plus bot fill) and only then sends
   * every human their `welcome`, so all of them enter at the same moment.
   */
  seat(
    seats: readonly Seat[],
    bots: number,
    now = this.clock(),
    /** v2.28: fill-bot WPM (BOT_WPM env still wins; none = random BOT_WPMS). */ fillWpm?: number,
    /** docs/SPEC-trophies.md §1.7: the fill bots' level (none: the humans' mean, as before). */ fillLevel?: number,
    /** docs/SPEC-trophies.md §4: the trophies the fill bots show, each within ±150 of this (none: none shown). */ fillTrophies?: number,
    /** docs/SPEC-ranked-bo3.md: the fill bot is the series' — its name, this game's weapon and its trophies, as in the games before (docs/SPEC-bot-looks.md: and its looks). */ fillBot?: { nick: string; weapon: WeaponId; trophies?: number; cosmetics?: Cosmetics },
  ): string[] {
    const pids = seats.map((s) => this.insertHuman(s.client, s.nick, s.weapon, now, s.cosmetics).id);
    const level = fillLevel ?? this.fillBotLevel();
    const wpm = fillWpm === undefined ? undefined : (envBotWpm() ?? fillWpm);
    // docs/SPEC-shop.md §1.4: a fill bot gets only the weapons of its level (BOT_WEAPON still wins)
    for (let i = 0; i < bots; i++) {
      // docs/SPEC-game-guide.md §1.4 (docs/SPEC-first-match-teaches.md §1.5): game-guide matches 1–2 fill with the guide bot
      // (name, level and looks drawn as usual; the fire staff); §1.5: match 3 with the real fill bot, its behaviour always the
      // live one (never the dodger), its attack GUIDE3_ATTACK_SCALE of its level's
      const bot =
        this.guide === 1 || this.guide === 2
          ? this.addGuideBot(this.guide, wpm ?? BOT_WPMS[0]!, level, now)
          : this.addBot(wpm, envBotWeapon() ?? fillBot?.weapon ?? randomOf(botWeapons(level)), now, true, level, this.guide === 3 ? LIVE_PROFILE : this.fillProfile(), fillBot?.nick, fillBot?.cosmetics);
      if (this.guide === 3) bot.attack = Math.round(attackFor(level) * GUIDE3_ATTACK_SCALE);
      if (fillBot?.trophies !== undefined) bot.trophies = fillBot.trophies;
      else if (fillTrophies !== undefined) bot.trophies = Math.max(0, Math.round(fillTrophies + (Math.random() * 2 - 1) * 150));
    }
    const state = this.snapshot(now);
    for (const pid of pids) this.sendTo(pid, { t: 'welcome', selfId: pid, state });
    return pids;
  }

  /** docs/SPEC-bot-dodger.md §3: a fill bot of the live profile is the dodger with `dodgerChance`; any other profile is kept. */
  private fillProfile(): BotProfileId {
    return this.botProfile === LIVE_PROFILE && Math.random() < this.dodgerChance ? 'dodger' : this.botProfile;
  }

  /** Late join (FFA countdown): announce to the others, welcome the newcomer. */
  addHuman(client: Client, nick: string, weapon: WeaponId = 'wand', now = this.clock(), cosmetics: Cosmetics = NO_COSMETICS): PlayerState {
    const state = this.insertHuman(client, nick, weapon, now, cosmetics);
    this.broadcast({ t: 'playerJoined', player: state }, state.id);
    client.send({ t: 'welcome', selfId: state.id, state: this.snapshot(now) });
    return state;
  }

  addBot(
    wpm = envBotWpm() ?? BOT_WPMS[Math.floor(Math.random() * BOT_WPMS.length)]!,
    weapon: WeaponId = envBotWeapon() ?? randomWeapon(),
    /** Seat time (match log `joinedAtMs`). */
    _now = this.clock(),
    silent = false,
    /** v2.16: the bot's level (its HP cap); sims and balance runs leave it at 1. */
    level = 1,
    /** v2.33.4: this bot's profile (balance runs pit two profiles against each other); default the room's. */
    profile: BotProfileId = this.botProfile,
    /** docs/SPEC-ranked-bo3.md: a series bot keeps its name game after game (default: a random one). */
    nick?: string,
    /** docs/SPEC-bot-looks.md §3: a series bot keeps its looks too (default: drawn for its level). */
    cosmetics?: Cosmetics,
  ): PlayerState {
    const state = this.spawnState(genId('b'), nick ?? randomBotName(this.players().map((p) => p.nick), level), true, weapon, level, cosmetics ?? randomBotLooks(level));
    const bot = new Bot(this, state.id, wpm, BOT_PROFILES[profile]);
    this.entries.set(state.id, {
      state,
      client: null,
      bot,
      dot: { scorch: 0, vine: new Map() },
      ready: true,
      meta: { clientId: null, userAgent: null, userId: null, level, phone: null },
      joinedAtMs: Math.max(0, _now - this.createdAt),
      dotAgg: null,
      vineAgg: new Map(),
      vineHealFrac: new Map(),
      teleportedAt: 0,
      shieldFrom: 0,
    });
    if (!silent) this.broadcast({ t: 'playerJoined', player: state });
    return state;
  }

  /**
   * docs/SPEC-game-guide.md §1.4 (docs/SPEC-first-match-teaches.md §1.5): the guide bot of game-guide match `n` — a fill bot's
   * name, level (its HP) and looks, the fire staff, that match's attack and bolt flight (guideBotNumbers); `wpm` is only what the
   * match log (and the rating) says it is.
   */
  addGuideBot(n: 1 | 2, wpm: number, level: number, now = this.clock(), rng: () => number = Math.random): PlayerState {
    const state = this.spawnState(genId('b'), randomBotName(this.players().map((p) => p.nick), level), true, 'fire', level, randomBotLooks(level));
    const guideBot = new GuideBot(this, state.id, wpm, n, rng);
    state.attack = guideBot.n.attack;
    this.entries.set(state.id, {
      state,
      client: null,
      bot: null,
      guideBot,
      flightMs: guideBot.n.flightMs,
      dot: { scorch: 0, vine: new Map() },
      ready: true,
      meta: { clientId: null, userAgent: null, userId: null, level, phone: null },
      joinedAtMs: Math.max(0, now - this.createdAt),
      dotAgg: null,
      vineAgg: new Map(),
      vineHealFrac: new Map(),
      teleportedAt: 0,
      shieldFrom: 0,
    });
    return state;
  }

  /**
   * docs/SPEC-room-spectate.md §1.3: `client` watches from now on — every broadcast, no `feedback`, no seat (its input is
   * never routed here), never in the record; it sees the match as player `viewPid`. false: the match is over (or no such player).
   */
  addSpectator(client: Client, viewPid: string, now = this.clock()): boolean {
    if (this.closed || this.phase === 'ended' || !this.entries.has(viewPid)) return false;
    this.spectators.add(client);
    client.send({ t: 'welcome', selfId: viewPid, state: this.snapshot(now), spectator: true });
    return true;
  }

  removeSpectator(client: Client): void {
    this.spectators.delete(client);
  }

  /**
   * docs/SPEC-ranked-bo3.md: the series moves on from this ended game — the seat's connection is let go quietly, so this room
   * closing later does not take the connection's next game from it.
   */
  release(pid: string): void {
    const e = this.entries.get(pid);
    if (e && this.phase === 'ended') e.client = null;
  }

  /** v2.39.2 §3.2: the seat's `welcome` again (a re-sent join, a reconnect); false: no such seat. */
  rewelcome(pid: string, now = this.clock()): boolean {
    if (!this.entries.has(pid)) return false;
    this.sendTo(pid, { t: 'welcome', selfId: pid, state: this.snapshot(now) });
    return true;
  }

  /**
   * v2.39.2 §4.4: the socket closed — the seat stays (still hit, bitten, scored; no event), offline, until its key
   * reconnects (`attach`). SPEC-match-lifecycle §2.1: leaving is disconnecting, and a seat without a key stays too
   * (it just cannot come back); the match plays on to KO or time, watched or not. false: not kept (bot, match over)
   * — the caller removes it as before.
   */
  detach(pid: string): boolean {
    const e = this.entries.get(pid);
    if (!e || !e.client || this.phase === 'ended') return false;
    this.unplug(e);
    return true;
  }

  /** The connection is gone from this seat: offline, buffer cleared (detach, surrender). */
  private unplug(e: Entry): void {
    e.client = null;
    e.state.offline = true;
    setInput(e.state, '', 0);
    this.broadcast({ t: 'typing', pid: e.state.id, text: '' });
    this.broadcast({ t: 'offline', pid: e.state.id, offline: true });
  }

  /**
   * docs/SPEC-room-seat.md §2.1: the player gave up (the leave button / back, or left the private room). In play the seat
   * leaves at once (`leave` event → leftEarly: a loss, no XP or coins) and a duel goes to the other side; in the countdown
   * it stays, offline, until GO. Never taken back. false: no such seat or the match is over — the caller removes it.
   */
  surrender(pid: string, now = this.clock()): boolean {
    const e = this.entries.get(pid);
    if (!e || e.state.isBot || this.phase === 'ended') return false;
    e.surrendered = true;
    // docs/SPEC-ranked-bo3.md §4: in a series it gives up the whole series (told before this game ends)
    this.series?.surrendered(pid);
    if (e.client) this.unplug(e);
    if (this.phase === 'playing') {
      this.forfeit(pid, now);
      if (!this.cfg.respawn) this.checkDuelOver(now, 'disconnect');
    }
    return true;
  }

  /** v2.39.2 §4.3: the offline seat `meta` holds the key to (the seat's userId if it has one, else its clientId); null: none. */
  offlineSeat(meta: Client['meta']): string | null {
    if (this.closed || this.phase === 'ended') return null;
    for (const [pid, e] of this.entries) {
      if (e.client || e.state.isBot || e.surrendered) continue;
      const k = e.meta;
      if (k.userId !== null ? k.userId === meta?.userId : k.clientId !== null && k.clientId === meta?.clientId) return pid;
    }
    return null;
  }

  /** v2.39.2 §4.4: the key reconnected — back online, and the seat's `welcome` (`ready` is not reset). */
  attach(pid: string, client: Client, now = this.clock()): void {
    const e = this.entries.get(pid);
    if (!e || e.client) return;
    e.client = client;
    // docs/SPEC-mobile-playable.md §1.8: a resumed connection has sent no join; it plays on as the seat did (a private room
    // seats this connection again for its next match).
    if (client.meta && client.meta.phone === undefined) client.meta.phone = e.meta.phone;
    e.state.offline = false;
    this.broadcast({ t: 'offline', pid, offline: false });
    this.rewelcome(pid, now);
  }

  removePlayer(pid: string, now = this.clock()): void {
    if (!this.forfeit(pid, now)) return;
    if (this.humanCount === 0) {
      // SPEC-match-lifecycle §2.1 / §6 (private rooms only now): a match in play is settled and recorded before it closes.
      if (this.phase === 'playing') this.end(now, 'disconnect');
      this.close();
      return;
    }
    if (this.phase === 'playing' && !this.cfg.respawn) this.checkDuelOver(now, 'disconnect');
  }

  /** Out of the match: in play it is a departure (`leave` event → leftEarly); the island is freed, everyone told. false: no such seat. */
  private forfeit(pid: string, now: number): boolean {
    const e = this.entries.get(pid);
    if (!e) return false;
    this.entries.delete(pid);
    if (this.phase === 'playing') {
      this.departed.set(pid, e);
      this.flushDots(now, e);
      this.emit(now, { type: 'leave', pid });
    }
    const island = this.islands[e.state.islandId];
    if (island && island.ownerId === pid) island.ownerId = null;
    this.broadcast({ t: 'playerLeft', pid });
    return true;
  }

  /**
   * SPEC-match-lifecycle §3.2: the drain ran out of time (or a second signal) — every connected human gets
   * `match_aborted` and the room closes without `end`: no record, no rating, XP or coins.
   */
  abort(now = this.clock()): void {
    if (this.closed) return;
    for (const e of this.entries.values()) e.client?.send({ t: 'error', code: 'match_aborted' });
    const into = this.phase === 'playing' ? Math.round((now - this.playStartedAt) / 1000) : 0;
    console.log(`[room] aborted ${this.id} (${this.mode}, ${into} s into the match)`);
    this.close();
  }

  /**
   * v2.16 §3.3: a fill bot takes the humans' level (duel: the one human's; FFA: the
   * rounded average; no humans: 1) — players do not know their opponent is a bot.
   */
  private fillBotLevel(): number {
    const levels = [...this.entries.values()].filter((e) => !e.state.isBot).map((e) => e.meta.level);
    return levels.length ? Math.round(levels.reduce((a, b) => a + b, 0) / levels.length) : 1;
  }

  private insertHuman(client: Client, nick: string, weapon: WeaponId, now = this.clock(), cosmetics: Cosmetics = NO_COSMETICS): PlayerState {
    const level = client.meta?.level ?? 1;
    const state = this.spawnState(genId('p'), nick, false, weapon, level, cosmetics);
    if (client.meta?.trophies !== undefined) state.trophies = client.meta.trophies;
    this.entries.set(state.id, {
      state,
      client,
      bot: null,
      dot: { scorch: 0, vine: new Map() },
      ready: false,
      meta: { clientId: client.meta?.clientId ?? null, userAgent: client.meta?.userAgent ?? null, userId: client.meta?.userId ?? null, level, phone: client.meta?.phone ?? null },
      joinedAtMs: Math.max(0, now - this.createdAt),
      dotAgg: null,
      vineAgg: new Map(),
      vineHealFrac: new Map(),
      teleportedAt: 0,
      shieldFrom: 0,
    });
    return state;
  }

  private spawnState(id: string, nick: string, isBot: boolean, weapon: WeaponId, level: number, cosmetics: Cosmetics): PlayerState {
    const island = this.randomEmptyIsland();
    if (!island) throw new Error('no free island');
    island.ownerId = id;
    const hpMax = hpMaxFor(level);
    return {
      id,
      nick: nick.trim().slice(0, 12) || 'anon',
      isBot,
      weapon,
      islandId: island.id,
      hp: hpMax,
      hpMax,
      attack: attackFor(level), // docs/SPEC-level-stats.md
      alive: true,
      rage: 0,
      input: '',
      inputStartedAt: 0,
      stunnedUntil: 0,
      pinnedUntil: 0,
      shieldUntil: 0,
      shieldBroken: false,
      shieldCdUntil: 0,
      frozenUntil: 0,
      frozenBy: null,
      frostStacks: 0,
      frostDecayAt: 0,
      respawnAt: 0,
      teleportTo: null,
      teleportAt: 0,
      score: 0,
      kills: 0,
      deaths: 0,
      // v2.18: fixed for the whole match (a purchase takes effect next match).
      cosmetics: { ...cosmetics, weaponSkins: { ...cosmetics.weaponSkins } },
      // v2.29: the match intro shows it (rating is never sent).
      level,
      rooted: null,
    };
  }

  private randomEmptyIsland(): Island | undefined {
    const empty = this.islands.filter((i) => i.ownerId === null);
    return empty[Math.floor(this.rng() * empty.length)];
  }

  // ---------------------------------------------------------------- input

  /**
   * The client finished loading. Once every human is ready the countdown starts;
   * a late joiner's ready (countdown already running) changes nothing.
   */
  handleReady(pid: string, now = this.clock()): void {
    const e = this.entries.get(pid);
    if (!e || e.ready) return;
    e.ready = true;
    this.maybeStartCountdown(now);
  }

  /** Whole typing buffer after each change. Only mirrored to others; nothing is judged here. */
  handleInput(pid: string, raw: unknown, cts: number, now = this.clock()): void {
    if (this.phase !== 'playing') return;
    const e = this.entries.get(pid);
    if (!e || !e.state.alive) return;
    const s = e.state;
    if (now < s.stunnedUntil || now < s.frozenUntil) return;
    const text = sanitizeInput(raw);
    if (text === s.input) return;
    this.emit(now, {
      type: 'input',
      pid,
      cts: cts > 0 ? cts : now,
      len: text.length,
      delta: text.length - s.input.length,
      caps: isAllCaps(text),
    });
    setInput(s, text, now);
    this.broadcast({ t: 'typing', pid, text });
  }

  /** Space/Enter: the only place a word is judged (see combat.decideSubmit). */
  handleSubmit(pid: string, raw: unknown, cts: number, now = this.clock()): void {
    if (this.phase !== 'playing') return;
    const e = this.entries.get(pid);
    if (!e) return;
    const s = e.state;
    const text = sanitizeInput(raw);
    const d = decideSubmit(s, text, this.islands, (o) => this.isLivingEnemyOf(pid, o), now);
    const word = text.toLowerCase();
    const ts = cts > 0 ? cts : now;
    if (d.kind !== 'ignore') {
      if (d.kind === 'shield' || d.kind === 'shot' || d.kind === 'teleport' || d.kind === 'taken' || d.kind === 'selfUlt') {
        this.emit(now, {
          type: 'submit',
          pid,
          cts: ts,
          outcome: 'ok',
          action: d.kind === 'shot' ? (d.ult ? 'ult' : 'shoot') : d.kind === 'taken' ? 'teleport' : d.kind === 'selfUlt' ? 'ult' : d.kind,
          island: d.island.id,
          old: word !== d.island.name,
        });
      } else {
        this.emit(now, { type: 'submit', pid, cts: ts, outcome: d.kind === 'feedback' ? d.fb : d.kind === 'ultNotReady' ? 'rageNotFull' : 'miss' });
      }
    }

    switch (d.kind) {
      case 'ignore':
        return;
      case 'feedback':
        // Buffer stays as typed; no stun, nothing else happens.
        if (now >= s.frozenUntil && text && text !== s.input) {
          setInput(s, text, now);
          this.broadcast({ t: 'typing', pid, text });
        }
        this.sendTo(pid, { t: 'feedback', pid, kind: d.fb });
        return;
      case 'miss':
        // SPEC-rage-skill: a typo costs RAGE_MISS (never below 0; ignored at full rage). Not in miss(): ultNotReady goes there too.
        if (s.rage < RAGE_MAX) this.addRage(e, -RAGE_MISS, now);
        return this.miss(e, now);
      case 'ultNotReady':
        // v2.8: CAPS is always an ultimate; without full rage it is a miss (buffer cleared) with its own feedback.
        // SPEC-caps-lock-hud: no stun, no rage cost.
        // Feedback first so the client knows the miss that follows is a "rage not full".
        this.sendTo(pid, { t: 'feedback', pid, kind: 'rageNotFull' });
        this.miss(e, now);
        return;
      case 'shield': {
        this.unroot(e, 'shield', now);
        setInput(s, '', 0);
        s.shieldUntil = now + SHIELD_MS;
        e.shieldFrom = now;
        s.shieldBroken = false;
        s.shieldCdUntil = now + SHIELD_CD_MS;
        this.broadcast({
          t: 'action',
          pid,
          kind: 'shield',
          weapon: s.weapon,
          from: s.islandId,
          to: d.island.id,
          word,
          until: s.shieldUntil,
          cdUntil: s.shieldCdUntil,
        });
        this.emit(now, { type: 'shield', pid, until: s.shieldUntil - this.playStartedAt });
        this.renameIsland(d.island, now, pid);
        return;
      }
      case 'shot':
        return this.fire(e, d.island, d.ult, now, word);
      case 'selfUlt':
        // v2.38: a marking ultimate (thunder) cast on my own island still locks on to the nearest enemy and strikes them.
        // docs/SPEC-star-staff.md: so does the starfall.
        if ((WEAPONS[s.weapon].ult.markMs || WEAPONS[s.weapon].ult.track) && this.markTarget(s, d.island)) return this.fire(e, d.island, true, now, word);
        return this.selfUlt(e, d.island, now);
      case 'taken': {
        // v2.27: the island I typed (by its old name, while empty) is taken — recorded like a channel
        // race lost on landing (teleport, then land fail), shown as OCCUPIED. No shot, no miss.
        const underFire = this.shots.some((sh) => sh.to === s.islandId && sh.pid !== pid);
        this.emit(now, { type: 'teleport', pid, from: s.islandId, to: d.island.id, stacks: s.frostStacks, underFire, landAt: now - this.playStartedAt });
        this.emit(now, { type: 'land', pid, island: d.island.id, fail: true });
        setInput(s, '', 0);
        this.broadcast({ t: 'typing', pid, text: '' });
        this.broadcast({ t: 'action', pid, kind: 'teleportFail', weapon: s.weapon, from: s.islandId, to: d.island.id, word });
        return;
      }
      case 'teleport': {
        // v2.13: every frost stack carried at submit lengthens the channel (later stacks do not).
        const channelMs = TELEPORT_DELAY_MS + s.frostStacks * TELEPORT_CHANNEL_PER_STACK_MS;
        const underFire = this.shots.some((sh) => sh.to === s.islandId && sh.pid !== pid);
        this.emit(now, {
          type: 'teleport',
          pid,
          from: s.islandId,
          to: d.island.id,
          stacks: s.frostStacks,
          underFire,
          landAt: now + channelMs - this.playStartedAt,
        });
        setInput(s, '', 0);
        // v2.37: a teleport submit ends a root (an interrupted channel does not bring it back).
        // v2.39: nor a failed landing — only a real landing roots again.
        this.unroot(e, 'teleport', now);
        e.waitLanding = true;
        e.teleportedAt = now; // SPEC-rage-skill §1.2: reactive dodges count from here
        // Lands in resolveDue().
        s.teleportTo = d.island.id;
        s.teleportAt = now + channelMs;
        // v2.9: take-off no longer sheds a frost stack (stacks only decay, freeze or clear on death).
        this.broadcast({
          t: 'action',
          pid,
          kind: 'teleportBegin',
          weapon: s.weapon,
          from: s.islandId,
          to: d.island.id,
          word,
          at: s.teleportAt,
          startedAt: now,
        });
        // v2.8: the destination's name was used — rename it now, not on landing.
        this.renameIsland(d.island, now, pid);
        return;
      }
    }
  }

  /**
   * v2.7: an island whose name was just used gets a fresh name. v2.8: this
   * happens the moment the submit succeeds (shot fired, teleport started,
   * shield raised), never on landing. The old one stays acceptable for
   * NAME_GRACE_MS; v2.11: earlier old names still in grace are kept (each with
   * its own expiry), expired ones are dropped. v2.24: the island takes its
   * `nextName` and draws a new one, which differs from every current name, every
   * old name still in grace and every island's `nextName`.
   */
  renameIsland(island: Island, now: number, by = ''): void {
    const live: string[] = [];
    for (const i of this.islands) {
      live.push(i.name, i.nextName);
      live.push(...liveGraceNames(i, now));
    }
    const name = island.nextName;
    const nextName = this.names.next(live);
    // Match log: whoever was typing this island's name now has to react to the rename.
    for (const e of this.entries.values()) {
      const typed = caseKey(e.state.input);
      if (typed && island.name.startsWith(typed)) {
        this.emit(now, { type: 'renameTyping', pid: e.state.id, island: island.id });
      }
    }
    island.graceNames = island.graceNames.filter((g) => now < g.until);
    island.graceNames.push({ name: island.name, until: now + NAME_GRACE_MS, ...(island.ownerId === null ? { vacant: true as const } : {}) });
    island.name = name;
    island.nextName = nextName;
    island.renamedAt = now;
    this.renames++;
    if (by) this.emit(now, { type: 'rename', island: island.id, name, by });
    this.broadcast({ t: 'rename', islandId: island.id, name, nextName, graceNames: island.graceNames.map((g) => ({ ...g })), at: now });
  }

  private broadcastFrost(s: PlayerState): void {
    this.broadcast({ t: 'frost', pid: s.id, stacks: s.frostStacks, decayAt: s.frostDecayAt });
  }

  /**
   * Clear the buffer. Never stuns (SPEC-caps-lock-hud) and leaves `stunnedUntil` alone, so a thunder stun keeps
   * its end; the broadcast carries it unchanged (protocol field kept).
   */
  private miss(e: Entry, now: number): void {
    const s = e.state;
    setInput(s, '', 0);
    this.broadcast({ t: 'miss', pid: s.id, stunnedUntil: s.stunnedUntil });
  }

  private fire(e: Entry, island: Island, ult: boolean, now: number, word = island.name): void {
    const s = e.state;
    const origin = this.islands[s.islandId];
    if (!origin) return;
    const w = WEAPONS[s.weapon];
    if (ult) clearRage(s);
    setInput(s, '', 0);
    // docs/SPEC-star-staff.md: one star per letter, gathering above my island, then fired one by one from there
    const b = burstOf(w, word, ult);
    if (w.burst) for (let i = 0; i < b.n; i++) this.launch(s, origin, island, ult, false, now, { i, n: b.n, at: now, delay: b.gatherMs + i * b.intervalMs });
    else this.launch(s, origin, island, ult, false, now);
    // v2.31 vine ultimate: one ordinary seed to every other island too (the caster's own included).
    if (ult && w.ult.seedAll) for (const i of this.islands) if (i !== island) this.launch(s, origin, i, false, true, now);
    // v2.8: rename the target island as the shot leaves (one word = one shot; seeds rename nothing).
    this.renameIsland(island, now, s.id);
  }

  /**
   * v2.37: the ultimate cast on my own island — like one at an enemy island without the projectile part (no damage,
   * freeze or stun), only the area effect: the fire staff burns every island, my own included (a scorch never hurts
   * whoever lit it), the ring spreading from mine. The others do nothing. Rage spent, buffer cleared, my island renamed.
   * v2.39: the vine staff sows its seed-all ultimate — one `seed` to every island, mine included (no rage from any).
   */
  private selfUlt(e: Entry, island: Island, now: number): void {
    const s = e.state;
    const w = WEAPONS[s.weapon];
    clearRage(s);
    setInput(s, '', 0);
    this.emit(now, { type: 'selfUlt', pid: s.id, island: island.id });
    this.broadcast({ t: 'action', pid: s.id, kind: 'ult', weapon: s.weapon, from: s.islandId, to: island.id, word: island.name });
    if (w.ult.scorchMs) this.scorch(island, w.ult.scorchAll ? this.islands : [island], w.ult.scorchMs, s.id, now, true);
    const origin = this.islands[s.islandId];
    if (w.ult.seedAll && origin) for (const i of this.islands) this.launch(s, origin, i, false, true, now);
    this.renameIsland(island, now, s.id);
  }

  /**
   * v2.39: a vine player standing still roots: on a landing (match start, teleport, respawn) or once a shield, freeze or stun
   * is over; their vines wake VINE_WAKE_MS later. Called every tick; no-op unless alive, vine, unrooted, on their island,
   * no teleport pending (or waiting for a landing), no shield, not frozen or stunned.
   */
  private rerootIfIdle(e: Entry, now: number): void {
    const s = e.state;
    if (s.rooted || !s.alive || e.waitLanding || s.teleportTo !== null) return;
    if (now < s.shieldUntil || now < s.frozenUntil || now < s.stunnedUntil) return;
    if (this.islands[s.islandId]?.ownerId !== s.id) return;
    this.root(e, now);
  }

  /** v2.39: `e` (vine staff only) roots now. */
  private root(e: Entry, now: number): void {
    const s = e.state;
    if (!WEAPONS[s.weapon]?.onHit.vine) return; // ?.: an unknown id (old or bad input) is no vine
    s.rooted = { since: now, awakeAt: now + VINE_WAKE_MS };
    this.emit(now, { type: 'root', pid: s.id, awakeAt: s.rooted.awakeAt - this.playStartedAt });
    this.broadcast({ t: 'root', pid: s.id, awakeAt: s.rooted.awakeAt });
  }

  /** v2.37: `e`'s root ends (no-op when not rooted). */
  private unroot(e: Entry, cause: 'teleport' | 'shield' | 'freeze' | 'stun' | 'death', now: number): void {
    const s = e.state;
    if (!s.rooted) return;
    s.rooted = null;
    this.emit(now, { type: 'unroot', pid: s.id, cause });
    this.broadcast({ t: 'unroot', pid: s.id });
  }

  /**
   * v2.38: whom a marking ultimate typed at `island` locks on to — the living enemy standing there, else the living enemy
   * nearest that island (island centre to island centre; ties: the first in join order), else nobody.
   */
  private markTarget(s: PlayerState, island: Island): Entry | undefined {
    const owner = island.ownerId && island.ownerId !== s.id ? this.entries.get(island.ownerId) : undefined;
    if (owner?.state.alive) return owner;
    let best: Entry | undefined;
    let bd = Infinity;
    for (const e of this.entries.values()) {
      const p = e.state;
      if (p.id === s.id || !p.alive) continue;
      const at = this.islands[p.islandId];
      if (!at) continue;
      const d = Math.hypot(at.x - island.x, at.y - island.y);
      if (d < bd) {
        bd = d;
        best = e;
      }
    }
    return best;
  }

  private launch(
    s: PlayerState,
    origin: Island,
    island: Island,
    ult: boolean,
    seed: boolean,
    now: number,
    burst?: { i: number; n: number; at: number; delay: number },
  ): void {
    const w = WEAPONS[s.weapon];
    // v2.33.6: a marking ultimate strikes the enemy on that island markMs later, wherever they are by then.
    // v2.38: typed at an island with no enemy on it (my own included), it marks the living enemy nearest that island (a duel: the
    // opponent), so it always locks on to someone; with nobody left it falls on the island as before.
    const markMs = ult && !seed ? w.ult.markMs : undefined;
    // docs/SPEC-star-staff.md: the starfall's stars lock on the same way, each `burst.ultFlightMs` in the air
    const track = ult && !seed && !!w.ult.track;
    const marked = markMs || track ? this.markTarget(s, island) : undefined;
    // docs/SPEC-game-guide.md §1.4: the guide bot's bolts fly its match's GUIDE_FLIGHT_MS
    const own = this.entries.get(s.id)?.flightMs;
    const flightMs = track && w.burst ? w.burst.ultFlightMs : (markMs ?? own ?? shotArriveMs(origin, island, w));
    // docs/SPEC-wind-staff.md: a gust's front reaches the typed island dist / speed later and blows on to the map's far end;
    // its damage here is the typed island's (recomputed from the real distance when it hits someone)
    const g = !seed ? w.gust : undefined;
    const gustDist = Math.hypot(island.x - origin.x, island.y - origin.y);
    const gust = g ? { deg: ult ? g.ultDeg : g.deg, speed: g.speed, endAt: now + Math.ceil((gustReach(origin) / g.speed) * 1000) } : undefined;
    const shot: Shot = {
      id: ++this.shotSeq,
      pid: s.id,
      from: s.islandId,
      to: island.id,
      word: island.name,
      // docs/SPEC-star-staff.md: a word's stars after the first deal burst.restMul of the power
      dmg: g
        ? scaledDamage(gustPower(w, gustDist, ult), s.attack)
        : scaledDamage((ult || seed ? (w.ult.power ?? w.power) : w.power) * (burst && burst.i > 0 && w.burst ? w.burst.restMul : 1), s.attack),
      weapon: s.weapon,
      ult,
      ...(seed ? { seed: true as const } : {}),
      ...(marked ? { markPid: marked.state.id } : {}),
      ...(burst ? { burst: { i: burst.i, n: burst.n, at: burst.at } } : {}),
      ...(gust ? { gust } : {}),
      launchAt: now + (burst?.delay ?? 0),
      arriveAt: now + (burst?.delay ?? 0) + (g ? Math.round((gustDist / g.speed) * 1000) : flightMs),
    };
    this.shots.push(shot);
    if (marked) this.marks.set(shot.id, { pid: marked.state.id, deaths: marked.state.deaths });
    const aimed = marked ? marked.state.id : island.ownerId && island.ownerId !== s.id ? island.ownerId : null;
    this.aims.set(shot.id, { pid: aimed });
    this.emit(now, {
      type: 'shot',
      pid: s.id,
      shot: shot.id,
      from: shot.from,
      to: shot.to,
      aimed,
      ult,
      weapon: s.weapon,
      landAt: shot.arriveAt - this.playStartedAt,
      ...(seed ? { seed: true as const } : {}),
    });
    this.broadcast({ t: 'shot', shot, rage: s.rage });
    // docs/SPEC-game-guide.md §1.4: a guide bot standing there may teleport away from it (match 2)
    if (aimed) this.entries.get(aimed)?.guideBot?.onBolt(shot, s, now);
  }

  /**
   * docs/SPEC-star-staff.md: a locked-on star (`ult.track`) stops following its enemy `burst.ultCommitMs` before it lands: from
   * then on it is aimed at the island they stand on now (mid-channel: the one they are leaving), like any shot — a teleport
   * that has them elsewhere when it lands makes it miss. (The thunder strike keeps its mark to the end.)
   */
  private commitTracks(now: number): void {
    for (const sh of this.shots) {
      const w = WEAPONS[sh.weapon];
      if (!sh.ult || !w.ult.track || !w.burst || now < sh.arriveAt - w.burst.ultCommitMs) continue;
      const m = this.marks.get(sh.id);
      if (!m) continue;
      this.marks.delete(sh.id);
      const e = this.entries.get(m.pid);
      if (!e || !e.state.alive || e.state.deaths !== m.deaths) continue;
      sh.to = e.state.islandId;
      this.aims.set(sh.id, { pid: m.pid });
    }
  }

  // ---------------------------------------------------------------- resolution

  /**
   * SPEC-tick-order §2.1: the shots and landings due by `now`, merged and handled in order of their own time (same ms: landings
   * first; two landings: earlier submit, then join order; two shots: lower id), each re-checked first; stops when the match ends.
   */
  private resolveDue(now: number): void {
    type Due = { at: number; shot?: Shot; e?: Entry; to?: number; k: number; gust?: { victim: Entry | undefined } };
    const due: Due[] = [];
    for (const e of this.entries.values()) {
      const s = e.state;
      if (s.teleportTo !== null && s.teleportAt <= now && s.alive) due.push({ at: s.teleportAt, e, to: s.teleportTo, k: e.teleportedAt });
    }
    for (const shot of this.shots) {
      // docs/SPEC-wind-staff.md: a gust is due when its front passes an enemy this tick, or at its end with nobody hit
      if (shot.gust) {
        const hit = this.gustPass(shot, now);
        if (hit) due.push({ at: hit.at, shot, k: shot.id, gust: { victim: hit.e } });
        else if (shot.gust.endAt <= now) due.push({ at: shot.gust.endAt, shot, k: shot.id, gust: { victim: undefined } });
        continue;
      }
      if (shot.arriveAt <= now) due.push({ at: shot.arriveAt, shot, k: shot.id });
    }
    // Stable sort: landings tied on submit time keep join order.
    due.sort((x, y) => x.at - y.at || (x.e ? 0 : 1) - (y.e ? 0 : 1) || x.k - y.k);
    this.stampAt = now;
    try {
      for (const d of due) {
        if (d.shot) {
          const i = this.shots.indexOf(d.shot);
          if (i < 0) continue;
          this.shots.splice(i, 1);
          if (d.gust) {
            this.gustFronts.delete(d.shot.id);
            // the enemy it passes (still there and alive: a landing just handled may have moved them) takes the damage of
            // their distance; else it blew past everyone (an empty result on the island it was typed at)
            const v = d.gust.victim;
            const hit = v && this.entries.get(v.state.id) === v && v.state.alive ? this.gustHits(d.shot, v) : undefined;
            if (hit) {
              d.shot.to = v!.state.islandId;
              d.shot.dmg = hit.dmg;
            }
            this.resolveShot(d.shot, d.at, now, { victim: hit ? v : undefined });
          } else this.resolveShot(d.shot, d.at, now);
        } else {
          const s = d.e!.state;
          if (this.entries.get(s.id) !== d.e || !s.alive || s.teleportTo !== d.to || s.teleportAt !== d.at) continue;
          this.land(d.e!, d.at, now);
        }
        if (this.phase !== 'playing') return;
      }
    } finally {
      this.stampAt = null;
    }
  }

  /**
   * docs/SPEC-wind-staff.md: the first enemy whose island centre a gust's front passed since the last tick (inside its fan;
   * the nearest if several), and when; the front's reach is kept for the next tick.
   */
  private gustPass(shot: Shot, now: number): { e: Entry; at: number } | undefined {
    const g = shot.gust!;
    const prev = this.gustFronts.get(shot.id) ?? 0;
    const front = (Math.max(0, Math.min(now, g.endAt) - shot.launchAt) / 1000) * g.speed;
    this.gustFronts.set(shot.id, front);
    let best: { e: Entry; d: number } | undefined;
    for (const e of this.entries.values()) {
      const hit = this.gustHits(shot, e);
      if (!hit || hit.d <= prev || hit.d > front) continue;
      if (!best || hit.d < best.d) best = { e, d: hit.d };
    }
    return best ? { e: best.e, at: Math.min(now, shot.launchAt + Math.ceil((best.d / g.speed) * 1000)) } : undefined;
  }

  /** docs/SPEC-wind-staff.md: whether `e` (an enemy, alive) stands inside the gust's fan now, how far out, and the damage there. */
  private gustHits(shot: Shot, e: Entry): { d: number; dmg: number } | undefined {
    const p = e.state;
    if (p.id === shot.pid || !p.alive) return undefined;
    const from = this.islands[shot.from];
    const aim = this.islands[shot.to];
    const at = this.islands[p.islandId];
    if (!from || !aim || !at) return undefined;
    const c = gustCovers(from, aim, shot.gust!.deg, at);
    if (!c.inside) return undefined;
    const w = WEAPONS[shot.weapon];
    const shooter = this.entries.get(shot.pid);
    return { d: c.d, dmg: scaledDamage(gustPower(w, c.d, shot.ult), shooter?.state.attack ?? ATTACK_BASE) };
  }

  /** One shot arriving at `at` (decisions and deadlines use `at`; events are stamped with the tick's `now`). */
  private resolveShot(shot: Shot, at: number, now: number, gust?: { victim: Entry | undefined }): void {
    // v2.33.6: a marking ultimate lands on the marked player's island now; dead since the mark (or gone) = a miss
    const mark = this.marks.get(shot.id);
    let markHit: Entry | undefined;
    if (mark) {
      this.marks.delete(shot.id);
      const m = this.entries.get(mark.pid);
      if (m && m.state.alive && m.state.deaths === mark.deaths && this.islands[m.state.islandId]) {
        markHit = m;
        shot.to = m.state.islandId;
      }
    }
    const island = this.islands[shot.to];
    if (!island) return;
    const w = WEAPONS[shot.weapon];
    const shooter = this.entries.get(shot.pid);
    // docs/SPEC-wind-staff.md: a gust's victim is whoever its front passed (none: it blew past everyone)
    const victim = gust ? gust.victim : mark ? markHit : island.ownerId ? this.entries.get(island.ownerId) : undefined;
    const base = { t: 'shotResult' as const, shotId: shot.id, pid: shot.pid, to: shot.to, dmg: shot.dmg };
    let killed: Entry | undefined;
    let blocked = false;
    const aim = this.aims.get(shot.id) ?? { pid: null };
    this.aims.delete(shot.id);

    if (!victim || !victim.state.alive || victim.state.id === shot.pid) {
      this.emit(now, { type: 'shotResult', shot: shot.id, pid: shot.pid, result: aim.pid ? 'dodged' : 'empty', victim: null, dmg: 0 });
      this.broadcast({ ...base, result: 'dodged' });
    } else if (victim.shieldFrom <= at && at < victim.state.shieldUntil) {
      // One-hit shield (v2.6): the first block breaks it and leaves a short
      // invulnerability window; anything landing inside it is blocked too.
      const v = victim.state;
      blocked = true;
      this.emit(now, { type: 'shotResult', shot: shot.id, pid: shot.pid, result: 'blocked', victim: v.id, dmg: 0 });
      if (!v.shieldBroken) {
        v.shieldBroken = true;
        v.shieldUntil = at + SHIELD_BREAK_INVULN_MS;
        this.emit(now, { type: 'shieldBreak', pid: v.id, invulnUntil: v.shieldUntil - this.playStartedAt });
      }
      // SPEC-rage-skill: blocking pays (an ultimate's extra seeds give nobody anything); the broadcast carries only an ultimate's.
      if (!shot.seed) this.addRage(victim, (shot.ult ? RAGE_ULT_BLOCKED : RAGE_BLOCKED) * burstShare(shot), at);
      this.broadcast({
        ...base,
        result: 'blocked',
        victimId: v.id,
        shieldBroken: true,
        victimShieldUntil: v.shieldUntil,
        ...(shot.ult ? { victimRage: round1(v.rage) } : {}),
      });
    } else {
      const v = victim.state;
      const dealt = Math.min(v.hp, shot.dmg);
      v.hp = Math.max(0, v.hp - shot.dmg);
      if (shooter) {
        shooter.state.score += shot.dmg;
      }
      // v2.20 shatter the ice: ANY projectile (any weapon, ultimates included) that hits a
      // frozen victim thaws them at once and deals FROST_THAW_SHATTER_DMG on top (capped by
      // the HP left after the projectile), credited to whoever froze them (`frozenBy`); no stack.
      let frozenUntil: number | undefined;
      let frostAdded = false;
      let shatter = 0;
      let thawed = false;
      let thawBy: string | undefined;
      if (at < v.frozenUntil) {
        thawBy = v.frozenBy ?? shot.pid;
        v.frozenUntil = at;
        v.frozenBy = null;
        thawed = true;
        const thawer = this.entries.get(thawBy);
        shatter = Math.min(v.hp, scaledDamage(FROST_THAW_SHATTER_DMG, thawer?.state.attack ?? ATTACK_BASE));
        v.hp -= shatter;
        if (thawer) thawer.state.score += shatter;
      }
      if (shot.ult && w.ult.freezeMs) {
        // Projectile freeze ultimate (frost): freezes only the victim it hit (after a thaw: again).
        freezePlayer(v, at + w.ult.freezeMs, shot.pid);
        frozenUntil = v.frozenUntil;
      } else if (!shot.ult && w.onHit.frostStack && !thawed) {
        // Frost stacks (v2.6): the third normal hit freezes and clears the stacks
        // (v2.13: also mid-channel). v2.20: no extra damage any more.
        const before = v.frostStacks;
        const r = addFrostStack(v, at, shot.pid);
        frostAdded = v.frostStacks > before;
        if (r.frozenUntil !== undefined) frozenUntil = r.frozenUntil;
      }
      const frost = w.onHit.frostStack || (shot.ult && w.ult.freezeMs);
      const rel = (x: number | undefined) => (x === undefined ? undefined : x - this.playStartedAt);
      // v2.31 thunder ultimate: stun after the thaw and the damage (never shortened; the dead are not stunned).
      let stunnedUntil: number | undefined;
      if (shot.ult && w.ult.stunMs && v.hp > 0) {
        v.stunnedUntil = Math.max(v.stunnedUntil, at + w.ult.stunMs);
        stunnedUntil = v.stunnedUntil;
      }
      this.emit(now, {
        type: 'shotResult',
        shot: shot.id,
        pid: shot.pid,
        result: 'hit',
        victim: v.id,
        dmg: dealt + shatter,
        ...(frost ? { stacks: v.frostStacks } : {}),
        ...(frozenUntil !== undefined ? { frozenUntil: rel(frozenUntil) } : {}),
        ...(shatter > 0 ? { shatter } : {}),
        ...(thawed ? { thaw: true as const, thawBy } : {}),
        ...(stunnedUntil !== undefined ? { stunnedUntil: rel(stunnedUntil) } : {}),
      });
      // v2.14: rage once per hit (shatters add none); an ultimate hit gives the shooter nothing. SPEC-rage-skill: a vine
      // seed that hits is a normal hit; being hit gives nothing; the ultimate's extra seeds (`seed`) give nobody any rage.
      if (shooter && !shot.ult && !shot.seed) this.addRage(shooter, RAGE_HIT_DEALT * burstShare(shot), at);
      if (frozenUntil !== undefined) {
        this.emit(now, {
          type: 'freeze',
          pid: v.id,
          by: shot.pid,
          until: frozenUntil - this.playStartedAt,
          cause: shot.ult ? 'ult' : 'stacks',
        });
      } else if (frostAdded) {
        this.emit(now, { type: 'frost', pid: v.id, by: shot.pid, stacks: v.frostStacks });
      }
      this.broadcast({
        ...base,
        result: 'hit',
        victimId: v.id,
        victimHp: v.hp,
        ...(shatter > 0 ? { shatter } : {}),
        ...(thawed ? { thawed: true as const, victimFrozenUntil: at, thawBy } : {}),
        ...(frozenUntil !== undefined ? { victimFrozenUntil: frozenUntil } : {}),
        ...(frost ? { victimFrostStacks: v.frostStacks, victimFrostDecayAt: v.frostDecayAt } : {}),
      });
      if (frozenUntil !== undefined) {
        this.broadcast({ t: 'freeze', pids: [v.id], until: frozenUntil, byPid: shot.pid });
        // v2.13: any freeze cancels a teleport that is still channeling. v2.37: and a root.
        if (v.hp > 0) {
          this.cancelChannel(victim, shot.ult ? 'ult' : 'stacks', shot.pid, at);
          this.unroot(victim, 'freeze', at);
        }
      }
      if (stunnedUntil !== undefined) {
        this.emit(now, { type: 'stun', pid: v.id, by: shot.pid, until: stunnedUntil - this.playStartedAt });
        this.broadcast({ t: 'stun', pid: v.id, until: stunnedUntil, byPid: shot.pid });
        this.cancelChannel(victim, 'stun', shot.pid, at);
        this.unroot(victim, 'stun', at);
      }
      // docs/SPEC-wind-staff.md: the wind staff's ultimate pins the living victim (no teleport; a channel in progress is cancelled)
      if (shot.ult && w.ult.pinMs && v.hp > 0) {
        v.pinnedUntil = Math.max(v.pinnedUntil ?? 0, at + w.ult.pinMs);
        this.emit(now, { type: 'pin', pid: v.id, by: shot.pid, until: v.pinnedUntil - this.playStartedAt });
        this.broadcast({ t: 'pin', pid: v.id, until: v.pinnedUntil, byPid: shot.pid });
        this.cancelChannel(victim, 'ult', shot.pid, at);
      }
      // v2.11.1: a bot that gets hit leaves its island sooner.
      victim.bot?.onHit(at, !shot.ult && !!w.onHit.frostStack && v.frostStacks === 1);
      victim.guideBot?.onHit(at);
      if (thawed && frozenUntil === undefined) victim.bot?.onThaw(at);
      if (v.hp === 0) killed = victim;
    }
    this.dodgeRage(shot, aim.pid, victim && victim.state.alive && victim.state.id !== shot.pid ? victim.state.id : null, at);
    // v2.31: a normal fire bolt burns its island whenever no shield blocked it (hit, dodged or empty).
    if (!shot.ult && w.onHit.scorchMs && !blocked) this.scorch(island, [island], w.onHit.scorchMs, shot.pid, at, false);
    // v2.31: a seed that was not blocked grows one vine layer (SPEC-rage-skill: no rage for landing).
    if (w.onHit.vine && !blocked) {
      const layers = addVineLayer(island, shot.pid);
      this.emit(now, { type: 'vine', island: island.id, by: shot.pid, layers });
      this.broadcastVines(island);
    }
    // Ultimate scorch applies when the shot hit or found the island empty; a shield
    // block (including the invulnerability window) cancels all of it (v2.7).
    if (shot.ult && w.ult.scorchMs && !blocked) {
      let area = [island];
      if (w.ult.scorchAll) {
        // The caster's current island (still the one being left while mid-teleport) is spared.
        const own = shooter ? shooter.state.islandId : -1;
        area = this.islands.filter((i) => i.id !== own);
      }
      this.scorch(island, area, w.ult.scorchMs, shot.pid, at, true);
    }
    if (killed) this.kill(killed, shooter, 'shot', at);
  }

  /**
   * Scorch `islands` for `ms` each. With `wave` (fire ultimate) every island
   * starts burning when a ring spreading from `origin` at SCORCH_WAVE_SPEED
   * reaches it; otherwise all start now.
   */
  private scorch(origin: Island, islands: Island[], ms: number, by: string, now: number, wave: boolean): void {
    const items: ScorchItem[] = [];
    for (const i of islands) {
      const delay = wave ? Math.round((Math.hypot(i.x - origin.x, i.y - origin.y) / SCORCH_WAVE_SPEED) * 1000) : 0;
      const from = now + delay;
      const until = from + ms;
      applyScorch(i, from, until, by, now);
      items.push({ islandId: i.id, from, until });
    }
    this.emit(now, {
      type: 'scorch',
      pid: by,
      origin: origin.id,
      items: items.map((it) => ({ island: it.islandId, from: it.from - this.playStartedAt, until: it.until - this.playStartedAt })),
    });
    this.broadcast({ t: 'scorch', items, pid: by, originIslandId: origin.id });
  }

  /**
   * v2.13: a freeze landed on a player still channeling a teleport — it is
   * cancelled: they stay (frozen) on their island with an empty buffer; the
   * destination keeps the name it got at submit; no `land`, no vacatedAt.
   */
  private cancelChannel(e: Entry, cause: 'stacks' | 'ult' | 'stun', by: string, now: number): void {
    const s = e.state;
    if (s.teleportTo === null || !s.alive) return;
    const from = s.islandId;
    const to = s.teleportTo;
    s.teleportTo = null;
    s.teleportAt = 0;
    if (s.input) {
      setInput(s, '', 0);
      this.broadcast({ t: 'typing', pid: s.id, text: '' });
    }
    this.emit(now, { type: 'teleportCancel', pid: s.id, from, to, cause, by });
    this.broadcast({ t: 'action', pid: s.id, kind: 'teleportCancel', weapon: s.weapon, from, to, word: '', at: now });
  }

  private broadcastVines(island: Island): void {
    this.broadcast({ t: 'vine', island: island.id, vines: island.vines.map((v) => ({ ...v })) });
  }

  /** v2.31: a window that has burnt VINE_BURN_CLEAR_MS clears every vine on its island (one `vine` event per owner). */
  private clearBurntVines(now: number): void {
    for (const i of this.islands) {
      if (!i.vines.length || !burnClearsVines(i, now)) continue;
      for (const v of i.vines) this.emit(now, { type: 'vine', island: i.id, by: v.by, layers: 0 });
      i.vines = [];
      this.broadcastVines(i);
    }
  }

  /** `e`'s channel lands at `at` (decisions use `at`; events are stamped with the tick's `now`). */
  private land(e: Entry, at: number, now: number): void {
    const s = e.state;
    const to = s.teleportTo!; // resolveDue checked it
    const dest = this.islands[to];
    const from = s.islandId;
    s.teleportTo = null;
    s.teleportAt = 0;
    if (!dest) return;
    if (dest.ownerId !== null && dest.ownerId !== s.id) {
      // Someone landed there first.
      this.emit(now, { type: 'land', pid: s.id, island: to, fail: true });
      this.broadcast({ t: 'action', pid: s.id, kind: 'teleportFail', weapon: s.weapon, from, to, word: dest.name });
      return;
    }
    const prev = this.islands[from];
    if (prev && prev.ownerId === s.id) {
      prev.ownerId = null;
      prev.vacatedAt = at;
      prev.vacatedBy = s.id;
    }
    dest.ownerId = s.id;
    s.islandId = to;
    e.dot.scorch = 0;
    e.dot.vine.clear();
    this.flushDot(e, at);
    this.emit(now, { type: 'land', pid: s.id, island: to });
    this.broadcast({ t: 'action', pid: s.id, kind: 'teleport', weapon: s.weapon, from, to, word: dest.name, at });
    e.waitLanding = false;
    this.rerootIfIdle(e, at);
  }

  /** Damage over time. */
  private settle(dt: number, now: number): void {
    for (const e of this.entries.values()) {
      const s = e.state;
      if (!s.alive) continue;
      const dmg = settleTick(
        s,
        this.islands[s.islandId],
        e.dot,
        dt,
        now,
        (by) => rootAwake(this.entries.get(by)?.state, now),
        (pid) => this.entries.get(pid)?.state.attack ?? ATTACK_BASE,
      );
      if (dmg.frostDecayed) this.broadcastFrost(s);
      // v2.12: scorch damage is written as ~1 s `dot` aggregates.
      if (dmg.scorchBy) {
        if (e.dotAgg && e.dotAgg.by !== dmg.scorchBy) this.flushScorch(e, now);
        e.dotAgg ??= { by: dmg.scorchBy, dmg: 0, ms: 0 };
        e.dotAgg.dmg += Math.min(s.hp, dmg.scorch);
        e.dotAgg.ms += dt;
        if (e.dotAgg.ms >= 1000) this.flushScorch(e, now);
      } else if (e.dotAgg) {
        this.flushScorch(e, now);
      }
      if (dmg.scorch > 0) {
        const caster = dmg.scorchBy ? this.entries.get(dmg.scorchBy) : undefined;
        const dealt = Math.min(s.hp, dmg.scorch);
        s.hp -= dealt;
        if (caster) caster.state.score += dealt;
        if (s.hp === 0) {
          this.kill(e, caster, 'scorch', now);
          if (this.phase !== 'playing') return;
          continue;
        }
      }
      // v2.31 vines: each owner's damage is credited to them and drained back to them (if alive, up to hpMax).
      for (const by of e.vineAgg.keys()) if (!dmg.vine.some((v) => v.by === by)) this.flushVine(e, by, now);
      for (const v of dmg.vine) {
        const owner = this.entries.get(v.by);
        const dealt = Math.min(s.hp, v.dmg);
        s.hp -= dealt;
        let heal = 0;
        if (owner) {
          owner.state.score += dealt;
          if (owner.state.alive) {
            const frac = (e.vineHealFrac.get(v.by) ?? 0) + dealt * VINE_LIFESTEAL;
            heal = Math.min(Math.floor(frac), owner.state.hpMax - owner.state.hp);
            e.vineHealFrac.set(v.by, frac - Math.floor(frac));
          }
          owner.state.hp += heal;
        }
        const agg = e.vineAgg.get(v.by) ?? { dmg: 0, heal: 0, ms: 0 };
        e.vineAgg.set(v.by, agg);
        agg.dmg += dealt;
        agg.heal += heal;
        agg.ms += dt;
        if (agg.ms >= 1000) this.flushVine(e, v.by, now);
        if (s.hp === 0) {
          this.kill(e, owner, 'vine', now);
          if (this.phase !== 'playing') return;
          break;
        }
      }
    }
  }

  private kill(victim: Entry, killer: Entry | undefined, cause: DeathCause, now: number): void {
    const v = victim.state;
    if (!v.alive) return;
    v.alive = false;
    v.hp = 0;
    v.deaths++;
    setInput(v, '', 0);
    v.teleportTo = null;
    v.teleportAt = 0;
    this.unroot(victim, 'death', now);
    // SPEC-rage-skill: the dead carry no rage to the respawn, and no dodge of theirs counts for a shot still flying.
    clearRage(v);
    victim.teleportedAt = 0;
    victim.shieldFrom = 0;
    const hadFrost = clearFrostStacks(v);
    v.frozenBy = null;
    // docs/SPEC-star-staff.md: the stars still waiting in my clusters go out with me (the client drops them on `death` too)
    for (let i = this.shots.length - 1; i >= 0; i--) {
      const sh = this.shots[i]!;
      if (sh.pid !== v.id || sh.launchAt <= now) continue;
      this.shots.splice(i, 1);
      this.aims.delete(sh.id);
      this.marks.delete(sh.id);
    }
    if (killer && killer !== victim) {
      killer.state.kills++;
      killer.state.score += KILL_SCORE;
    }
    const island = this.islands[v.islandId];
    if (island && island.ownerId === v.id) island.ownerId = null;
    this.flushDot(victim, now);
    this.emit(now, { type: 'death', pid: v.id, by: killer?.state.id ?? null, cause });
    v.respawnAt = this.cfg.respawn ? now + RESPAWN_MS : 0;
    this.broadcast({ t: 'death', pid: v.id, killerId: killer?.state.id ?? null, cause, respawnAt: v.respawnAt });
    if (hadFrost) this.broadcastFrost(v);
    if (!this.cfg.respawn) this.checkDuelOver(now, 'kill');
  }

  private respawn(e: Entry, now: number): void {
    const island = this.randomEmptyIsland();
    if (!island) return; // try again next tick
    const s = e.state;
    island.ownerId = s.id;
    s.islandId = island.id;
    this.resetCombatState(s);
    s.shieldUntil = now + SPAWN_SHIELD_MS;
    e.shieldFrom = now;
    e.dot.scorch = 0;
    e.dot.vine.clear();
    this.emit(now, { type: 'respawn', pid: s.id, island: island.id });
    this.broadcast({ t: 'respawn', pid: s.id, islandId: island.id, at: now, shieldUntil: s.shieldUntil });
    // v2.39: landing on respawn roots at once (the spawn shield is no submitted shield).
    e.waitLanding = false;
    this.root(e, now);
  }

  private resetCombatState(s: PlayerState): void {
    s.hp = s.hpMax;
    s.alive = true;
    s.respawnAt = 0;
    clearRage(s);
    setInput(s, '', 0);
    s.stunnedUntil = 0;
    s.pinnedUntil = 0;
    s.shieldUntil = 0;
    s.shieldBroken = false;
    s.shieldCdUntil = 0;
    s.frozenUntil = 0;
    s.frozenBy = null;
    s.frostStacks = 0;
    s.frostDecayAt = 0;
    s.teleportTo = null;
    s.teleportAt = 0;
    s.rooted = null;
  }

  private checkDuelOver(now: number, reason: EndReason): void {
    const alive = [...this.entries.values()].filter((x) => x.state.alive);
    if (alive.length <= 1) this.end(now, reason);
  }

  // ---------------------------------------------------------------- phases

  tick(now: number): void {
    if (this.closed) return;
    const dt = Math.max(0, Math.min(250, now - this.lastTickAt));
    this.lastTickAt = now;
    switch (this.phase) {
      case 'countdown':
        if (this.countdownStartedAt === 0) this.maybeStartCountdown(now);
        else if (now >= this.phaseEndsAt) this.beginPlaying(now);
        break;
      case 'playing': {
        if (now >= this.phaseEndsAt) {
          this.end(now, 'time');
          break;
        }
        this.clearBurntVines(now);
        this.commitTracks(now);
        this.resolveDue(now);
        if (this.phase !== 'playing') break;
        this.settle(dt, now);
        if (this.phase !== 'playing') break;
        for (const e of this.entries.values()) {
          this.rerootIfIdle(e, now);
          if (e.bot && this.devAuto) e.bot.update(now);
          if (e.guideBot && this.devAuto) e.guideBot.update(now);
          if (!e.state.alive && this.cfg.respawn && now >= e.state.respawnAt) this.respawn(e, now);
        }
        if (this.devGod) for (const e of this.entries.values()) if (e.state.alive) e.state.hp = e.state.hpMax;
        if (now - this.lastHpSampleAt >= HP_TIMELINE_MS) this.sampleHp(now);
        if (now - this.lastSyncAt >= TICK_SYNC_INTERVAL_MS) {
          this.lastSyncAt = now;
          this.broadcast({
            t: 'tick',
            players: this.players().map((p) => ({ id: p.id, hp: p.hp, rage: round1(p.rage) })),
          });
        }
        break;
      }
      case 'ended':
        if (now >= this.phaseEndsAt) this.close();
        return;
    }
    if (now - this.lastSnapshotAt >= SNAPSHOT_INTERVAL_MS) {
      this.lastSnapshotAt = now;
      this.broadcast({ t: 'snapshot', state: this.snapshot(now) });
    }
  }

  private setPhase(phase: Phase, endsAt: number): void {
    this.phase = phase;
    this.phaseEndsAt = endsAt;
    this.broadcast({ t: 'phase', phase, phaseEndsAt: endsAt, countdownStartedAt: this.countdownStartedAt });
  }

  /**
   * Starts the countdown proper when every human is ready and the match intro had its
   * MATCH_INTRO_MS (v2.29), or the ready deadline passed (READY_TIMEOUT_MS ≥ MATCH_INTRO_MS).
   */
  private maybeStartCountdown(now: number): void {
    if (this.closed || this.phase !== 'countdown' || this.countdownStartedAt !== 0) return;
    let allReady = true;
    for (const e of this.entries.values()) if (!e.ready) allReady = false;
    const introOver = now >= this.createdAt + MATCH_INTRO_MS;
    if (!(allReady && introOver) && now < this.phaseEndsAt) return;
    this.countdownStartedAt = now;
    this.setPhase('countdown', now + this.cfg.countdownMs);
  }

  private beginPlaying(now: number): void {
    this.shots.length = 0;
    for (const i of this.islands) i.vines = [];
    for (const e of this.entries.values()) {
      this.resetCombatState(e.state);
      e.shieldFrom = 0;
      e.state.score = 0;
      e.state.kills = 0;
      e.state.deaths = 0;
      e.dot.scorch = 0;
      e.dot.vine.clear();
    }
    this.playStartedAt = now;
    this.order = [...this.entries.keys()];
    this.islandNamesAtStart = this.islands.map((i) => i.name);
    this.events = [];
    this.seq = 0;
    this.recording = true;
    this.emit(now, { type: 'start', islands: [...this.islandNamesAtStart] });
    for (const pid of this.order) {
      const e = this.entries.get(pid)!;
      e.vineHealFrac.clear();
      e.dotAgg = null;
      e.vineAgg.clear();
      this.emit(this.createdAt + e.joinedAtMs, { type: 'join', pid });
    }
    // v2.39: everyone has just landed — vine players root.
    for (const pid of this.order) {
      const e = this.entries.get(pid)!;
      e.waitLanding = false;
      this.rerootIfIdle(e, now);
    }
    this.aims.clear();
    this.marks.clear();
    this.sampleHp(now);
    this.setPhase('playing', now + this.cfg.durationMs);
    this.lastSnapshotAt = now;
    this.broadcast({ t: 'snapshot', state: this.snapshot(now) });
    // docs/SPEC-room-seat.md §2.1: a surrender in the countdown takes effect at GO.
    const gaveUp = [...this.entries.values()].filter((e) => e.surrendered).map((e) => e.state.id);
    for (const pid of gaveUp) this.forfeit(pid, now);
    if (gaveUp.length && !this.cfg.respawn) this.checkDuelOver(now, 'disconnect');
  }

  private end(now: number, reason: EndReason): void {
    if (this.phase === 'ended') return;
    // docs/SPEC-room-seat.md §1.2: still offline at the end = surrendered right now (a loss, no XP or coins); the
    // ranking is then of those who stayed.
    for (const e of [...this.entries.values()]) if (!e.state.isBot && !e.client) this.forfeit(e.state.id, now);
    this.flushDots(now);
    if (now - this.lastHpSampleAt > 0) this.sampleHp(now);
    const ranking = this.ranking();
    this.emit(now, { type: 'end', reason, ranking: this.places(ranking) });
    this.recording = false;
    this.meta = this.matchMeta(now);
    const rec = this.buildRecord(now, reason);
    this.record = rec;
    this.setPhase('ended', now + RESULTS_MS);
    // v2.16: the write comes first — it settles the XP awards that `end` carries.
    // docs/SPEC-ranked-bo3.md: a series game tells its series the result first (what the write needs: id, game, sweep)
    const series = this.series?.game(rec);
    let award: MatchAward | null = null;
    if (this.sink) {
      const userIds: Record<string, number | null> = {};
      const phones: Record<string, boolean | null> = {};
      for (const p of rec.players) {
        const meta = (this.entries.get(p.pid) ?? this.departed.get(p.pid))?.meta;
        userIds[p.pid] = meta?.userId ?? null;
        phones[p.pid] = meta?.phone ?? null;
      }
      award = this.sink.write({ record: rec, events: this.events, userIds, phones, ranked: this.ranked, ...(series ? { series } : {}) });
    }
    // Clients get the record without other connections' identities.
    const pub: MatchRecord = { ...rec, players: rec.players.map((p) => ({ ...p, clientId: null, userAgent: null })) };
    // docs/SPEC-ranked-bo3.md: a series game's `end` is per seat (its series view; the whole series' award once it is over)
    const fin = this.series?.ended(award);
    if (fin) {
      const base = { t: 'end' as const, ranking, record: pub, ...(fin.award ? { award: fin.award } : {}) };
      for (const [pid, e] of this.entries) e.client?.send({ ...base, series: fin.view(pid) });
      for (const c of this.spectators) c.send(base);
    } else this.broadcast(award ? { t: 'end', ranking, record: pub, award } : { t: 'end', ranking, record: pub });
    this.onRecord?.(rec);
  }

  /**
   * docs/SPEC-demo-sandbox.md §1.2: the sandbox's one way into private state — the production paths (ws.ts's messages,
   * Matchmaker, Rooms) never call it. `set` writes values (clamped; hp 0 is a real kill, cause `dev`; a new weapon first
   * clears the root, the frost stacks and a channel, as a death does); `end` is the real end with `winnerPid` ranked first;
   * `auto` runs the bots' AI or not; `god` refills both HP at the end of every tick. A snapshot follows each.
   */
  dev(d: DevOp, now = this.clock()): void {
    if (this.closed || this.phase === 'ended') return;
    switch (d.op) {
      case 'auto':
        this.devAuto = d.on;
        break;
      case 'god':
        this.devGod = d.on;
        break;
      case 'ai': {
        const e = this.entries.get(d.pid);
        if (e) e.bot = new Bot(this, d.pid, d.wpm, BOT_PROFILES[this.botProfile]);
        break;
      }
      case 'end': {
        const w = this.entries.get(d.winnerPid);
        if (!w || this.phase !== 'playing') return;
        // The ranking goes by score here (cfg.respawn): the winner gets one point more than the best of the others.
        const top = Math.max(...[...this.entries.values()].filter((e) => e !== w).map((e) => e.state.score));
        if (w.state.score <= top) w.state.score = top + 1;
        this.end(now, 'time');
        return;
      }
      case 'set': {
        const e = this.entries.get(d.pid);
        if (!e || this.phase !== 'playing') return;
        const s = e.state;
        const clamp = (v: number, hi: number) => Math.max(0, Math.min(hi, Math.round(v)));
        if (d.weapon !== undefined && d.weapon !== s.weapon) {
          this.unroot(e, 'death', now);
          if (s.teleportTo !== null) {
            const to = s.teleportTo;
            s.teleportTo = null;
            s.teleportAt = 0;
            this.broadcast({ t: 'action', pid: s.id, kind: 'teleportCancel', weapon: s.weapon, from: s.islandId, to, word: '', at: now });
          }
          if (clearFrostStacks(s)) this.broadcastFrost(s);
          s.frozenBy = null;
          e.waitLanding = false;
          s.weapon = d.weapon;
        }
        if (!s.alive) break;
        if (d.frostStacks !== undefined) {
          s.frostStacks = clamp(d.frostStacks, FROST_STACKS_TO_FREEZE - 1);
          s.frostDecayAt = s.frostStacks > 0 ? now + FROST_STACK_DECAY_MS : 0;
          this.broadcastFrost(s);
        }
        if (d.shieldCdMs !== undefined) s.shieldCdUntil = now + clamp(d.shieldCdMs, SHIELD_CD_MS);
        if (d.rage !== undefined) this.addRage(e, clamp(d.rage, RAGE_MAX) - s.rage, now);
        if (d.hp !== undefined) {
          const hp = clamp(d.hp, s.hpMax);
          if (hp === 0) this.kill(e, undefined, 'dev', now);
          else s.hp = hp;
        }
        break;
      }
    }
    this.broadcast({ t: 'snapshot', state: this.snapshot(now) });
  }

  /** Match-log RTT sample from a human's ping (v2.10). */
  handleRtt(pid: string, rtt: unknown, now = this.clock()): void {
    if (this.phase !== 'playing') return;
    const e = this.entries.get(pid);
    if (e && typeof rtt === 'number') {
      if (Number.isFinite(rtt) && rtt >= 0 && rtt < 30_000) this.emit(now, { type: 'rtt', pid, ms: rtt });
    }
  }

  private sampleHp(now: number): void {
    this.lastHpSampleAt = now;
    const hp = this.order.map((pid) => this.entries.get(pid)?.state.hp ?? null);
    this.emit(now, { type: 'hp', hp });
  }

  // ---------------------------------------------------------------- events (v2.12)

  private seq = 0;
  /** SPEC-tick-order §2.2: while resolveDue runs, every event is stamped with the tick time (decisions use each item's own `at`). */
  private stampAt: number | null = null;

  /** Appends one event to the match's stream (only between the start of play and the end). */
  private emit(now: number, body: MatchEventBody): void {
    if (!this.recording) return;
    this.events.push({ seq: this.seq++, t: (this.stampAt ?? now) - this.playStartedAt, ...body } as MatchEvent);
  }

  /** Rage change: `rageFull` when it fills. SPEC-rage-keep: nothing but the ultimate and death takes rage off full. */
  private addRage(e: Entry, amount: number, now: number): void {
    const before = e.state.rage;
    addRage(e.state, amount);
    if (before < RAGE_MAX && e.state.rage >= RAGE_MAX) this.emit(now, { type: 'rageFull', pid: e.state.id });
  }

  /** SPEC-rage-skill §1.2: the player a shot was aimed at teleported after it was fired and it missed them. */
  private dodgeRage(shot: Shot, aimed: string | null, landedOn: string | null, now: number): void {
    if (!aimed || aimed === landedOn || shot.seed) return;
    const a = this.entries.get(aimed);
    if (a && a.state.alive && a.teleportedAt >= shot.launchAt) this.addRage(a, RAGE_DODGE * burstShare(shot), now);
  }

  /** Writes the pending scorch and vine aggregates of `e`. */
  private flushDot(e: Entry, now: number): void {
    this.flushScorch(e, now);
    for (const by of [...e.vineAgg.keys()]) this.flushVine(e, by, now);
  }

  private flushScorch(e: Entry, now: number): void {
    const g = e.dotAgg;
    e.dotAgg = null;
    if (g && g.ms > 0) this.emit(now, { type: 'dot', pid: e.state.id, by: g.by, dmg: g.dmg, ms: g.ms });
  }

  /** v2.31: one owner's vine aggregate on `e` → a `dot` (kind 'vine') and the owner's `heal`. */
  private flushVine(e: Entry, by: string, now: number): void {
    const g = e.vineAgg.get(by);
    e.vineAgg.delete(by);
    if (!g || g.ms <= 0) return;
    this.emit(now, { type: 'dot', pid: e.state.id, by, dmg: g.dmg, ms: g.ms, kind: 'vine' });
    if (g.heal > 0) this.emit(now, { type: 'heal', pid: by, by: e.state.id, amount: g.heal });
  }

  /** Writes every pending scorch aggregate (`also`: an entry already removed from the room). */
  private flushDots(now: number, also?: Entry): void {
    if (also) this.flushDot(also, now);
    for (const e of this.entries.values()) this.flushDot(e, now);
  }

  /**
   * Competition rank by the mode's win criterion (duel: alive, then HP; ffa:
   * score, then kills); tied players share a place, so a shared first place is a draw.
   */
  private places(ranking: RankEntry[]): { pid: string; place: number }[] {
    const key = (pid: string): [number, number] => {
      const s = this.entries.get(pid)!.state;
      return this.cfg.respawn ? [s.score, s.kills] : [s.alive ? 1 : 0, s.hp];
    };
    return ranking.map((r) => {
      const [a, b] = key(r.pid);
      let better = 0;
      for (const o of ranking) {
        const [x, y] = key(o.pid);
        if (x > a || (x === a && y > b)) better++;
      }
      return { pid: r.pid, place: 1 + better };
    });
  }

  /** summarize's static input: every participant in match_players order. */
  private matchMeta(now: number): MatchMeta {
    const all: Entry[] = [];
    for (const pid of this.order) {
      const e = this.entries.get(pid) ?? this.departed.get(pid);
      if (e) all.push(e);
    }
    for (const [pid, e] of this.entries) if (!this.order.includes(pid)) all.push(e);
    return {
      mode: this.mode,
      islands: this.islands.length,
      islandNames: this.islandNamesAtStart,
      durationMs: Math.max(0, now - this.playStartedAt),
      players: all.map((e) => ({
        pid: e.state.id,
        nick: e.state.nick,
        human: !e.state.isBot,
        clientId: e.state.isBot ? null : e.meta.clientId,
        userAgent: e.state.isBot ? null : e.meta.userAgent,
        botProfile: e.bot ? e.bot.profile.id : e.guideBot ? GUIDE_PROFILE : null,
        botWpm: e.bot ? e.bot.wpm : e.guideBot ? e.guideBot.wpm : null,
        weapon: e.state.weapon,
        joinedAtMs: e.joinedAtMs,
        level: e.meta.level,
        hpMax: e.state.hpMax,
        attack: e.state.attack,
      })),
    };
  }

  /** v2.12: the record is summarize's view of the event stream (the same function offline analysis uses). */
  private buildRecord(now: number, endReason: EndReason): MatchRecord {
    const meta = this.meta!;
    const rec = toMatchRecord(
      { id: globalThis.crypto.randomUUID(), schema: 2, version: appVersion(), at: new Date(now).toISOString(), roomId: this.id },
      meta,
      summarize(this.events, meta),
      endReason,
    );
    return { ...rec, wordList: this.wordList };
  }

  ranking(): RankEntry[] {
    const list = this.players();
    if (this.cfg.respawn) {
      list.sort((a, b) => b.score - a.score || b.kills - a.kills || b.hp - a.hp);
    } else {
      list.sort((a, b) => Number(b.alive) - Number(a.alive) || b.hp - a.hp || b.score - a.score);
    }
    return list.map((p) => ({ pid: p.id, nick: p.nick, weapon: p.weapon, score: p.score, kills: p.kills, hp: p.hp }));
  }

  // ---------------------------------------------------------------- net

  broadcast(msg: S2C, exceptPid?: string): void {
    this.onEvent?.(msg);
    for (const [pid, e] of this.entries) {
      if (pid !== exceptPid) e.client?.send(msg);
    }
    for (const c of this.spectators) c.send(msg);
  }

  /** Private message to one player (feedback, welcome). */
  sendTo(pid: string, msg: S2C): void {
    this.onEvent?.(msg, pid);
    this.entries.get(pid)?.client?.send(msg);
  }
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/**
 * The one place a player's buffer changes (v2.11): keeps `inputStartedAt` = the
 * moment the buffer went from empty to non-empty, 0 while empty.
 */
function setInput(s: PlayerState, text: string, now: number): void {
  if (!text) s.inputStartedAt = 0;
  else if (!s.input) s.inputStartedAt = now;
  s.input = text;
}
