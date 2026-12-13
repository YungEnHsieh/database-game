/**
 * Reading matches back (spec v2.12 §4.5) for `npm run stats` and later analysis,
 * and re-deriving every cached summary from the stored events.
 */
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import {
  endPlaces,
  summarize,
  type RecordBotProfile,
  type EndReason,
  type GameMode,
  type MatchEvent,
  type MatchMeta,
  type MatchRecord,
  type PlayerRecord,
  type WeaponId,
  fitsColor,
  isColorSlot,
} from '@typewizard/shared';
import { inTransaction, unpackEvents } from './store.js';

export interface MatchFilter {
  /** ISO time: matches ended at or after it. */
  since?: string;
  version?: string;
  mode?: GameMode;
  /** v2.19: private-room / practice matches (default false: public matches only). */
  private?: boolean;
  /** v2.23: exact `matches.word_list` ('std', 'tier:2-5', …). */
  wordList?: string;
}

type Row = Record<string, unknown>;

function where(filter: MatchFilter): { sql: string; args: SQLInputValue[] } {
  const parts: string[] = [];
  const args: SQLInputValue[] = [];
  if (filter.since) (parts.push('ended_at >= ?'), args.push(filter.since));
  if (filter.version) (parts.push('version = ?'), args.push(filter.version));
  if (filter.mode) (parts.push('mode = ?'), args.push(filter.mode));
  if (filter.wordList !== undefined) (parts.push('word_list = ?'), args.push(filter.wordList));
  parts.push('private = ?');
  args.push(filter.private ? 1 : 0);
  return { sql: parts.length ? `WHERE ${parts.join(' AND ')}` : '', args };
}

/** The MatchRecords (players from `match_players.summary`, clientId = client hash), oldest first. */
export function readMatches(db: DatabaseSync, filter: MatchFilter = {}): MatchRecord[] {
  const w = where(filter);
  const matches = db.prepare(`SELECT * FROM matches ${w.sql} ORDER BY ended_at, id`).all(...w.args) as Row[];
  const players = db.prepare('SELECT summary FROM match_players WHERE match_id = ? ORDER BY seat');
  return matches.map((m) => {
    const ps = (players.all(m.id as string) as Row[]).map((r) => JSON.parse(r.summary as string) as PlayerRecord);
    return {
      schema: Number(m.schema) as MatchRecord['schema'],
      id: m.id as string,
      version: m.version as string,
      at: m.ended_at as string,
      roomId: m.room_id as string,
      mode: m.mode as GameMode,
      islands: Number(m.islands),
      islandNames: JSON.parse(m.island_names as string),
      durationMs: Number(m.duration_ms),
      endReason: m.end_reason as EndReason,
      winner: ps.find((p) => p.result === 'win')?.pid ?? null,
      humans: Number(m.humans),
      bots: Number(m.bots),
      botProfile: ps.find((p) => !p.human)?.botProfile ?? null,
      hpTimeline: JSON.parse(m.hp_timeline as string),
      firstHitAt: m.first_hit_ms === null ? null : Number(m.first_hit_ms),
      players: ps,
      wordList: m.word_list as string,
    };
  });
}

/** A match's events in order ([] when it has none). */
export function readEvents(db: DatabaseSync, matchId: string): MatchEvent[] {
  const r = db.prepare('SELECT format, data FROM match_events WHERE match_id = ?').get(matchId) as Row | undefined;
  return r ? unpackEvents(Number(r.format), r.data as Uint8Array) : [];
}

function attackOf(p: Row): { attack?: number } {
  const attack = p.summary ? (JSON.parse(p.summary as string) as { attack?: number }).attack : undefined;
  return attack === undefined ? {} : { attack };
}

/** summarize's input rebuilt from the stored columns (clientId = the stored hash). */
export function readMeta(db: DatabaseSync, matchId: string): MatchMeta | null {
  const m = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId) as Row | undefined;
  if (!m) return null;
  const ps = db.prepare('SELECT * FROM match_players WHERE match_id = ? ORDER BY seat').all(matchId) as Row[];
  const eventSchema = Number(m.event_schema);
  // scale-x10: migration 13 already put hp_max of schema < 8 rows at the new scale, but summarize converts the whole meta of
  // those matches itself — hand it the value as it was recorded.
  const hpDiv = eventSchema < 8 ? 10 : 1;
  return {
    mode: m.mode as GameMode,
    eventSchema,
    islands: Number(m.islands),
    islandNames: JSON.parse(m.island_names as string),
    durationMs: Number(m.duration_ms),
    players: ps.map((p) => ({
      // scale-x10: attack has no column of its own; the stored summary carries what the match was played with (absent before).
      ...attackOf(p),
      pid: p.pid as string,
      nick: p.nick as string,
      human: Number(p.human) === 1,
      clientId: (p.client_hash as string | null) ?? null,
      userAgent: (p.user_agent as string | null) ?? null,
      botProfile: (p.bot_profile as RecordBotProfile | null) ?? null,
      botWpm: p.bot_wpm === null ? null : Number(p.bot_wpm),
      weapon: p.weapon as WeaponId,
      joinedAtMs: Number(p.joined_at_ms),
      // v2.16: rows from before 003 have NULL → left out (summarize falls back to Lv1 / the pre-v2.16 HP).
      ...(p.level !== null && p.level !== undefined ? { level: Number(p.level) } : {}),
      ...(p.hp_max !== null && p.hp_max !== undefined ? { hpMax: Number(p.hp_max) / hpDiv } : {}),
    })),
  };
}

/**
 * Re-runs summarize for every live match that has events and overwrites the
 * cached summary columns (`npm run db:rebuild` after a metric definition changed).
 * Returns the number of matches rebuilt.
 */
export function rebuildSummaries(db: DatabaseSync): number {
  const ids = (
    db.prepare("SELECT id FROM matches m WHERE source = 'live' AND EXISTS (SELECT 1 FROM match_events e WHERE e.match_id = m.id) ORDER BY ended_at").all() as Row[]
  ).map((r) => r.id as string);
  const upMatch = db.prepare('UPDATE matches SET hp_timeline = ?, first_hit_ms = ? WHERE id = ?');
  const upPlayer = db.prepare(`UPDATE match_players SET result = ?, place = ?, final_hp = ?, kills = ?, deaths = ?, left_early = ?,
      wpm = ?, wpm_raw = ?, accuracy = ?, keystrokes = ?, shots = ?, hits = ?, dmg_dealt = ?, dmg_taken = ?, teleports = ?,
      dodge_rate = ?, summary = ? WHERE match_id = ? AND pid = ?`);
  return inTransaction(db, () => {
    for (const id of ids) {
      const meta = readMeta(db, id)!;
      const events = readEvents(db, id);
      const s = summarize(events, meta);
      const places = endPlaces(events);
      upMatch.run(JSON.stringify(s.hpTimeline), s.firstHitAt, id);
      for (const p of s.players) {
        upPlayer.run(
          p.result,
          places.get(p.pid) ?? null,
          p.finalHp,
          p.kills,
          p.deaths,
          p.leftEarly ? 1 : 0,
          p.wpm,
          p.wpmRaw,
          p.accuracy,
          p.keystrokes,
          p.shots,
          p.hits,
          p.dmgDealt,
          p.dmgTaken,
          p.teleports,
          p.dodgeRate,
          JSON.stringify(p),
          id,
          p.pid,
        );
      }
    }
    return ids.length;
  });
}

/**
 * v2.16 §2 invariant: users.xp = SUM(match_players.xp_gain) of the account's rows (docs/SPEC-pve-entrance.md §1.7: + the
 * SUM(dungeon_runs.xp_gain) of its dungeon runs). Deleted accounts are skipped (deletion anonymises their rows, the xp
 * column stays). Returns the accounts that do not match (report only — nothing is fixed).
 */
export function xpMismatches(db: DatabaseSync): { userId: number; xp: number; sum: number }[] {
  const sum = `COALESCE((SELECT SUM(mp.xp_gain) FROM match_players mp WHERE mp.user_id = u.id), 0)
      + COALESCE((SELECT SUM(dr.xp_gain) FROM dungeon_runs dr WHERE dr.user_id = u.id), 0)`;
  const rows = db.prepare(`SELECT u.id, u.xp, ${sum} s FROM users u WHERE u.deleted_at IS NULL AND u.xp <> ${sum} ORDER BY u.id`).all() as Row[];
  return rows.map((r) => ({ userId: Number(r.id), xp: Number(r.xp), sum: Number(r.s) }));
}

/**
 * v2.18 §2 invariants (report only, like xpMismatches), for every account that is
 * not deleted: 1. users.coins = SUM(coin_ledger.delta); 2. SUM(ledger delta of kind
 * 'match') = SUM(match_players.coin_gain); 3. every equipped item is owned;
 * 4. users.gems = SUM(gem_ledger.delta) (SPEC-settings-page §1.6);
 * 5. SUM(ledger delta of kind 'dungeon') = SUM(dungeon_runs.coin_gain) (docs/SPEC-pve-entrance.md §1.7).
 */
export function coinMismatches(db: DatabaseSync): { userId: number; rule: 1 | 2 | 3 | 4 | 5; detail: string }[] {
  const out: { userId: number; rule: 1 | 2 | 3 | 4 | 5; detail: string }[] = [];
  const balance = db
    .prepare(
      `SELECT u.id, u.coins, COALESCE((SELECT SUM(l.delta) FROM coin_ledger l WHERE l.user_id = u.id), 0) s
       FROM users u WHERE u.deleted_at IS NULL ORDER BY u.id`,
    )
    .all() as Row[];
  for (const r of balance) if (Number(r.coins) !== Number(r.s)) out.push({ userId: Number(r.id), rule: 1, detail: `coins ${r.coins}, ledger ${r.s}` });
  const matches = db
    .prepare(
      `SELECT u.id,
         COALESCE((SELECT SUM(l.delta) FROM coin_ledger l WHERE l.user_id = u.id AND l.kind = 'match'), 0) l,
         COALESCE((SELECT SUM(mp.coin_gain) FROM match_players mp WHERE mp.user_id = u.id), 0) g
       FROM users u WHERE u.deleted_at IS NULL ORDER BY u.id`,
    )
    .all() as Row[];
  for (const r of matches) if (Number(r.l) !== Number(r.g)) out.push({ userId: Number(r.id), rule: 2, detail: `ledger match ${r.l}, coin_gain ${r.g}` });
  const runs = db
    .prepare(
      `SELECT u.id,
         COALESCE((SELECT SUM(l.delta) FROM coin_ledger l WHERE l.user_id = u.id AND l.kind = 'dungeon'), 0) l,
         COALESCE((SELECT SUM(dr.coin_gain) FROM dungeon_runs dr WHERE dr.user_id = u.id), 0) g
       FROM users u WHERE u.deleted_at IS NULL ORDER BY u.id`,
    )
    .all() as Row[];
  for (const r of runs) if (Number(r.l) !== Number(r.g)) out.push({ userId: Number(r.id), rule: 5, detail: `ledger dungeon ${r.l}, coin_gain ${r.g}` });
  const owns = db.prepare('SELECT 1 FROM user_items WHERE user_id = ? AND item = ?');
  for (const r of db.prepare("SELECT id, equipped FROM users WHERE deleted_at IS NULL AND equipped <> '{}' ORDER BY id").all() as Row[]) {
    let eq: unknown;
    try {
      eq = JSON.parse(r.equipped as string);
    } catch {
      out.push({ userId: Number(r.id), rule: 3, detail: 'equipped is not JSON' });
      continue;
    }
    if (!eq || typeof eq !== 'object') continue;
    // docs/SPEC-wizard-locker.md: the weapon looks are one level down (`weaponSkins.<weapon>`)
    const slots = Object.entries(eq as Record<string, unknown>).flatMap(([slot, id]): [string, unknown][] =>
      slot === 'weaponSkins' && id && typeof id === 'object' ? Object.entries(id).map(([w, v]) => [`${slot}.${w}`, v]) : [[slot, id]],
    );
    for (const [slot, id] of slots) {
      // docs/SPEC-wizard-colors.md: a colour is owned by everyone; it only has to be one of its slot's
      if (isColorSlot(slot)) {
        if (id !== null && (typeof id !== 'string' || !fitsColor(slot, id))) out.push({ userId: Number(r.id), rule: 3, detail: `${slot}: ${String(id)} not a colour` });
        continue;
      }
      if (id !== null && (typeof id !== 'string' || !owns.get(Number(r.id), id))) out.push({ userId: Number(r.id), rule: 3, detail: `${slot}: ${String(id)} not owned` });
    }
  }
  const gems = db
    .prepare(
      `SELECT u.id, u.gems, COALESCE((SELECT SUM(l.delta) FROM gem_ledger l WHERE l.user_id = u.id), 0) s
       FROM users u WHERE u.deleted_at IS NULL ORDER BY u.id`,
    )
    .all() as Row[];
  for (const r of gems) if (Number(r.gems) !== Number(r.s)) out.push({ userId: Number(r.id), rule: 4, detail: `gems ${r.gems}, ledger ${r.s}` });
  return out;
}
