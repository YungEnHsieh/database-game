/**
 * Raw match event stream (spec v2.12 §1). During play Room only pushes these
 * into an array; every derived number (PlayerRecord) is computed afterwards by
 * `summarize` (metrics.ts) — on the server at match end and offline by any
 * analysis tool, from the same function.
 *
 * Times: `t` and every other server time in an event (`until`, `landAt`, …) are
 * ms relative to the moment play started (`playStartedAt`); `cts` is the
 * client's own clock (absolute epoch ms; the server time when the client sent
 * none), used for typing speed only.
 *
 * Events are append-only: new information goes into new optional fields and
 * bumps EVENT_SCHEMA.
 */
import type { DeathCause, EndReason, FeedbackKind } from './protocol.js';
import type { WeaponId } from './weapons.js';

export interface EventBase {
  /** Per-match sequence number from 0; orders events within the same millisecond. */
  seq: number;
  /** Server time relative to playStartedAt (ms). */
  t: number;
}

/** `teleportLocked`: schema 1 only (the frost teleport lock was removed in v2.13). */
export type SubmitOutcome = 'ok' | 'miss' | Exclude<FeedbackKind, 'tutorialTarget'> | 'teleportLocked'; // v2.34.5: the tutorial's feedback is never logged
export type SubmitAction = 'shoot' | 'ult' | 'teleport' | 'shield';
export type ShotOutcome = 'hit' | 'blocked' | 'dodged' | 'empty';

export type MatchEventBody =
  /** Play starts: island names in id order. */
  | { type: 'start'; islands: string[] }
  /** A player was seated (t ≤ 0 for everybody seated before play started). */
  | { type: 'join'; pid: string }
  /** Left (disconnected) during play. */
  | { type: 'leave'; pid: string }
  /** A human's ping round trip (only valid samples: finite, 0 ≤ ms < 30 000). */
  | { type: 'rtt'; pid: string; ms: number }
  /**
   * The input buffer changed. `len` is the new length, `delta` new − old length
   * (> 0 letters added, ≤ 0 deleted / replaced; old = the server's buffer), `caps`
   * the new text is all caps. The text itself is not stored.
   */
  | { type: 'input'; pid: string; cts: number; len: number; delta: number; caps: boolean }
  /**
   * A judged submit (silently ignored ones are not events). `ok` with the action
   * and target island; `old`: the word was the island's old name (rename grace).
   */
  | {
      type: 'submit';
      pid: string;
      cts: number;
      outcome: SubmitOutcome;
      action?: SubmitAction;
      island?: number;
      old?: boolean;
    }
  /** A projectile left. `aimed` = the enemy on the target island at launch (null: empty island). */
  | {
      type: 'shot';
      pid: string;
      shot: number;
      from: number;
      to: number;
      aimed: string | null;
      ult: boolean;
      weapon: WeaponId;
      landAt: number;
      /** Schema 5: one of the vine ultimate's extra seeds (not the typed target; never any rage for the shooter). */
      seed?: true;
    }
  /**
   * A projectile landed. `pid` is the shooter, `victim` whoever stood on the island
   * (hit / blocked; null otherwise); `dmg` the HP actually removed (0 unless hit).
   * `dodged`: it was aimed at someone who is no longer there; `empty`: it was fired
   * at an empty island. `stacks` (frost hits): the victim's frost stacks after it;
   * `frozenUntil` / `lockedUntil`: the victim's new values when this hit set them
   * (`lockedUntil`: schema 1 only). `shatter` (schema 2): the third-stack shatter
   * damage, included in `dmg`. `thaw` (schema 2, v2.14): a normal frost bolt hit a
   * frozen victim and thawed them (freeze ends at `t`); `shatter` then is the thaw
   * shatter (8, capped by HP), also included in `dmg`. v2.20: any projectile thaws, the
   * third stack has no shatter any more, and `thawBy` (schema 4) names who the shatter is
   * credited to (whoever froze the victim; absent = the shooter). A frost ultimate on a
   * frozen victim carries both `thaw` and the new `frozenUntil` (thaw first, then re-freeze).
   */
  | {
      type: 'shotResult';
      shot: number;
      pid: string;
      result: ShotOutcome;
      victim: string | null;
      dmg: number;
      stacks?: number;
      frozenUntil?: number;
      lockedUntil?: number;
      shatter?: number;
      thaw?: true;
      thawBy?: string;
      /** Schema 5: a thunder ultimate hit — the victim's new stunnedUntil. */
      stunnedUntil?: number;
    }
  /** Teleport take-off. `stacks`: frost stacks carried; `underFire`: an enemy projectile was flying at the origin. */
  | { type: 'teleport'; pid: string; from: number; to: number; stacks: number; underFire: boolean; landAt: number }
  /**
   * Schema 2: a freeze (`cause`, `by` the shooter) landed while `pid` was channeling
   * the teleport `from` → `to`; the player stays on `from` and there is no `land`.
   */
  | { type: 'teleportCancel'; pid: string; from: number; to: number; cause: 'stacks' | 'ult' | 'stun'; by: string }
  /** Teleport landing (`fail`: someone landed there first, the player stays). */
  | { type: 'land'; pid: string; island: number; fail?: true }
  | { type: 'shield'; pid: string; until: number }
  | { type: 'shieldBreak'; pid: string; invulnUntil: number }
  /** An island got a new name (`by`: whose submit used it). */
  | { type: 'rename'; island: number; name: string; by: string }
  /** `pid` was typing this island's name when it was renamed. */
  | { type: 'renameTyping'; pid: string; island: number }
  /** `pid` lit scorch windows (`origin`: where the projectile landed). */
  | { type: 'scorch'; pid: string; origin: number; items: { island: number; from: number; until: number }[] }
  /**
   * Scorch damage taken by `pid`, credited to `by` (the scorch creditor), summed
   * over at most ~1000 ms of burning (`ms`). Flushed early when the creditor
   * changes, the player stops burning, lands elsewhere, dies, someone leaves or
   * the match ends. Schema 5: `kind` 'vine' is vine damage credited to the vine's owner `by`
   * (one aggregate per owner, flushed like scorch); absent = scorch.
   */
  | { type: 'dot'; pid: string; by: string; dmg: number; ms: number; kind?: 'scorch' | 'vine' }
  /** Schema 5: `pid` (a vine owner) got back `amount` HP drained from `by` over the matching `dot`. */
  | { type: 'heal'; pid: string; by: string; amount: number }
  /** Schema 5: a thunder ultimate stunned `pid` (`by` the shooter) until `until`. */
  | { type: 'stun'; pid: string; by: string; until: number }
  /** Schema 11 (docs/SPEC-wind-staff.md): the wind staff's ultimate pinned `pid` (no teleport; `by` the shooter) until `until`. */
  | { type: 'pin'; pid: string; by: string; until: number }
  /** Schema 5: `by`'s vine layers on `island` are now `layers` (+1 per seed; 0 when a burn cleared the island). */
  | { type: 'vine'; island: number; by: string; layers: number }
  /**
   * Schema 6: `pid` (vine staff) rooted with the ultimate; their vines wake at `awakeAt` (relative to the start of play).
   * Schema 7 (v2.39): rooted = landed (or a shield / freeze / stun ended) and standing still; no ultimate involved.
   */
  | { type: 'root'; pid: string; awakeAt: number }
  /** Schema 6: `pid`'s root ended. */
  | { type: 'unroot'; pid: string; cause: 'teleport' | 'shield' | 'freeze' | 'stun' | 'death' }
  /** Schema 6: `pid` fired the ultimate at their own island (CAPS with full rage): no projectile, only its area effect. */
  | { type: 'selfUlt'; pid: string; island: number }
  /** A normal frost hit added a stack (`stacks` after it). */
  | { type: 'frost'; pid: string; by: string; stacks: number }
  | { type: 'freeze'; pid: string; by: string; until: number; cause: 'stacks' | 'ult' }
  /** Rage went from not full to full; may fire several times a match (schema 9). */
  | { type: 'rageFull'; pid: string }
  /** Schema 9 only (SPEC-rage-skill): `pid`'s full-rage hold ran out; rage dropped from RAGE_MAX to `to`. Not written since schema 10. */
  | { type: 'rageDrop'; pid: string; to: number }
  /** `by`: the credited killer still in the room (null otherwise). */
  | { type: 'death'; pid: string; by: string | null; cause: DeathCause }
  | { type: 'respawn'; pid: string; island: number }
  /** HP of every player in match_players order (null once gone); at the start, every HP_TIMELINE_MS and at the end. */
  | { type: 'hp'; hp: (number | null)[] }
  /**
   * Match over. `ranking` lists the players still in the room; `place` is the
   * competition rank by the mode's win criterion (duel: alive, then HP; ffa:
   * score, then kills) — tied players share a place, so place 1 shared = draw.
   */
  | { type: 'end'; reason: EndReason; ranking: { pid: string; place: number }[] };

export type MatchEvent = EventBase & MatchEventBody;
export type MatchEventType = MatchEvent['type'];

/**
 * Bump when event fields change. 2 (v2.13): `shotResult.shatter`, `teleportCancel`;
 * v2.14 only adds the optional `shotResult.thaw` (still 2). 3 (v2.16): the events are
 * unchanged, but players start (and respawn) with `meta.players[i].hpMax` HP
 * (150 + level − 1) instead of always PLAYER_MAX_HP. 4 (v2.20): optional `shotResult.thawBy`;
 * any projectile can thaw, the third frost stack deals no shatter.
 * 5 (v2.31): thunder / vine — `stun`, `vine`, `heal` events, `shotResult.stunnedUntil`, `shot.seed`,
 * `dot.kind`, `teleportCancel.cause` 'stun', death cause 'vine'.
 * 6 (v2.37): `root`, `unroot`, `selfUlt` events, submit outcome 'rooted'; no rage for the vine staff, no seed ultimate.
 * 7 (v2.39): same events, new meaning — `root` is passive (a vine player stood still on an island; the vines wake
 * VINE_WAKE_MS later), never an ultimate, and submit outcome 'rooted' is no longer written; the vine staff has rage
 * again (seeds +13, the seed-all ultimate is back) and a vine bite gives its victim RAGE_PER_VINE_HP per HP.
 * 8 (scale-x10, docs/SPEC-scale-x10.md): same events; every HP / damage number is ×10 (`shotResult.dmg` / `shatter`,
 * `dot.dmg`, `heal.amount`, `hp.hp`, meta hpMax: start HP 1500), and `meta.players[].attack` (missing = ATTACK_BASE) is the
 * attack damage was scaled with. `summarize` brings schema < 8 to this scale (MatchMeta.eventSchema).
 * 9 (SPEC-rage-skill): rageDrop event; rage rules changed — no decay, nothing for being hit / seeds / vine bites, +11 reactive
 * dodge, +8 / +19 blocks, −6 per miss, full rage held 9 s then 83; rageFull may fire again after a drop.
 * 10 (SPEC-rage-keep): same events; full rage no longer drops (no hold), so `rageDrop` is not written any more.
 * 11 (docs/SPEC-wind-staff.md, trial): `pin` event; submit outcome 'pinned' (a teleport typed while pinned).
 */
export const EVENT_SCHEMA = 11;

/** Event types that carry no `pid` field (system events). */
export const SYSTEM_EVENT_TYPES: readonly MatchEventType[] = ['start', 'rename', 'hp', 'end', 'vine'];

/** Who an event is about / who did it (rename: the submitter); null for system events. */
export function eventPid(e: MatchEvent): string | null {
  if ('pid' in e) return e.pid;
  if (e.type === 'rename' || e.type === 'vine') return e.by;
  return null;
}

/** pid → place from the match's `end` event (players who left before the end have none). */
export function endPlaces(events: readonly MatchEvent[]): Map<string, number> {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === 'end') return new Map(e.ranking.map((r) => [r.pid, r.place]));
  }
  return new Map();
}
