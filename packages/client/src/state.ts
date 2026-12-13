import {
  type MatchAward,
  type MatchRecord,
  KILL_SCORE,
  NO_COSMETICS,
  PLAYER_MAX_HP,
  WEAPONS,
  VINE_WAKE_MS,
  applyScorch,
  type FeedbackKind,
  type GameMode,
  type Island,
  type PlayerState,
  type RankEntry,
  type RoomState,
  type S2C,
  type ScorchItem,
  type Shot,
  type WeaponId,
} from '@typewizard/shared';
import { Emitter } from './emitter.js';

/** Visual events the scene consumes once (flashes, floating numbers). */
export type FxEvent =
  | {
      kind: 'hit';
      islandId: number;
      amount: number;
      weapon: WeaponId;
      ult: boolean;
      victimId?: string;
      from?: number;
      shooterId?: string;
      /** Frost hit: the victim's stacks after it (0 after the freezing third stack). */
      frostStacks?: number;
      /** Thaw shatter damage on top of `amount` (v2.13–v2.19 also the third-stack shatter). */
      shatter?: number;
      /** v2.14 shatter the ice (v2.20: any projectile): this hit thawed a frozen victim. */
      thawed?: boolean;
      /** v2.20: who the shatter is credited to (whoever froze the victim). */
      thawBy?: string;
      /** docs/SPEC-star-staff.md: the star it was (it lands at its own spot on the island). */
      burst?: { i: number; n: number; at: number };
    }
  /** `broken`: the one-hit shield broke on this block (bubble shatters). */
  | { kind: 'blocked'; islandId: number; weapon: WeaponId; ult: boolean; victimId?: string; from?: number; shooterId?: string; broken: boolean }
  /**
   * A player's frost stacks changed. `cause`: 'hit' (+1), 'freeze' (third stack or
   * any freeze cleared them), 'decay', 'reset' (death).
   */
  | { kind: 'frost'; pid: string; stacks: number; prev: number; cause: 'hit' | 'freeze' | 'decay' | 'reset' }
  /** `aimedAt` (docs/SPEC-first-match-teaches.md §1.7): who stood on the island when the shot left — they got away (none: it was empty). */
  | { kind: 'dodged'; islandId: number; weapon: WeaponId; ult: boolean; from?: number; shooterId?: string; burst?: { i: number; n: number; at: number }; aimedAt?: string }
  /** A projectile left `from` (recoil + muzzle flash on the shooter). */
  | { kind: 'launch'; pid: string; from: number; to: number; weapon: WeaponId; ult: boolean }
  /** The server refused the local player's submit (buffer kept). */
  | { kind: 'feedback'; pid: string; reason: FeedbackKind; target?: string }
  | { kind: 'shield'; islandId: number; pid: string }
  | { kind: 'teleportBegin'; pid: string }
  | { kind: 'teleport'; from: number; to: number; pid: string }
  | { kind: 'teleportFail'; islandId: number; pid: string }
  /** v2.13: a freeze cancelled `pid`'s channel; they stay on `islandId` (`to`: the destination they never reached). */
  | { kind: 'teleportCancel'; pid: string; islandId: number; to: number }
  | { kind: 'death'; islandId: number; cause: string; pid: string; killerId?: string | null }
  | { kind: 'respawn'; pid: string }
  | { kind: 'miss'; pid: string }
  /** Islands start burning at their own `from` (fire-ultimate ring from `originIslandId`). */
  | { kind: 'scorch'; items: ScorchItem[]; originIslandId: number; pid: string }
  /** An island got a new name (v2.7). */
  | { kind: 'rename'; islandId: number; name: string; nextName: string }
  | { kind: 'freeze'; pids: string[] }
  /** v2.31: a thunder ultimate stunned `pid` until `until` (server time). */
  | { kind: 'stun'; pid: string; until: number }
  /** v2.31: an island's vines changed (`cleared`: a burn took them all). */
  | { kind: 'vine'; islandId: number; cleared: boolean }
  /** `selfPid`: set only for an ultimate cast on one's own island (no projectile, so no ultShoot sound). */
  | { kind: 'ult'; islandId: number; weapon: WeaponId; selfPid?: string };

/**
 * v2.13: client-only extra on a player — when the current teleport channel started
 * (server time, from `teleportBegin.startedAt`). The channel bar runs over
 * `teleportAt − teleportStartedAt`; a snapshot mid-channel drops it (the view then
 * falls back to the formula).
 */
export type ClientPlayer = PlayerState & { teleportStartedAt?: number };

export interface QueueInfo {
  mode: GameMode;
  count: number;
  needed: number;
  /** Server time this ticket joined the queue (v2.17.1). */
  queuedAt: number;
}

/** Room events the client reacts to (typing prediction, audio, the page flow). */
export type ClientEvents = {
  /** My own miss (typo, or rageNotFull): the server dropped its mirror. */
  selfMiss: [];
  /** My teleport channel ended (landed or failed), v2.9 queued submit. */
  selfLanded: [];
  /** v2.13: a freeze cancelled my channel (the server cleared the buffer). */
  selfCancelled: [];
  /** The server refused my submit (buffer is kept). */
  feedback: [kind: FeedbackKind];
  /** Every visual effect event (audio hooks); the scene still drains `fx`. */
  fx: [e: FxEvent];
  /** Any player's projectile launched. */
  shot: [shot: Shot];
  /** v2.26: a projectile's result arrived (before its fx): its flight sound stops. */
  shotEnd: [e: { shotId: number; islandId: number }];
  /** A phase change, with the raw message. */
  phase: [msg: Extract<S2C, { t: 'phase' }>];
  /** The match ended (after `lastRanking` is set). */
  end: [ranking: RankEntry[]];
};

/**
 * Client-side mirror of the room. Snapshots replace everything; events patch
 * in between so the view stays responsive without waiting for the next snapshot.
 * Rule numbers come from the server (`*Until`, `rage`, `victimHp`…) or from
 * shared constants — nothing is re-derived here.
 */
export class ClientState {
  selfId: string | null = null;
  /** docs/SPEC-room-spectate.md §1.3: watching a private match — `selfId` is the player whose view I get, not mine. */
  spectating = false;
  room: RoomState | null = null;
  queue: QueueInfo | null = null;
  fx: FxEvent[] = [];
  lastRanking: RankEntry[] = [];
  /** The finished match's log record (v2.10: WPM / accuracy / dodge rate on the results screen). */
  lastRecord: MatchRecord | null = null;
  /** v2.16: XP / level / records of the finished match (null: no account, or nothing written). */
  lastAward: MatchAward | null = null;
  private readonly events = new Emitter<ClientEvents>();
  /** v2.31: thunder-ultimate stun ends per player (server time). Kept outside the players so snapshots do not drop it. */
  private readonly stuns = new Map<string, number>();
  /** docs/SPEC-first-match-teaches.md §1.7: who stood on each flying shot's island when it left (the `dodged` event's `aimedAt`). */
  private readonly aimedAt = new Map<number, string>();

  /** v2.31: when `pid`'s thunder stun ends (0: never stunned) — typing is locked until then, like a freeze. */
  thunderUntil(pid: string): number {
    return this.stuns.get(pid) ?? 0;
  }

  /** Subscribe to a room event (see ClientEvents); returns the unsubscribe function. */
  on<K extends keyof ClientEvents>(name: K, fn: (...args: ClientEvents[K]) => void): () => void {
    return this.events.on(name, fn);
  }

  get self(): PlayerState | undefined {
    return this.room?.players.find((p) => p.id === this.selfId);
  }

  player(pid: string): PlayerState | undefined {
    return this.room?.players.find((p) => p.id === pid);
  }

  island(id: number): Island | undefined {
    return this.room?.islands[id];
  }

  shots(): Shot[] {
    return this.room?.shots ?? [];
  }

  reset(): void {
    this.selfId = null;
    this.spectating = false;
    this.room = null;
    this.queue = null;
    this.fx = [];
    this.stuns.clear();
    this.aimedAt.clear();
  }

  apply(msg: S2C): void {
    switch (msg.t) {
      case 'queued':
        this.queue = { mode: msg.mode, count: msg.count, needed: msg.needed, queuedAt: msg.queuedAt };
        break;
      case 'welcome':
        this.queue = null;
        this.selfId = msg.selfId;
        this.spectating = msg.spectator === true;
        this.room = withVines(msg.state);
        for (const p of msg.state.players) withCosmetics(p);
            this.stuns.clear();
        this.aimedAt.clear();
        break;
      case 'snapshot':
        this.room = withVines(msg.state);
        for (const p of msg.state.players) withCosmetics(p);
        break;
      case 'tick':
        for (const t of msg.players) {
          const p = this.player(t.id);
          if (!p) continue;
          p.hp = t.hp;
          p.rage = t.rage;
        }
        break;
      case 'phase':
        if (this.room) {
          this.room.phase = msg.phase;
          this.room.phaseEndsAt = msg.phaseEndsAt;
          this.room.countdownStartedAt = msg.countdownStartedAt;
        }
        this.events.emit('phase', msg);
        break;
      case 'playerJoined':
        if (this.room && !this.player(msg.player.id)) {
          this.room.players.push(withCosmetics(msg.player));
          const isl = this.island(msg.player.islandId);
          if (isl) isl.ownerId = msg.player.id;
        }
        break;
      case 'playerLeft': {
        if (!this.room) break;
        const p = this.player(msg.pid);
        if (p) {
          const isl = this.island(p.islandId);
          if (isl && isl.ownerId === p.id) isl.ownerId = null;
        }
        this.room.players = this.room.players.filter((x) => x.id !== msg.pid);
        break;
      }
      case 'offline': {
        const p = this.player(msg.pid);
        if (p) p.offline = msg.offline;
        break;
      }
      case 'typing': {
        const p = this.player(msg.pid);
        if (p) p.input = msg.text;
        break;
      }
      case 'miss': {
        const p = this.player(msg.pid);
        if (p) {
          p.input = '';
          p.stunnedUntil = msg.stunnedUntil;
        }
        this.emit({ kind: 'miss', pid: msg.pid });
        if (msg.pid === this.selfId) this.events.emit('selfMiss');
        break;
      }
      case 'feedback':
        if (msg.pid === this.selfId) {
          this.emit({ kind: 'feedback', pid: msg.pid, reason: msg.kind, ...(msg.target ? { target: msg.target } : {}) });
          this.events.emit('feedback', msg.kind);
        }
        break;
      case 'shot': {
        const p = this.player(msg.shot.pid);
        if (p) {
          p.input = '';
          p.rage = msg.rage;
        }
        if (this.room && !this.room.shots.some((s) => s.id === msg.shot.id)) this.room.shots.push(msg.shot);
        const owner = this.island(msg.shot.to)?.ownerId;
        if (owner && owner !== msg.shot.pid) this.aimedAt.set(msg.shot.id, owner);
        // docs/SPEC-star-staff.md: a star staff word comes as one shot per star; it is cast (sound, staff swing) once
        if (msg.shot.burst && msg.shot.burst.i > 0) break;
        this.events.emit('shot', msg.shot);
        this.emit({ kind: 'launch', pid: msg.shot.pid, from: msg.shot.from, to: msg.shot.to, weapon: msg.shot.weapon, ult: msg.shot.ult });
        if (msg.shot.ult) {
          this.emit({ kind: 'ult', islandId: msg.shot.from, weapon: msg.shot.weapon });
        }
        break;
      }
      case 'shotResult': {
        this.events.emit('shotEnd', { shotId: msg.shotId, islandId: msg.to });
        const shot = this.room?.shots.find((s) => s.id === msg.shotId);
        if (this.room) this.room.shots = this.room.shots.filter((s) => s.id !== msg.shotId);
        const shooter = this.player(msg.pid);
        const weapon: WeaponId = shot?.weapon ?? shooter?.weapon ?? 'wand';
        const ult = shot?.ult ?? false;
        const from = shot?.from;
        const shooterId = msg.pid;
        const aimedAt = this.aimedAt.get(msg.shotId);
        this.aimedAt.delete(msg.shotId);
        if (msg.result === 'hit') {
          const v = msg.victimId ? this.player(msg.victimId) : undefined;
          if (v && msg.victimHp !== undefined) v.hp = msg.victimHp;
          // v2.14: a thaw ends the freeze now (earlier than the frozenUntil we hold).
          if (v && msg.victimFrozenUntil !== undefined)
            v.frozenUntil = msg.thawed ? msg.victimFrozenUntil : Math.max(v.frozenUntil, msg.victimFrozenUntil);
          let prevStacks = 0;
          if (v && msg.victimFrostStacks !== undefined) {
            prevStacks = v.frostStacks;
            v.frostStacks = msg.victimFrostStacks;
            v.frostDecayAt = msg.victimFrostDecayAt ?? v.frostDecayAt;
          }
          if (shooter) shooter.score += msg.dmg;
          // v2.20: the shatter goes to whoever froze the victim (older servers: the shooter).
          if (msg.shatter) {
            const thawer = msg.thawBy ? this.player(msg.thawBy) : shooter;
            if (thawer) thawer.score += msg.shatter;
          }
          this.emit({
            kind: 'hit',
            islandId: msg.to,
            amount: msg.dmg,
            weapon,
            ult,
            victimId: msg.victimId,
            from,
            shooterId,
            frostStacks: msg.victimFrostStacks,
            ...(msg.shatter ? { shatter: msg.shatter } : {}),
            ...(msg.thawed ? { thawed: true } : {}),
            ...(msg.thawBy ? { thawBy: msg.thawBy } : {}),
            ...(shot?.burst ? { burst: shot.burst } : {}),
          });
          // v2.20: a frost ultimate on a frozen victim thaws and re-freezes in one hit.
          const froze = msg.victimFrozenUntil !== undefined && (!msg.thawed || (ult && !!WEAPONS[weapon].ult.freezeMs));
          if (v && msg.victimFrostStacks !== undefined && (msg.victimFrostStacks !== prevStacks || froze)) {
            this.emit({ kind: 'frost', pid: v.id, stacks: v.frostStacks, prev: prevStacks, cause: froze ? 'freeze' : 'hit' });
          }
        } else if (msg.result === 'blocked') {
          const v = msg.victimId ? this.player(msg.victimId) : undefined;
          const broken = !!msg.shieldBroken && !!v && !v.shieldBroken;
          if (v && msg.shieldBroken) {
            v.shieldBroken = true;
            if (msg.victimShieldUntil !== undefined) v.shieldUntil = msg.victimShieldUntil;
          }
          if (v && msg.victimRage !== undefined) v.rage = msg.victimRage;
          this.emit({ kind: 'blocked', islandId: msg.to, weapon, ult, victimId: msg.victimId, from, shooterId, broken });
        } else {
          this.emit({ kind: 'dodged', islandId: msg.to, weapon, ult, from, shooterId, ...(shot?.burst ? { burst: shot.burst } : {}), ...(aimedAt ? { aimedAt } : {}) });
        }
        break;
      }
      case 'action': {
        const p = this.player(msg.pid);
        if (p) p.input = '';
        if (msg.kind === 'shield') {
          if (p) {
            p.shieldUntil = msg.until ?? p.shieldUntil;
            p.shieldCdUntil = msg.cdUntil ?? p.shieldCdUntil;
            p.shieldBroken = false;
          }
          this.emit({ kind: 'shield', islandId: msg.to, pid: msg.pid });
        } else if (msg.kind === 'teleportBegin') {
          if (p) {
            p.teleportTo = msg.to;
            p.teleportAt = msg.at ?? 0;
            (p as ClientPlayer).teleportStartedAt = msg.startedAt;
          }
          this.emit({ kind: 'teleportBegin', pid: msg.pid });
        } else if (msg.kind === 'teleportCancel') {
          if (p) {
            p.teleportTo = null;
            p.teleportAt = 0;
          }
          this.emit({ kind: 'teleportCancel', pid: msg.pid, islandId: msg.from, to: msg.to });
          if (msg.pid === this.selfId) this.events.emit('selfCancelled');
        } else if (msg.kind === 'teleport') {
          if (p) {
            const a = this.island(msg.from);
            const b = this.island(msg.to);
            if (a && a.ownerId === p.id) {
              a.ownerId = null;
              a.vacatedBy = p.id;
              a.vacatedAt = msg.at ?? 0;
            }
            if (b) b.ownerId = p.id;
            p.islandId = msg.to;
            p.teleportTo = null;
          }
          this.emit({ kind: 'teleport', from: msg.from, to: msg.to, pid: msg.pid });
          if (msg.pid === this.selfId) this.events.emit('selfLanded');
        } else if (msg.kind === 'teleportFail') {
          if (p) p.teleportTo = null;
          this.emit({ kind: 'teleportFail', islandId: msg.from, pid: msg.pid });
          if (msg.pid === this.selfId) this.events.emit('selfLanded');
        } else if (msg.kind === 'ult') {
          if (p) p.rage = 0;
          this.emit({ kind: 'ult', islandId: msg.to, weapon: msg.weapon, selfPid: msg.pid });
        }
        break;
      }
      case 'scorch': {
        // Same window rule as the server (v2.11); `now` = the landing time (the earliest start).
        if (!msg.items.length) break;
        const at = Math.min(...msg.items.map((it) => it.from));
        for (const it of msg.items) {
          const isl = this.island(it.islandId);
          if (isl) applyScorch(isl, it.from, it.until, msg.pid, at);
        }
        this.emit({ kind: 'scorch', items: msg.items, originIslandId: msg.originIslandId, pid: msg.pid });
        break;
      }
      case 'rename': {
        const isl = this.island(msg.islandId);
        if (isl) {
          isl.name = msg.name;
          isl.nextName = msg.nextName;
          isl.graceNames = msg.graceNames.map((g) => ({ ...g }));
          isl.renamedAt = msg.at;
        }
        this.emit({ kind: 'rename', islandId: msg.islandId, name: msg.name, nextName: msg.nextName });
        break;
      }
      case 'frost': {
        const p = this.player(msg.pid);
        if (!p) break;
        const prev = p.frostStacks;
        p.frostStacks = msg.stacks;
        p.frostDecayAt = msg.decayAt;
        if (prev === msg.stacks) break;
        const cause = !p.alive ? 'reset' : msg.stacks === 0 && prev > 1 ? 'freeze' : 'decay';
        this.emit({ kind: 'frost', pid: p.id, stacks: msg.stacks, prev, cause });
        break;
      }
      case 'freeze':
        for (const pid of msg.pids) {
          const p = this.player(pid);
          if (p) p.frozenUntil = Math.max(p.frozenUntil, msg.until);
        }
        this.emit({ kind: 'freeze', pids: msg.pids });
        break;
      case 'stun': {
        const p = this.player(msg.pid);
        if (p) p.stunnedUntil = Math.max(p.stunnedUntil, msg.until);
        this.stuns.set(msg.pid, Math.max(this.thunderUntil(msg.pid), msg.until));
        this.emit({ kind: 'stun', pid: msg.pid, until: msg.until });
        break;
      }
      // docs/SPEC-wind-staff.md: pinned by the wind staff's ultimate (no teleport) until `until`
      case 'pin': {
        const p = this.player(msg.pid);
        if (p) p.pinnedUntil = Math.max(p.pinnedUntil ?? 0, msg.until);
        break;
      }
      case 'root': {
        const p = this.player(msg.pid);
        // v2.39: passive (stood still on an island), no submit — the buffer is untouched.
        if (p) p.rooted = { since: msg.awakeAt - VINE_WAKE_MS, awakeAt: msg.awakeAt };
        break;
      }
      case 'unroot': {
        const p = this.player(msg.pid);
        if (p) p.rooted = null;
        break;
      }
      case 'vine': {
        const isl = this.island(msg.island);
        if (isl) isl.vines = msg.vines.map((v) => ({ ...v }));
        this.emit({ kind: 'vine', islandId: msg.island, cleared: msg.vines.length === 0 });
        break;
      }
      case 'death': {
        const v = this.player(msg.pid);
        const k = msg.killerId ? this.player(msg.killerId) : undefined;
        if (v) {
          v.alive = false;
          v.hp = 0;
          v.input = '';
          v.teleportTo = null;
          v.rooted = null;
          v.respawnAt = msg.respawnAt;
          v.deaths++;
          const isl = this.island(v.islandId);
          if (isl && isl.ownerId === v.id) isl.ownerId = null;
          this.emit({ kind: 'death', islandId: v.islandId, cause: msg.cause, pid: v.id, killerId: msg.killerId });
        }
        if (k) {
          k.kills++;
          k.score += KILL_SCORE;
        }
        break;
      }
      case 'respawn': {
        const p = this.player(msg.pid);
        if (p) {
          p.alive = true;
          p.hp = p.hpMax ?? PLAYER_MAX_HP;
          p.rage = 0;
          p.islandId = msg.islandId;
          p.shieldUntil = msg.shieldUntil;
          p.shieldBroken = false;
          p.shieldCdUntil = 0;
          p.frostStacks = 0;
          p.frostDecayAt = 0;
          p.frozenUntil = 0;
          const isl = this.island(msg.islandId);
          if (isl) isl.ownerId = p.id;
        }
        this.emit({ kind: 'respawn', pid: msg.pid });
        break;
      }
      case 'end':
        this.lastRanking = msg.ranking;
        this.lastRecord = msg.record ?? null;
        this.lastAward = msg.award ?? null;
        if (this.room) this.room.phase = 'ended';
        this.events.emit('end', msg.ranking);
        break;
    }
  }

  private emit(e: FxEvent): void {
    this.fx.push(e);
    this.events.emit('fx', e);
  }
}

/** v2.31: older servers send islands without vines. */
function withVines(r: RoomState): RoomState {
  for (const i of r.islands) i.vines ??= [];
  return r;
}

/** v2.18: equipped cosmetics are fixed at join; older servers omit them → NO_COSMETICS. */
function withCosmetics(p: PlayerState): PlayerState {
  p.cosmetics ??= { ...NO_COSMETICS };
  return p;
}
