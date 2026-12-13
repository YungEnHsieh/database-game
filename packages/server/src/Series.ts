/**
 * docs/SPEC-ranked-bo3.md: a ranked series — the same two seats (two humans, or a human and the series' fill bot) play games
 * until one has BO3_WINS. Before each game both pick a weapon they have not used in it (BO3_PICK_MS, at once when both did;
 * the bot picks at once); each game is its own Room (a normal duel, its own match row: rating, XP and coins as any duel); the
 * trophies move once, when the series ends (MatchSink.settleSeries). A seat that drops stays: it is seated offline in the next
 * game (a target that is hit) and its key takes it back, in a pick or a game. A surrender gives up the whole series.
 */
import { randomUUID } from 'node:crypto';
import {
  BO3_GAMES,
  BO3_GAP_MS,
  BO3_PICK_MS,
  BO3_WINS,
  NO_COSMETICS,
  WEAPON_IDS,
  botWeapons,
  type Cosmetics,
  type MatchAward,
  type MatchRecord,
  type PlayerAward,
  type SeriesView,
  type WeaponId,
} from '@typewizard/shared';
import type { MatchSink, StoredMatch } from './db/sink.js';
import type { Client, Room, Seat, SeriesHook } from './Room.js';
import { randomBotName } from './bot/names.js';
import { randomBotLooks } from './bot/looks.js';
import { logNormal } from './bot/random.js';

/** docs/SPEC-bot-pick-delay.md: how long the fill bot takes to lock its pick, at the latest BOT_PICK_LAST_MS before the clock runs out. */
const BOT_PICK_MS = { median: 4000, p10: 2000, p90: 8000 };
const BOT_PICK_LAST_MS = 1500;

/** A connection the series can seat and talk to (the matchmaker's QueueClient). */
export interface SeriesClient extends Client {
  onMatched(room: Room, pid: string): void;
}

/** One side of the series as the matchmaker hands it over. */
export interface SeriesSeat {
  /** A human's connection (null: the fill bot). */
  client: SeriesClient | null;
  nick: string;
  /** The lobby's weapon (game 1's default pick). */
  weapon: WeaponId;
  cosmetics?: Cosmetics;
  /** The fill bot: its WPM, level and the trophies it shows (the same every game). */
  bot?: { wpm: number; level: number; trophies?: number };
}

export interface SeriesDeps {
  /** Opens this game's room (a ranked duel, its word list drawn now) with the series' hook. */
  openRoom(hook: SeriesHook, now: number): Room;
  sink: MatchSink | null;
  rng: () => number;
  /** The series is over and every seat is let go (the matchmaker forgets it). */
  onOver(s: Series): void;
}

interface Side {
  seat: number;
  human: boolean;
  nick: string;
  client: SeriesClient | null;
  /** The key that takes the seat back (its account, else its browser id) and what an offline seat is seated with. */
  meta: Client['meta'];
  cosmetics: Cosmetics;
  pool: WeaponId[];
  firstPick: WeaponId;
  used: WeaponId[];
  pick: WeaponId | null;
  /** docs/SPEC-bot-pick-delay.md: the fill bot's pick, decided at once and locked at `lockAt`. */
  botPick?: { weapon: WeaponId; lockAt: number } | null;
  wins: number;
  surrendered: boolean;
  bot?: { wpm: number; level: number; trophies?: number };
  /** This game's player id (null: between games). */
  pid: string | null;
  /** Each game's award (accounts only). */
  awards: PlayerAward[];
}

type Phase = 'pick' | 'game' | 'gap' | 'over';

export class Series {
  readonly id = randomUUID();
  private readonly sides: Side[];
  private phase: Phase = 'pick';
  private game = 1;
  private pickUntil = 0;
  private gapUntil = 0;
  private room: Room | null = null;
  /** ISO: when game 1 began (its season is the series'). */
  private startedAt: string | null = null;
  /** The last game was a draw: it is played again with the same weapons. */
  private replay = false;
  private winner: number | null = null;
  private endReason: 'won' | 'surrender' | 'none' = 'won';
  /** The restart drain: no next game (docs/SPEC-ranked-bo3.md §4). */
  private draining = false;
  /** When the last game ended (its room's clock). */
  private endedAt = 0;
  /** Each finished game's winning seat (null: nobody). */
  private readonly results: (number | null)[] = [];

  constructor(
    seats: readonly SeriesSeat[],
    private readonly deps: SeriesDeps,
    now: number,
  ) {
    this.sides = seats.map((s, seat) => {
      const human = s.client !== null;
      const pool = human ? ownedPool(s.client!.meta?.weapons) : botPool(s.bot!.level);
      return {
        seat,
        human,
        // docs/SPEC-bot-looks.md: the fill bot's name and looks by its level, the same every game
        nick: human ? s.nick : randomBotName(seats.map((x) => x.nick), s.bot!.level),
        client: s.client,
        meta: s.client?.meta ? { ...s.client.meta } : undefined,
        cosmetics: human ? (s.cosmetics ?? NO_COSMETICS) : randomBotLooks(s.bot!.level),
        pool,
        firstPick: pool.includes(s.weapon) ? s.weapon : pool[0]!,
        used: [],
        pick: null,
        wins: 0,
        surrendered: false,
        bot: s.bot,
        pid: null,
        awards: [],
      };
    });
    this.startPick(now);
  }

  get over(): boolean {
    return this.phase === 'over';
  }

  /** The live game's room (null: between games). */
  get liveRoom(): Room | null {
    return this.phase === 'game' ? this.room : null;
  }

  /** The seat `client` holds: its own connection, else its key (its account, else its browser id). */
  private sideOf(client: SeriesClient): Side | null {
    const meta = client.meta;
    for (const s of this.sides) {
      if (!s.human || s.surrendered) continue;
      if (s.client === client) return s;
      const k = s.meta;
      if (k?.userId != null ? k.userId === meta?.userId : k?.clientId != null && k.clientId === meta?.clientId) return s;
    }
    return null;
  }

  /** Whether `client`'s key has a seat here (a start pressed again comes back to it). */
  holds(client: SeriesClient): boolean {
    return this.phase !== 'over' && this.sideOf(client) !== null;
  }

  // ------------------------------------------------------------------ picks

  private allowed(s: Side): WeaponId[] {
    const left = s.pool.filter((w) => !s.used.includes(w));
    return left.length ? left : s.pool; // never stuck (a pool smaller than the games: repeats)
  }

  private startPick(now: number): void {
    this.phase = 'pick';
    this.pickUntil = now + BO3_PICK_MS;
    for (const s of this.sides) {
      s.pid = null;
      s.pick = null;
      if (!s.human) {
        // docs/SPEC-bot-pick-delay.md: decided now, locked a human-like while later
        const left = this.allowed(s);
        const weapon = left[Math.floor(this.deps.rng() * left.length)]!;
        const wait = Math.min(BO3_PICK_MS - BOT_PICK_LAST_MS, logNormal(BOT_PICK_MS, this.deps.rng));
        s.botPick = { weapon, lockAt: now + Math.max(500, wait) };
      }
    }
    this.sendViews(now);
  }

  /** docs/SPEC-bot-pick-delay.md: the fill bot locks its pick when its time comes (the game starts once every seat has). */
  private lockBotPicks(now: number): void {
    let locked = false;
    for (const s of this.sides) {
      if (s.human || s.pick !== null || !s.botPick || now < s.botPick.lockAt) continue;
      s.pick = s.botPick.weapon;
      locked = true;
    }
    if (!locked) return;
    if (this.sides.every((x) => x.pick !== null)) this.startGame(now);
    else this.sendViews(now);
  }

  /** docs/SPEC-ranked-bo3.md §2: this seat's pick (one it may still use); false: refused. */
  pickWeapon(client: SeriesClient, weapon: WeaponId, now: number): boolean {
    const s = this.sideOf(client);
    if (!s || this.phase !== 'pick' || !this.allowed(s).includes(weapon)) return false;
    s.pick = weapon;
    if (this.sides.every((x) => x.pick !== null)) this.startGame(now);
    else this.sendViews(now);
    return true;
  }

  private startGame(now: number): void {
    for (const s of this.sides) {
      if (s.pick === null) s.pick = s.botPick?.weapon ?? (this.game === 1 && this.allowed(s).includes(s.firstPick) ? s.firstPick : this.allowed(s)[0]!);
      s.botPick = null;
      if (!this.replay) s.used.push(s.pick);
    }
    this.replay = false;
    this.phase = 'game';
    const room = this.deps.openRoom(this.hook(), now);
    this.room = room;
    const humans = this.sides.filter((s) => s.human);
    const bot = this.sides.find((s) => !s.human);
    // an offline seat is seated with a stand-in connection and goes offline at once (its key takes it back)
    const seats: Seat[] = humans.map((s) => ({ client: s.client ?? standIn(s.meta), nick: s.nick, weapon: s.pick!, cosmetics: s.cosmetics }));
    const pids = room.seat(seats, bot ? 1 : 0, now, bot?.bot!.wpm, bot?.bot!.level, undefined, bot ? { nick: bot.nick, weapon: bot.pick!, trophies: bot.bot!.trophies, cosmetics: bot.cosmetics } : undefined);
    humans.forEach((s, i) => {
      s.pid = pids[i]!;
      if (s.client) s.client.onMatched(room, s.pid);
      else room.detach(s.pid);
    });
    if (bot) bot.pid = room.players().find((p) => p.isBot)?.id ?? null;
    this.sendViews(now);
  }

  // ------------------------------------------------------------------ the game's end (Room → hook)

  private hook(): SeriesHook {
    return {
      game: (rec) => this.gameOver(rec),
      ended: (award) => this.gameEnded(award),
      surrendered: (pid) => {
        const s = this.sides.find((x) => x.pid === pid);
        if (s) s.surrendered = true;
      },
    };
  }

  private gameOver(rec: MatchRecord): NonNullable<StoredMatch['series']> {
    this.endedAt = Date.parse(rec.at);
    if (this.startedAt === null) this.startedAt = new Date(this.endedAt - rec.durationMs).toISOString();
    const result = (s: Side) => rec.players.find((p) => p.pid === s.pid)?.result ?? 'loss';
    const quitter = this.sides.find((s) => s.surrendered);
    const winners = this.sides.filter((s) => result(s) === 'win');
    if (quitter) {
      // a surrender gives up the series: the other side wins it (this game is its win too)
      for (const s of winners) s.wins++;
      const other = this.sides.find((s) => s !== quitter)!;
      this.results.push(other.seat);
      this.finish('surrender', other.seat);
    } else if (winners.length === 1) {
      const w = winners[0]!;
      w.wins++;
      this.results.push(w.seat);
      if (w.wins >= BO3_WINS) this.finish('won', w.seat);
    } else if (this.sides.every((s) => result(s) === 'draw')) {
      this.replay = true; // §8.5: played again, same weapons, same number
    } else {
      this.results.push(null);
      this.finish('none', null); // nobody won (both offline at the end): both lose the series
    }
    const game = this.game;
    if (!this.replay && this.phase !== 'over') this.game = Math.min(BO3_GAMES, this.game + 1);
    // §5: a 2 : 0 — the winner's last game carries the sweep bonus (its first game's XP and coins say how much)
    const w = this.winner === null ? null : this.sides[this.winner]!;
    const sweep =
      this.phase === 'over' && this.endReason === 'won' && w && w.human && w.pid && this.sides.every((s) => s === w || s.wins === 0)
        ? { pid: w.pid, priorXp: w.awards[0]?.xpGain ?? 0, priorCoins: w.awards[0]?.coinGain ?? 0 }
        : undefined;
    return { id: this.id, gameNo: game, startedAt: this.startedAt, ...(sweep ? { sweep } : {}) };
  }

  private finish(reason: 'won' | 'surrender' | 'none', winner: number | null): void {
    this.phase = 'over';
    this.endReason = reason;
    this.winner = winner;
  }

  private gameEnded(award: MatchAward | null): { award: MatchAward | null; view: (pid: string) => SeriesView } {
    for (const s of this.sides) if (s.pid && award?.[s.pid]) s.awards.push(award[s.pid]!);
    const now = this.endedAt;
    let out: MatchAward | null = null;
    if (this.phase === 'over') {
      out = this.settle(now);
      this.deps.onOver(this);
    } else {
      this.phase = 'gap';
      this.gapUntil = now + BO3_GAP_MS;
    }
    const views = new Map(this.sides.filter((s) => s.pid).map((s) => [s.pid!, this.view(s, now)]));
    return { award: out, view: (pid) => views.get(pid)! };
  }

  /** The series' trophies (once) and each account's award over all its games (the end of the last game, or a surrender between games). */
  private settle(now: number): MatchAward | null {
    const trophies =
      this.deps.sink?.settleSeries?.({
        id: this.id,
        startedAt: this.startedAt ?? new Date(now).toISOString(),
        endedAt: new Date(now).toISOString(),
        endReason: this.endReason,
        games: this.sides[0]!.used.length,
        sweep: this.endReason === 'won' && this.sides.some((s) => s.wins === 0),
        players: this.sides.map((s) => ({
          seat: s.seat,
          userId: s.human ? (s.meta?.userId ?? null) : null,
          nick: s.nick,
          human: s.human,
          wins: s.wins,
          result: s.seat === this.winner ? 'win' : 'loss',
        })),
      }) ?? null;
    const out: MatchAward = {};
    for (const s of this.sides) {
      if (!s.human || !s.awards.length) continue;
      const a = mergeAwards(s.awards);
      const t = trophies?.[s.seat];
      if (t) a.trophies = t;
      out[s.pid ?? `seat${s.seat}`] = a;
      this.merged.set(s.seat, a);
    }
    return Object.keys(out).length ? out : null;
  }

  /** Each account's whole-series award once settled (by seat). */
  private readonly merged = new Map<number, PlayerAward>();

  // ------------------------------------------------------------------ connections

  /** The queue tick: the pick's clock, the gap after a game, the series' end. */
  tick(now: number): void {
    if (this.phase === 'pick' && now >= this.pickUntil) this.startGame(now);
    else if (this.phase === 'pick') this.lockBotPicks(now);
    else if (this.phase === 'gap' && now >= this.gapUntil) {
      for (const s of this.sides) if (s.pid) this.room?.release(s.pid);
      this.room = null;
      if (this.draining) this.abort();
      else if (this.replay) this.startGame(now);
      else this.startPick(now);
    }
  }

  /** A key's connection comes back: the pick (or the gap) is shown again, or the live game's offline seat is taken back. */
  resume(client: SeriesClient, now: number): boolean {
    const s = this.sideOf(client);
    if (!s || this.phase === 'over') return false;
    s.client = client;
    if (this.phase === 'game' && this.room && s.pid) {
      if (this.room.offlineSeat(client.meta) === s.pid) this.room.attach(s.pid, client, now);
      else this.room.rewelcome(s.pid, now);
      client.onMatched(this.room, s.pid);
    }
    client.send({ t: 'series', state: this.view(s, now) });
    return true;
  }

  /** The connection is gone (socket closed, tab taken over): the seat stays, offline (the live game's Room keeps its own). */
  drop(client: SeriesClient): void {
    for (const s of this.sides) if (s.client === client) s.client = null;
  }

  /** §4: the leave button between games gives up the series (in a game the Room's surrender does). */
  surrender(client: SeriesClient, now: number): boolean {
    const s = this.sideOf(client);
    if (!s || this.phase === 'over') return false;
    if (this.phase === 'game') return false; // the room handles it (Room.surrender → the hook)
    s.surrendered = true;
    s.client = null;
    this.finish('surrender', this.sides.find((x) => x !== s)!.seat);
    this.settle(now);
    this.deps.onOver(this);
    for (const x of this.sides) {
      const a = this.merged.get(x.seat);
      x.client?.send(a ? { t: 'series', state: this.view(x, now), award: a } : { t: 'series', state: this.view(x, now) });
    }
    return true;
  }

  /** The restart drain: between games the series stops now; in a game, after it (docs/SPEC-ranked-bo3.md §4). */
  drain(): void {
    this.draining = true;
    if (this.phase === 'pick') this.abort();
  }

  private abort(): void {
    this.phase = 'over';
    for (const s of this.sides) s.client?.send({ t: 'error', code: 'match_aborted' });
    this.deps.onOver(this);
  }

  // ------------------------------------------------------------------ views

  private view(me: Side, now: number): SeriesView {
    const order = [me, ...this.sides.filter((s) => s !== me)];
    return {
      game: this.game,
      phase: this.phase,
      until: this.phase === 'pick' ? this.pickUntil : this.phase === 'gap' ? this.gapUntil : null,
      serverNow: now,
      players: order.map((s) => ({
        nick: s.nick,
        wins: s.wins,
        used: [...s.used],
        picked: this.phase === 'pick' && s.pick !== null,
        // docs/SPEC-ranked-arena.md §2: the room draws each side (a bot: its series level and trophies; docs/SPEC-bot-looks.md: its looks)
        cosmetics: s.cosmetics,
        level: s.human ? (s.meta?.level ?? 1) : s.bot!.level,
        trophies: s.human ? (s.meta?.trophies ?? null) : (s.bot!.trophies ?? null),
      })),
      choices: this.allowed(me),
      mine: this.phase === 'pick' ? me.pick : null,
      winner: this.winner === null ? null : order.findIndex((s) => s.seat === this.winner),
      results: this.results.map((seat) => (seat === null ? null : order.findIndex((s) => s.seat === seat))),
      replay: this.replay,
    };
  }

  private sendViews(now: number): void {
    for (const s of this.sides) s.client?.send({ t: 'series', state: this.view(s, now) });
  }
}

/** A human's weapons (no session: every weapon), in the weapon table's order. */
function ownedPool(owned: readonly WeaponId[] | undefined): WeaponId[] {
  return owned ? WEAPON_IDS.filter((w) => owned.includes(w)) : [...WEAPON_IDS];
}

/** §2: the fill bot picks from its level's weapons and at least the three every ranked player has (wand, fire, frost). */
function botPool(level: number): WeaponId[] {
  const lv = botWeapons(level);
  return WEAPON_IDS.filter((w) => lv.includes(w) || w === 'wand' || w === 'fire' || w === 'frost');
}

/** An offline seat's stand-in connection: it hears nothing and is replaced by the key's next connection. */
function standIn(meta: Client['meta']): Client {
  return { send() {}, onRoomClosed() {}, meta };
}

/** One account's games summed into one award: XP and coins added up, the first game's before and the last game's after. */
export function mergeAwards(list: readonly PlayerAward[]): PlayerAward {
  const first = list[0]!;
  const last = list[list.length - 1]!;
  const sum = (f: (a: PlayerAward) => number) => list.reduce((n, a) => n + f(a), 0);
  const tags = new Map<string, number>();
  for (const a of list) for (const t of a.coins.tags) tags.set(t.tag, (tags.get(t.tag) ?? 0) + t.coins);
  const xpSweep = sum((a) => a.xp.sweep ?? 0);
  const coinSweep = sum((a) => a.coins.sweep ?? 0);
  return {
    xpBefore: first.xpBefore,
    xpGain: sum((a) => a.xpGain),
    xpAfter: last.xpAfter,
    levelBefore: first.levelBefore,
    levelAfter: last.levelAfter,
    xp: {
      base: sum((a) => a.xp.base),
      outcome: sum((a) => a.xp.outcome),
      accuracy: sum((a) => a.xp.accuracy),
      damage: sum((a) => a.xp.damage),
      ...(xpSweep ? { sweep: xpSweep } : {}),
      total: sum((a) => a.xp.total),
    },
    newRecords: [...new Set(list.flatMap((a) => a.newRecords))],
    coinsBefore: first.coinsBefore,
    coinGain: sum((a) => a.coinGain),
    coinsAfter: last.coinsAfter,
    coins: {
      total: sum((a) => a.coins.total),
      base: sum((a) => a.coins.base),
      outcome: sum((a) => a.coins.outcome),
      tags: [...tags].map(([tag, coins]) => ({ tag: tag as PlayerAward['coins']['tags'][number]['tag'], coins })),
      ...(coinSweep ? { sweep: coinSweep } : {}),
    },
  };
}
