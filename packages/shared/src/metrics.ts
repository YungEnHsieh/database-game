/**
 * Derived match metrics (spec v2.12 §2): `summarize(events, meta)` turns a
 * match's raw event stream (events.ts) into the PlayerRecord numbers. Pure — no
 * Node modules — so the server (at match end), the DB rebuild tool and any
 * offline analysis all use this one definition.
 *
 * Time-integrated fields (frozenMs, lockedMs, rageFullMs) are sums over the
 * server's per-tick settlement, which only adds TICK_MS for a player that is
 * alive and in the room at that tick. summarize replays those ticks on a virtual
 * TICK_MS grid from the start of play; in the deterministic simulation the grid
 * is exactly the server's ticks (so the numbers equal the old live counters), on
 * a live server it is within a tick per interval.
 */
import { PLAYER_MAX_HP, TICK_MS, VINE_BURN_CLEAR_MS, type GameMode } from './constants.js';
import type { MatchEvent, SubmitOutcome } from './events.js';
import type { EndReason, MatchRecord, MedianP90, PlayerRecord, RecordBotProfile, RecordFeedbackKind } from './protocol.js';
import type { WeaponId } from './weapons.js';

/** Typing pauses longer than this are not typing time (wpm). */
export const PAUSE_MS = 2000;
/** Only reactions within this window are sampled. */
export const REACTION_WINDOW_MS = 3000;
/** A rename the player never answered stops being tracked after this. */
export const RENAME_WINDOW_MS = 10_000;

// ---------------------------------------------------------------- number helpers

/** Linear-interpolated quantile of a sorted array. */
export function quantile(sorted: readonly number[], q: number): number {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

export const sortNum = (a: readonly number[]): number[] => [...a].sort((x, y) => x - y);
export const r0 = (n: number): number => Math.round(n);
export const r1 = (n: number): number => Math.round(n * 10) / 10;
export const r3 = (n: number): number => Math.round(n * 1000) / 1000;
export const ratio = (n: number, d: number): number | null => (d > 0 ? r3(n / d) : null);

export function medP90(a: readonly number[]): MedianP90 | null {
  if (!a.length) return null;
  const s = sortNum(a);
  return { median: r0(quantile(s, 0.5)), p90: r0(quantile(s, 0.9)) };
}

// ---------------------------------------------------------------- typing speed

/** Submit outcomes after which the server cleared the buffer: the next letter starts a new word. */
export const clearsBuffer = (outcome: SubmitOutcome): boolean => outcome === 'ok' || outcome === 'miss' || outcome === 'rageNotFull';

/**
 * `wpm`, the one accumulator (spec v2.12 §2): letters typed within PAUSE_MS of the key before (a key, or a submit that
 * cleared the buffer) over the time between them — a longer gap is not typing time. Fed a player's `input` and
 * `submit` events in order; constant memory. `summarize` keeps one per player; the dungeon's result card keeps one per
 * run (docs/SPEC-pve-card-wpm.md, `CardWpm` in dungeon.ts), so both show the same number.
 */
export class TypingSpeed {
  letters = 0;
  ms = 0;
  /** The previous key's (or buffer-clearing submit's) cts; 0: none yet. */
  private last = 0;

  /** An `input` event: `delta` > 0 letters added, ≤ 0 deleted / replaced. */
  input(cts: number, delta: number): void {
    if (delta > 0 && this.last && cts - this.last <= PAUSE_MS && cts >= this.last) {
      this.letters += delta;
      this.ms += cts - this.last;
    }
    this.last = cts;
  }

  /** A `submit` event. */
  submit(cts: number, outcome: SubmitOutcome): void {
    if (clearsBuffer(outcome)) this.last = cts;
  }

  /** One decimal; null with no typing time. */
  get wpm(): number | null {
    return this.ms > 0 ? r1(this.letters / 5 / (this.ms / 60_000)) : null;
  }
}

// ---------------------------------------------------------------- types

/** Static facts about one participant (everything summarize cannot see in the events). */
export interface PlayerMeta {
  pid: string;
  nick: string;
  human: boolean;
  clientId: string | null;
  userAgent: string | null;
  botProfile: RecordBotProfile | null;
  botWpm: number | null;
  weapon: WeaponId;
  /** Seat time, ms after the room opened. */
  joinedAtMs: number;
  /**
   * v2.16: level at join and its HP cap (start / respawn HP). Missing in matches
   * recorded before v2.16 (fixtures, old DB rows): level 1 / LEGACY_MAX_HP (they are all older than scale-x10).
   */
  level?: number;
  hpMax?: number;
  /** scale-x10: attack at join; missing = ATTACK_BASE. */
  attack?: number;
}

/** PLAYER_MAX_HP before scale-x10: a meta without hpMax predates v2.16, so its events are at the old scale. */
const LEGACY_MAX_HP = PLAYER_MAX_HP / 10;

export interface MatchMeta {
  mode: GameMode;
  islands: number;
  islandNames: string[];
  durationMs: number;
  /** In match_players / hpTimeline order. */
  players: PlayerMeta[];
  /**
   * scale-x10: the EVENT_SCHEMA the events were written with (from the DB). Below 8, HP and damage are at a tenth of
   * today's scale and `summarize` converts them; missing (Room's own end-of-match call, fixtures) = taken as is.
   */
  eventSchema?: number;
}

export interface MatchSummary {
  players: PlayerRecord[];
  hpTimeline: MatchRecord['hpTimeline'];
  firstHitAt: number | null;
  winner: string | null;
  endReason: EndReason | null;
  /** The first bot's profile (null without bots). */
  botProfile: RecordBotProfile | null;
}

// ---------------------------------------------------------------- per-player accumulator

class Acc {
  // presence / state
  present = true;
  leftAt: number | null = null;
  alive = true;
  /** v2.16: start / respawn HP. */
  readonly hpMax: number;
  hp: number;
  kills = 0;
  deaths = 0;
  frozenUntil = 0;
  lockedUntil = 0;
  /** v2.31: thunder-ultimate stun end (the old rageNotFull stun was never an event). */
  stunnedUntil = 0;
  rageFull = false;
  /** The last virtual tick's contribution (undone when the match ended inside that tick before this player settled). */
  last: { tau: number; frozen: number; locked: number; rage: number; stun: number } | null = null;

  // typing
  keystrokes = 0;
  backspaces = 0;
  /** `wpm`. */
  readonly typing = new TypingSpeed();
  /** v2.21.2 wpmIntra: letter pairs inside one word only (0 = no previous letter in this word). */
  intraLetters = 0;
  intraMs = 0;
  intraKeyTs = 0;
  wordStartTs = 0;
  readonly wordMs: number[] = [];
  submits = 0;
  okSubmits = 0;
  misses = 0;
  readonly feedback: Record<RecordFeedbackKind, number> = { rageNotFull: 0, shieldCd: 0, teleportLocked: 0, frozen: 0, ultOwnIsland: 0, rooted: 0, pinned: 0 };

  // offence
  shots = 0;
  ults = 0;
  ultsAtEmptyIsland = 0;
  hits = 0;
  blocked = 0;
  dodged = 0;
  empty = 0;
  dmgDealt = 0;
  dmgTaken = 0;
  scorchDealt = 0;
  scorchTaken = 0;
  ultDmgDealt = 0;
  ultKills = 0;
  rageFullMs = 0;
  rageDrops = 0;

  // defence
  incoming = 0;
  pendingLaunches: number[] = [];
  readonly reactions: number[] = [];
  dodgedAway = 0;
  shieldBlocks = 0;
  hitsTaken = 0;
  ultsBlocked = 0;
  shieldsUsed = 0;
  teleports = 0;
  teleportsUnderFire = 0;
  arrivedAt: number | null = 0;
  readonly stays: number[] = [];

  // frost
  at1 = 0;
  at2 = 0;
  frozenByStacks = 0;
  frozenByUlt = 0;
  frozenMs = 0;
  lockedMs = 0;
  shatterDealt = 0;
  shatterTaken = 0;
  teleportsCancelled = 0;
  thawsDealt = 0;
  thawsTaken = 0;

  // v2.31
  stunsDealt = 0;
  stunsTaken = 0;
  stunMsTaken = 0;
  vineDealt = 0;
  vineTaken = 0;
  healed = 0;
  seedsPlanted = 0;
  layersCleared = 0;

  // v2.37
  roots = 0;
  rootedMs = 0;
  /** Rooted since (null: not rooted). */
  rootedAt: number | null = null;

  readonly renamePending = new Map<number, number>();
  readonly renameReacts: number[] = [];
  readonly rtts: number[] = [];

  constructor(readonly meta: PlayerMeta) {
    this.hpMax = meta.hpMax ?? LEGACY_MAX_HP;
    this.hp = this.hpMax;
  }

  unroot(t: number): void {
    if (this.rootedAt !== null) this.rootedMs += t - this.rootedAt;
    this.rootedAt = null;
  }

  leaveIsland(t: number): void {
    if (this.arrivedAt !== null) this.stays.push(t - this.arrivedAt);
    this.arrivedAt = null;
  }
}

/**
 * Where an event sits relative to the per-tick settlement of a tick at the same
 * time: 'pre' happens before it (projectile resolution, landings — the tick then
 * counts the new state), 'post' after it (bot submits, respawns, scorch deaths,
 * disconnects — the tick counted the old state). Events that change no
 * time-integrated state are 'pre' (order does not matter for them).
 */
function isPost(e: MatchEvent): boolean {
  switch (e.type) {
    case 'submit':
      return e.outcome === 'ok' && e.action === 'ult';
    case 'respawn':
    case 'leave':
      return true;
    case 'death':
      return e.cause === 'scorch' || e.cause === 'vine';
    case 'end':
      return e.reason === 'disconnect';
    default:
      return false;
  }
}

// ---------------------------------------------------------------- summarize

/**
 * scale-x10 §1.5, the one conversion: events of schema < 8 stored HP and damage at a tenth of today's scale; ×10 the
 * HP / damage fields and the start HP before anything reads them. Schema ≥ 8 or unknown: untouched.
 */
function toCurrentScale(events: readonly MatchEvent[], meta: MatchMeta): [readonly MatchEvent[], MatchMeta] {
  if (meta.eventSchema === undefined || meta.eventSchema >= 8) return [events, meta];
  const x = (n: number) => n * 10;
  return [
    events.map((e): MatchEvent => {
      switch (e.type) {
        case 'shotResult':
          return { ...e, dmg: x(e.dmg), ...(e.shatter !== undefined ? { shatter: x(e.shatter) } : {}) };
        case 'dot':
          return { ...e, dmg: x(e.dmg) };
        case 'heal':
          return { ...e, amount: x(e.amount) };
        case 'hp':
          return { ...e, hp: e.hp.map((h) => (h === null ? null : x(h))) };
        default:
          return e;
      }
    }),
    { ...meta, players: meta.players.map((p) => ({ ...p, hpMax: x(p.hpMax ?? LEGACY_MAX_HP) })) },
  ];
}

export function summarize(rawEvents: readonly MatchEvent[], rawMeta: MatchMeta): MatchSummary {
  const [events, meta] = toCurrentScale(rawEvents, rawMeta);
  const accs = meta.players.map((m) => new Acc(m));
  const byPid = new Map(accs.map((a) => [a.meta.pid, a]));
  const present = (pid: string | null | undefined): Acc | undefined => {
    if (!pid) return undefined;
    const a = byPid.get(pid);
    return a?.present ? a : undefined;
  };
  const shots = new Map<number, { aimed: string | null; ult: boolean }>();
  const hpTimeline: MatchRecord['hpTimeline'] = [];
  let firstHitAt: number | null = null;
  let endT: number | null = null;
  let endReason: EndReason | null = null;
  let ranking: { pid: string; place: number }[] | null = null;
  let lastDeath: { t: number; pid: string; cause: string } | null = null;
  // v2.31: burning windows per island (who lit them) and vine layers per island and owner, to credit layersCleared.
  const burns = new Map<number, { from: number; until: number; by: string }[]>();
  const vines = new Map<number, Map<string, number>>();

  // Virtual settlement ticks at TICK_MS, 2·TICK_MS, … after the start.
  let tau = TICK_MS;
  const settle = (at: number): void => {
    for (const a of accs) {
      if (!a.present || !a.alive) continue;
      const c = {
        tau: at,
        frozen: at < a.frozenUntil ? TICK_MS : 0,
        locked: at < a.lockedUntil ? TICK_MS : 0,
        rage: a.rageFull ? TICK_MS : 0,
        stun: at < a.stunnedUntil ? TICK_MS : 0,
      };
      a.frozenMs += c.frozen;
      a.lockedMs += c.locked;
      a.rageFullMs += c.rage;
      a.stunMsTaken += c.stun;
      a.last = c;
    }
  };
  const advance = (t: number, inclusive: boolean): void => {
    while (tau < t || (inclusive && tau === t)) {
      settle(tau);
      tau += TICK_MS;
    }
  };

  for (const e of events) {
    if (endT !== null) break;
    advance(e.t, isPost(e));
    switch (e.type) {
      case 'start':
      case 'join':
      case 'rename':
      case 'frost':
      case 'shield':
      case 'shieldBreak':
      case 'selfUlt':
        break;
      case 'root': {
        const a = byPid.get(e.pid);
        if (a && a.rootedAt === null) {
          a.roots++;
          a.rootedAt = e.t;
        }
        break;
      }
      case 'unroot':
        byPid.get(e.pid)?.unroot(e.t);
        break;
      case 'scorch': {
        for (const it of e.items) {
          const list = burns.get(it.island) ?? [];
          list.push({ from: it.from, until: it.until, by: e.pid });
          burns.set(it.island, list);
        }
        break;
      }
      case 'vine': {
        const owners = vines.get(e.island) ?? new Map<string, number>();
        vines.set(e.island, owners);
        if (e.layers > 0) {
          owners.set(e.by, e.layers);
          const a = present(e.by);
          if (a) a.seedsPlanted++;
          break;
        }
        // Cleared by a burn of VINE_BURN_CLEAR_MS: credit the earliest-started window that qualifies.
        const before = owners.get(e.by) ?? 0;
        owners.delete(e.by);
        let lit: { from: number; by: string } | null = null;
        for (const w of burns.get(e.island) ?? []) {
          if (e.t < w.from + VINE_BURN_CLEAR_MS || e.t >= w.until) continue;
          if (!lit || w.from < lit.from) lit = w;
        }
        const burner = present(lit?.by);
        if (burner) burner.layersCleared += before;
        break;
      }
      case 'stun': {
        const a = byPid.get(e.pid);
        if (a) {
          a.stunnedUntil = Math.max(a.stunnedUntil, e.until);
          a.stunsTaken++;
        }
        const by = present(e.by);
        if (by) by.stunsDealt++;
        break;
      }
      case 'heal': {
        const a = byPid.get(e.pid);
        if (!a) break;
        a.healed += e.amount;
        if (a.alive) a.hp = Math.min(a.hpMax, a.hp + e.amount);
        break;
      }
      case 'leave': {
        const a = byPid.get(e.pid);
        if (!a || !a.present) break;
        a.present = false;
        a.leftAt = e.t;
        a.leaveIsland(e.t);
        a.unroot(e.t);
        break;
      }
      case 'rtt': {
        const a = byPid.get(e.pid);
        if (a && Number.isFinite(e.ms) && e.ms >= 0 && e.ms < 30_000) a.rtts.push(e.ms);
        break;
      }
      case 'input': {
        const a = byPid.get(e.pid);
        if (!a) break;
        const ts = e.cts;
        a.typing.input(ts, e.delta);
        if (e.delta > 0) {
          a.keystrokes += e.delta;
          if (a.intraKeyTs && e.len - e.delta > 0 && ts - a.intraKeyTs <= PAUSE_MS && ts >= a.intraKeyTs) {
            a.intraLetters += e.delta;
            a.intraMs += ts - a.intraKeyTs;
          }
          if (e.len - e.delta === 0) a.wordStartTs = ts;
        } else {
          a.backspaces++;
          if (e.len === 0) a.wordStartTs = 0;
        }
        a.intraKeyTs = ts;
        break;
      }
      case 'submit': {
        const a = byPid.get(e.pid);
        if (!a) break;
        const ts = e.cts;
        a.submits++;
        if (e.outcome === 'ok') a.okSubmits++;
        else if (e.outcome === 'miss') a.misses++;
        else a.feedback[e.outcome]++;
        a.typing.submit(ts, e.outcome);
        if (clearsBuffer(e.outcome)) {
          if (a.wordStartTs && ts >= a.wordStartTs) a.wordMs.push(ts - a.wordStartTs);
          a.wordStartTs = 0;
          // The buffer is cleared server-side: the next letter starts a new word.
          a.intraKeyTs = 0;
        }
        for (const at of a.pendingLaunches) if (e.t - at <= REACTION_WINDOW_MS) a.reactions.push(e.t - at);
        a.pendingLaunches = [];
        if (e.outcome === 'ok') {
          if (e.action === 'shoot') a.shots++;
          else if (e.action === 'ult') {
            a.ults++;
            a.rageFull = false;
          } else if (e.action === 'shield') a.shieldsUsed++;
          if (e.island !== undefined) {
            const at = a.renamePending.get(e.island);
            if (at !== undefined && e.t - at <= RENAME_WINDOW_MS) a.renameReacts.push(e.t - at);
            a.renamePending.delete(e.island);
            for (const [id, rt] of a.renamePending) if (e.t - rt > RENAME_WINDOW_MS) a.renamePending.delete(id);
          }
        }
        break;
      }
      case 'shot': {
        shots.set(e.shot, { aimed: e.aimed, ult: e.ult });
        const a = byPid.get(e.pid);
        if (a && e.ult && e.aimed === null) a.ultsAtEmptyIsland++;
        const v = present(e.aimed);
        if (v) {
          v.incoming++;
          v.pendingLaunches = v.pendingLaunches.filter((at) => e.t - at <= REACTION_WINDOW_MS);
          v.pendingLaunches.push(e.t);
        }
        break;
      }
      case 'shotResult': {
        const sh = shots.get(e.shot) ?? { aimed: null, ult: false };
        shots.delete(e.shot);
        const shooter = present(e.pid);
        const aimed = present(sh.aimed);
        if (e.result === 'dodged' || e.result === 'empty') {
          if (shooter) {
            if (sh.aimed) shooter.dodged++;
            else shooter.empty++;
          }
          if (aimed && aimed.alive) aimed.dodgedAway++;
          break;
        }
        const victim = present(e.victim);
        if (!victim) break;
        const victimIsAimed = victim === aimed;
        if (aimed && !victimIsAimed && aimed.alive) aimed.dodgedAway++;
        if (e.result === 'blocked') {
          if (shooter) shooter.blocked++;
          if (victimIsAimed) {
            victim.shieldBlocks++;
            if (sh.ult) victim.ultsBlocked++;
          }
          break;
        }
        // hit
        if (firstHitAt === null) firstHitAt = e.t;
        // docs/SPEC-coin-highlights-v2.md §1.5: an ultimate of mine took the victim's last HP
        if (sh.ult && shooter && shooter !== victim && victim.hp > 0 && victim.hp - e.dmg <= 0) shooter.ultKills++;
        victim.hp = Math.max(0, victim.hp - e.dmg);
        victim.dmgTaken += e.dmg;
        if (victimIsAimed) victim.hitsTaken++;
        // v2.20: the thaw shatter is credited to `thawBy` (whoever froze the victim); old events
        // have no thawBy and credit the shooter, exactly as before.
        const shatter = e.shatter ?? 0;
        const thawer = e.thaw && e.thawBy !== undefined && e.thawBy !== e.pid ? present(e.thawBy) : shooter;
        const own = thawer === shooter ? e.dmg : e.dmg - shatter;
        if (shooter) {
          shooter.hits++;
          shooter.dmgDealt += own;
          // Ultimates never carried a shatter before v2.20; the thaw part is not ultimate damage.
          if (sh.ult) shooter.ultDmgDealt += e.dmg - shatter;
        }
        if (thawer && thawer !== shooter) thawer.dmgDealt += shatter;
        if (shatter && thawer) thawer.shatterDealt += shatter;
        if (shatter) victim.shatterTaken += shatter;
        if (e.lockedUntil !== undefined) victim.lockedUntil = Math.max(victim.lockedUntil, e.lockedUntil);
        if (e.thaw) {
          // v2.14 shatter the ice: the freeze ends here (v2.20: before a frost ultimate re-freezes).
          victim.frozenUntil = Math.min(victim.frozenUntil, e.t);
          victim.thawsTaken++;
          if (thawer) thawer.thawsDealt++;
        }
        if (e.frozenUntil !== undefined) victim.frozenUntil = Math.max(victim.frozenUntil, e.frozenUntil);
        break;
      }
      case 'freeze': {
        const a = byPid.get(e.pid);
        if (!a) break;
        a.frozenUntil = Math.max(a.frozenUntil, e.until);
        // Schema 1: a freeze also teleport-locked, but its shotResult always carried that lockedUntil.
        if (e.cause === 'stacks') a.frozenByStacks++;
        else a.frozenByUlt++;
        break;
      }
      case 'rageFull': {
        const a = byPid.get(e.pid);
        if (a) a.rageFull = true;
        break;
      }
      case 'rageDrop': {
        const a = byPid.get(e.pid);
        if (!a) break;
        a.rageFull = false;
        a.rageDrops++;
        break;
      }
      case 'teleport': {
        const a = byPid.get(e.pid);
        if (!a) break;
        a.teleports++;
        if (e.underFire) a.teleportsUnderFire++;
        if (e.stacks === 1) a.at1++;
        else if (e.stacks >= 2) a.at2++;
        break;
      }
      case 'teleportCancel': {
        // The player never left: the stay goes on.
        const a = byPid.get(e.pid);
        if (a) a.teleportsCancelled++;
        break;
      }
      case 'land': {
        const a = byPid.get(e.pid);
        if (!a || e.fail) break;
        a.leaveIsland(e.t);
        a.arrivedAt = e.t;
        break;
      }
      case 'renameTyping': {
        byPid.get(e.pid)?.renamePending.set(e.island, e.t);
        break;
      }
      case 'dot': {
        const v = byPid.get(e.pid);
        if (!v) break;
        v.hp = Math.max(0, v.hp - e.dmg);
        v.dmgTaken += e.dmg;
        const vine = e.kind === 'vine';
        if (vine) v.vineTaken += e.dmg;
        else v.scorchTaken += e.dmg;
        const caster = present(e.by);
        if (caster && caster !== v) {
          caster.dmgDealt += e.dmg;
          if (vine) caster.vineDealt += e.dmg;
          else caster.scorchDealt += e.dmg;
        }
        break;
      }
      case 'death': {
        const a = byPid.get(e.pid);
        if (!a) break;
        a.alive = false;
        a.hp = 0;
        a.deaths++;
        const k = e.by ? byPid.get(e.by) : undefined;
        if (k && k !== a) k.kills++;
        a.leaveIsland(e.t);
        lastDeath = { t: e.t, pid: e.pid, cause: e.cause };
        break;
      }
      case 'respawn': {
        const a = byPid.get(e.pid);
        if (!a) break;
        a.alive = true;
        a.hp = a.hpMax;
        a.rageFull = false;
        a.frozenUntil = 0;
        a.lockedUntil = 0;
        a.stunnedUntil = 0;
        a.arrivedAt = e.t;
        break;
      }
      case 'hp':
        hpTimeline.push([e.t, ...e.hp]);
        break;
      case 'end':
        endT = e.t;
        endReason = e.reason;
        ranking = e.ranking;
        break;
    }
  }

  const now = endT ?? meta.durationMs;
  if (endT === null) advance(now, false);
  // A duel that ended on a scorch (v2.31: or vine) kill ended inside that tick's settlement: the
  // players settled after the victim never got that tick.
  if (endReason === 'kill' && lastDeath && (lastDeath.cause === 'scorch' || lastDeath.cause === 'vine') && lastDeath.t === now) {
    const vi = accs.findIndex((a) => a.meta.pid === lastDeath!.pid);
    for (let i = vi + 1; i < accs.length; i++) {
      const a = accs[i]!;
      if (a.last?.tau !== now) continue;
      a.frozenMs -= a.last.frozen;
      a.lockedMs -= a.last.locked;
      a.rageFullMs -= a.last.rage;
      a.stunMsTaken -= a.last.stun;
      a.last = null;
    }
  }

  const place = new Map((ranking ?? []).map((r) => [r.pid, r.place]));
  const firsts = (ranking ?? []).filter((r) => r.place === 1);
  const winner = firsts.length === 1 ? firsts[0]!.pid : null;

  const players: PlayerRecord[] = accs.map((a) => {
    const m = a.meta;
    const leftEarly = a.leftAt !== null;
    const result = leftEarly
      ? 'loss'
      : m.pid === winner
        ? 'win'
        : place.get(m.pid) === 1
          ? 'draw'
          : 'loss';
    const until = a.leftAt ?? now;
    a.unroot(until);
    const activeMs = Math.max(0, until);
    const stays = a.arrivedAt !== null ? [...a.stays, until - a.arrivedAt] : a.stays;
    const react = sortNum(a.reactions);
    const sortedStays = sortNum(stays);
    const renames = sortNum(a.renameReacts);
    return {
      pid: m.pid,
      nick: m.nick,
      human: m.human,
      clientId: m.human ? m.clientId : null,
      botProfile: m.human ? null : m.botProfile,
      botWpm: m.human ? null : m.botWpm,
      weapon: m.weapon,
      level: m.level ?? 1,
      hpMax: a.hpMax,
      ...(m.attack !== undefined ? { attack: m.attack } : {}),
      result,
      finalHp: a.hp,
      kills: a.kills,
      deaths: a.deaths,
      userAgent: m.human ? m.userAgent : null,
      rttMs: m.human ? medP90(a.rtts) : null,
      joinedAtMs: m.joinedAtMs,
      leftEarly,
      wpm: a.typing.wpm,
      wpmIntra: a.intraMs > 0 ? r1(a.intraLetters / 5 / (a.intraMs / 60_000)) : null,
      wpmRaw: activeMs > 0 && a.keystrokes > 0 ? r1(a.keystrokes / 5 / (activeMs / 60_000)) : null,
      accuracy: ratio(a.okSubmits, a.submits),
      keystrokes: a.keystrokes,
      backspaces: a.backspaces,
      submits: a.submits,
      misses: a.misses,
      wordMs: medP90(a.wordMs),
      feedback: { ...a.feedback },
      shots: a.shots,
      ults: a.ults,
      ultsAtEmptyIsland: a.ultsAtEmptyIsland,
      hits: a.hits,
      blocked: a.blocked,
      dodged: a.dodged,
      empty: a.empty,
      dmgDealt: a.dmgDealt,
      dmgTaken: a.dmgTaken,
      scorchDealt: a.scorchDealt,
      scorchTaken: a.scorchTaken,
      ultDmgDealt: a.ultDmgDealt,
      ultKills: a.ultKills,
      rageFullMs: r0(a.rageFullMs),
      rageDrops: a.rageDrops,
      incoming: a.incoming,
      reaction: react.length
        ? { median: r0(quantile(react, 0.5)), p25: r0(quantile(react, 0.25)), p75: r0(quantile(react, 0.75)), samples: react.length }
        : null,
      dodgeRate: ratio(a.dodgedAway, a.incoming),
      shieldRate: ratio(a.shieldBlocks, a.incoming),
      ignoreRate: ratio(a.hitsTaken, a.incoming),
      shieldsUsed: a.shieldsUsed,
      shieldBlocks: a.shieldBlocks,
      ultsBlocked: a.ultsBlocked,
      teleports: a.teleports,
      teleportsUnderFire: a.teleportsUnderFire,
      stayMs: sortedStays.length ? { median: r0(quantile(sortedStays, 0.5)), max: r0(sortedStays.at(-1)!) } : null,
      stackLeave: { at1: a.at1, at2: a.at2 },
      frozenByStacks: a.frozenByStacks,
      frozenByUlt: a.frozenByUlt,
      frozenMs: r0(a.frozenMs),
      lockedMs: r0(a.lockedMs),
      shatterDealt: a.shatterDealt,
      shatterTaken: a.shatterTaken,
      teleportsCancelled: a.teleportsCancelled,
      thawsDealt: a.thawsDealt,
      thawsTaken: a.thawsTaken,
      stunsDealt: a.stunsDealt,
      stunsTaken: a.stunsTaken,
      stunMsTaken: r0(a.stunMsTaken),
      vineDealt: a.vineDealt,
      vineTaken: a.vineTaken,
      healed: a.healed,
      seedsPlanted: a.seedsPlanted,
      layersCleared: a.layersCleared,
      roots: a.roots,
      rootedMs: a.rootedMs,
      renameReactMs: renames.length ? { median: r0(quantile(renames, 0.5)), samples: renames.length } : null,
    };
  });

  return {
    players,
    hpTimeline,
    firstHitAt,
    winner,
    endReason,
    botProfile: meta.players.find((p) => !p.human)?.botProfile ?? null,
  };
}

/** Identity and bookkeeping of a stored match that summarize does not derive. */
export interface MatchRecordHead {
  id: string;
  schema: MatchRecord['schema'];
  version: string;
  /** ISO end time. */
  at: string;
  roomId: string;
}

/** The full MatchRecord of a match from its summary (server at match end, DB rebuild). */
export function toMatchRecord(head: MatchRecordHead, meta: MatchMeta, s: MatchSummary, endReason: EndReason): MatchRecord {
  return {
    schema: head.schema,
    id: head.id,
    version: head.version,
    at: head.at,
    roomId: head.roomId,
    mode: meta.mode,
    islands: meta.islands,
    islandNames: meta.islandNames,
    durationMs: meta.durationMs,
    endReason,
    winner: s.winner,
    humans: s.players.filter((p) => p.human).length,
    bots: s.players.filter((p) => !p.human).length,
    botProfile: s.botProfile,
    hpTimeline: s.hpTimeline,
    firstHitAt: s.firstHitAt,
    players: s.players,
  };
}
