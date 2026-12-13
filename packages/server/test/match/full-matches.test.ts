/** Full duel / FFA matches between bots, the Room and bot invariants checked every tick. Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ISLAND_RADIUS, MODES, RAGE_MAX, MATCH_INTRO_MS, TICK_MS, type Island, type S2C, type WeaponId, PAUSE_MS, type MatchRecord } from '@typewizard/shared';
import { BOT_PROFILES } from '../../src/Bot.js';
import { Room, type Client } from '../../src/Room.js';
import { type BotInternals, NO_SINK, keyMsMax, wordMsMax, words } from '../support/duel.js';
import { IntentLockChecker, checkInvariants } from '../support/invariants.js';
import { SEED, seeded } from '../support/seed.js';

/**
 * v2.23.1 §1.4: what a human-profile bot does however its dice fall, checked on every tick and
 * event of a full match. Only "never", "every time" and "eventually (within a bound)" — no shares,
 * no medians. Every bound comes from the profile and the constants:
 *  - not stuck: a bot that is alive, not frozen, stunned or channeling and has a living enemy never
 *    goes longer than `idle.ms[1] + PAUSE_MS + longest word × the slowest key + 2 ticks` without a
 *    key or an action; the same bound runs from every miss to the next key. Its target emptying
 *    restarts the clock (the retarget picks a new word with a fresh pause or idle stretch);
 *  - every teleport has a reason: teleports begun ≤ proactive moves + teleport replies rolled
 *    (accidental teleports onto a just-emptied target are counted apart, see observe);
 *  - full rage is eventually fired: within `ultDelay.waitMs[1]` + two word cycles (the word in
 *    progress, then the gap and the CAPS word); being frozen, dead, channeling or shielding, or the
 *    target emptying or being renamed, restarts the clock;
 *  - at the end, in-word speed ≥ WPM × burst × 0.9 for every bot never frozen (the v2.21.3 key
 *    clock: tick rounding must not slow it).
 */
class BotInvariants {
  private readonly human = BOT_PROFILES.human;
  private readonly longest = Math.max(...words.map((w) => w.length));
  private readonly bots = new Map<string, { wpm: number; lastAct: number; missAt: number; fullAt: number; begins: number; accidental: number; busyAt: number }>();
  /** When each island last lost its owner (a death or a teleport away). */
  private readonly emptied = new Map<number, number>();
  constructor(
    private readonly room: Room,
    private readonly clock: { now: number },
    private readonly where: string,
  ) {
    for (const p of room.players()) if (p.isBot) this.bots.set(p.id, { wpm: room.getBot(p.id)!.wpm, lastAct: 0, missAt: 0, fullAt: 0, begins: 0, accidental: 0, busyAt: -Infinity });
  }
  private idleMax(wpm: number): number {
    return this.human.body.idle.ms[1] + PAUSE_MS + this.longest * keyMsMax(this.human, wpm) + 2 * TICK_MS;
  }
  private ultMax(wpm: number): number {
    const h = this.human;
    const cycle = h.body.idle.ms[1] + h.body.rttMs / 2 + h.body.perceiveMs[1] + wordMsMax(h, wpm, this.longest);
    return h.brain.ultDelay.waitMs[1] + 2 * cycle;
  }
  private target(pid: string): Island | null {
    return (this.room.getBot(pid) as unknown as BotInternals).target;
  }
  observe = (m: S2C): void => {
    const now = this.clock.now;
    const pid = m.t === 'shot' ? m.shot.pid : 'pid' in m ? m.pid : null;
    const b = pid ? this.bots.get(pid) : undefined;
    if (b && (m.t === 'typing' || m.t === 'shot' || m.t === 'action' || m.t === 'miss' || m.t === 'feedback')) {
      b.lastAct = now;
      if (m.t === 'typing' && m.text) b.missAt = 0;
      // v2.24: bots do not read the next names; the word a bot types is never one.
      if (m.t === 'typing' && m.text) {
        const word = (this.room.getBot(pid!) as unknown as BotInternals).word.toLowerCase();
        assert(!this.room.islands.some((i) => i.nextName === word), `${this.where}: bot ${pid} types "${word}", an island's next name`);
      }
      if (m.t === 'miss') b.missAt = now;
      if (m.t === 'action' && m.kind === 'shield' && b.fullAt) b.fullAt = now;
      if (m.t === 'action' && m.kind === 'teleportBegin') {
        const bot = this.room.getBot(pid!)!;
        const inner = bot as unknown as BotInternals;
        // KNOWN BOT GAP (SPEC-v2.23.1 §7): an accidental teleport. A shot word whose enemy died, or left
        // more than INTENT_LOCK_MS ago, is finished before the bot notices (retarget: rtt/2 + perceiveMs
        // from when it could see it, i.e. from the end of its own freeze — the retarget clock does not
        // run while it is frozen; + rtt/2 for the submit to arrive), and the server turns the submit
        // into a teleport onto the emptied island. Not a move or a reply; bounded by that window.
        // v2.33.4: or the bot chose to finish the word at the vacated island (`dropChance`, like real players).
        const h = this.human;
        const seen = Math.max(this.emptied.get(m.to) ?? -Infinity, b.busyAt);
        const accidental = (inner.why === 'shoot' || inner.why === 'ult') && inner.target?.id === m.to && (inner.finishingVacated || now - seen <= h.body.rttMs + h.body.perceiveMs[1] + TICK_MS);
        if (accidental) b.accidental++;
        else b.begins++;
        assert(
          b.begins <= bot.proactiveMoves + bot.reactions.teleport,
          `${this.where}: bot ${pid} began teleport #${b.begins} (${inner.why} "${m.word}") with ${bot.proactiveMoves} proactive moves and ${bot.reactions.teleport} teleport replies`,
        );
      }
    }
    // A bot's target emptied (its owner teleported away or died): the bot drops the word and picks a
    // new one with a new pause or idle stretch, so every clock restarts. A new name restarts the CAPS word.
    const left = m.t === 'death' ? this.room.getPlayer(m.pid)!.islandId : m.t === 'action' && m.kind === 'teleport' ? m.from : -1;
    if (left >= 0) this.emptied.set(left, now);
    const renamed = m.t === 'rename' ? m.islandId : -1;
    for (const [id, o] of this.bots) {
      const t = this.target(id)?.id;
      if (t === undefined || (t !== left && t !== renamed)) continue;
      if (o.fullAt) o.fullAt = now;
      if (t !== left) continue;
      o.lastAct = now;
      if (o.missAt) o.missAt = now;
    }
  };
  check(): void {
    const now = this.clock.now;
    const playing = this.room.phase === 'playing';
    for (const [id, b] of this.bots) {
      const s = this.room.getPlayer(id)!;
      const enemy = this.room.players().some((p) => p.id !== id && p.alive);
      const busy = !playing || !s.alive || !enemy || now < s.frozenUntil || now < s.stunnedUntil || s.teleportTo !== null;
      if (busy) {
        b.busyAt = now;
        b.lastAct = now;
        if (b.missAt) b.missAt = now;
      }
      const idleMax = this.idleMax(b.wpm);
      assert(now - b.lastAct <= idleMax, `${this.where}: bot ${id} (${b.wpm} WPM) stuck ${now - b.lastAct} ms without a key or action (bound ${idleMax})`);
      assert(!b.missAt || now - b.missAt <= idleMax, `${this.where}: bot ${id} no key ${now - b.missAt} ms after a miss (bound ${idleMax})`);
      if (s.rage < RAGE_MAX) b.fullAt = 0;
      else if (!b.fullAt || busy) b.fullAt = now;
      const ultMax = this.ultMax(b.wpm);
      assert(!b.fullAt || now - b.fullAt <= ultMax, `${this.where}: bot ${id} (${b.wpm} WPM) held full rage ${now - b.fullAt} ms (bound ${ultMax})`);
    }
  }
  /** Accidental teleports (see observe) over all bots. */
  get accidental(): number {
    let n = 0;
    for (const b of this.bots.values()) n += b.accidental;
    return n;
  }
  /** In-word speed ÷ WPM of the bots never frozen (a freeze under PAUSE_MS mid-word, i.e. thawed early, counts as in-word time). */
  finish(rec: MatchRecord): number[] {
    const out: number[] = [];
    for (const p of rec.players) {
      if (p.human || p.frozenMs > 0) continue;
      assert(p.wpmIntra !== null && p.botWpm !== null, `${this.where}: bot ${p.pid} has no in-word speed`);
      const ratio = p.wpmIntra / p.botWpm;
      assert(ratio >= this.human.body.burst * 0.9, `${this.where}: bot ${p.pid} in-word speed ${ratio.toFixed(2)} × WPM < ${this.human.body.burst} × 0.9`);
      out.push(ratio);
    }
    return out;
  }
}

/**
 * A full match (v2.23.1: human profile, 50 / 85 WPM bots, this run's seed + `i` for the map):
 * the Room invariants every tick plus the bot invariants above. Duel = two bots; FFA = a passive
 * human and five bots.
 */
function runMatch(mode: 'duel' | 'ffa', i: number): void {
  const cfg = MODES[mode];
  const seed = SEED + i;
  const where = `${mode} seed ${seed} (SEED=${SEED})`;
  // The bots' draws start from this match's seed too, so SEED=N replays it whatever ran before.
  Math.random = seeded(seed);
  const clock = { now: 3_000_000 };
  const room = new Room(`test-${mode}`, mode, words, clock.now, { ...NO_SINK, botProfile: 'human', rng: seeded(seed) });
  const lock = new IntentLockChecker(clock);
  const msgs: Record<string, number> = {};
  const results: Record<string, number> = {};
  const causes: Record<string, number> = {};
  let ults = 0;
  let closed = false;
  room.onClosed = () => (closed = true);

  // A passive "human" whose client ignores everything; bots drive the action.
  const client: Client = { send() {}, onRoomClosed() {} };
  room.seat(mode === 'ffa' ? [{ client, nick: 'Tester', weapon: 'wand' }] : [], 0, clock.now);
  // The first duel is wand vs fire: nobody is frozen, so its in-word speed check always runs.
  const weapons: (WeaponId | undefined)[] = mode === 'duel' && i === 0 ? ['wand', 'fire'] : [];
  for (let k = 0; k < (mode === 'ffa' ? 5 : 2); k++) room.addBot(k % 2 ? 85 : 50, weapons[k], clock.now);
  const bots = new BotInvariants(room, clock, where);
  room.onEvent = (m) => {
    lock.observe(m);
    bots.observe(m);
    msgs[m.t] = (msgs[m.t] ?? 0) + 1;
    if (m.t === 'shotResult') results[m.result] = (results[m.result] ?? 0) + 1;
    if (m.t === 'death') causes[m.cause] = (causes[m.cause] ?? 0) + 1;
    if ((m.t === 'shot' && m.shot.ult) || (m.t === 'action' && m.kind === 'ult')) ults++;
  };

  assert(room.islands.length === cfg.islands, `${where}: expected ${cfg.islands} islands`);
  for (const a of room.islands)
    for (const b of room.islands)
      assert(a === b || Math.hypot(a.x - b.x, a.y - b.y) >= ISLAND_RADIUS * 3.2 - 1, `${where}: islands ${a.id}/${b.id} too close`);

  const maxTicks = ((MATCH_INTRO_MS + cfg.countdownMs + cfg.durationMs + 20_000) / TICK_MS) | 0;
  let ticks = 0;
  let sawPlaying = false;
  while (!closed && ticks++ < maxTicks) {
    clock.now += TICK_MS;
    room.tick(clock.now);
    if (room.phase === 'playing') sawPlaying = true;
    if (!room.closed) {
      checkInvariants(room, clock.now);
      bots.check();
    }
  }

  assert(sawPlaying, `${where}: never reached playing`);
  assert(closed, `${where}: room never closed after ${ticks} ticks`);
  assert((msgs.shot ?? 0) > 0, `${where}: no shots fired`);
  assert((msgs.shotResult ?? 0) > 0, `${where}: no shots resolved`);
  assert((msgs.tick ?? 0) > 0, `${where}: no tick sync messages`);
  assert((msgs.end ?? 0) === 1, `${where}: expected exactly one end message`);
  assert((msgs.rename ?? 0) > 0, `${where}: no island was ever renamed`);
  assert(room.record, `${where}: no match record`);
  const intra = bots.finish(room.record);
  console.log(
    `${mode.padEnd(4)} ok (seed ${seed}) — ${ticks} ticks, shots=${msgs.shot}, results=${JSON.stringify(results)}, ` +
      `teleports=${lock.teleports}, ults=${ults}, feedback=${msgs.feedback ?? 0}, miss=${msgs.miss ?? 0}, ` +
      `deaths=${JSON.stringify(causes)}, respawns=${msgs.respawn ?? 0}, renames=${msgs.rename ?? 0}, ` +
      `accidental teleports=${bots.accidental}, in-word × WPM (never frozen) ${intra.map((r) => r.toFixed(2)).join('/') || '-'}`,
  );
}

for (let i = 0; i < 3; i++) test(`full duel ${i}: bot vs bot, random weapons`, () => runMatch('duel', i));
for (let i = 3; i < 6; i++) test(`full ffa ${i}: passive human + 5 bots`, () => runMatch('ffa', i));
