/**
 * The event storage before docs/SPEC-events-storage.md (one `events` row per event, migrations 001–017), frozen:
 * the old writer and copies of the old `readEvents` / `rebuildSummaries`. Only for tests and test/events-equivalence.ts, which
 * check that migration 018 and the new blob give back exactly what the old table gave.
 */
import { SYSTEM_EVENT_TYPES, endPlaces, summarize, type MatchEvent } from '@typewizard/shared';
import type { DatabaseSync } from 'node:sqlite';
import { readEvents, readMeta } from '../../src/db/read.js';
import { eventRow, inTransaction } from '../../src/db/store.js';

/** The old insertMatch's event rows (the match and its players must already be in a 1–17 database). */
export function legacyWriteEvents(db: DatabaseSync, matchId: string, events: readonly MatchEvent[]): void {
  const st = db.prepare('INSERT INTO events (match_id, seq, t_ms, type, pid, data) VALUES (?, ?, ?, ?, ?, ?)');
  for (const e of events) {
    const row = eventRow(e);
    st.run(matchId, e.seq, Math.round(e.t), e.type, row.pid, JSON.stringify(row.data));
  }
}

/**
 * Copies the match rows of `src` (a current database) into an older-schema `dst` (only the columns `dst` has), the events
 * into the old table (except for the matches in `skipEvents`). v2.16: the current sink writes 003 columns, so old databases are filled this way.
 */
export function legacyCopyMatches(src: DatabaseSync, dst: DatabaseSync, skipEvents: readonly string[] = []): void {
  for (const table of ['matches', 'match_players']) {
    const cols = (dst.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
    const ins = dst.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`);
    for (const r of src.prepare(`SELECT ${cols.join(', ')} FROM ${table} ORDER BY rowid`).all() as Record<string, any>[]) ins.run(...cols.map((c) => r[c]));
  }
  for (const { id } of src.prepare('SELECT id FROM matches ORDER BY rowid').all() as { id: string }[]) {
    if (!skipEvents.includes(id)) legacyWriteEvents(dst, id, readEvents(src, id));
  }
}

/** The old readEvents, unchanged. */
export function legacyReadEvents(db: DatabaseSync, matchId: string): MatchEvent[] {
  const rows = db.prepare('SELECT seq, t_ms, type, pid, data FROM events WHERE match_id = ? ORDER BY seq').all(matchId) as Record<string, unknown>[];
  return rows.map((r) => {
    const type = r.type as MatchEvent['type'];
    const pid = r.pid !== null && !SYSTEM_EVENT_TYPES.includes(type) ? { pid: r.pid as string } : {};
    return { seq: Number(r.seq), t: Number(r.t_ms), type, ...pid, ...JSON.parse(r.data as string) } as MatchEvent;
  });
}

/** The old rebuildSummaries (matches with rows in `events`, read with legacyReadEvents), unchanged otherwise. */
export function legacyRebuildSummaries(db: DatabaseSync): number {
  const ids = (
    db.prepare("SELECT id FROM matches m WHERE source = 'live' AND EXISTS (SELECT 1 FROM events e WHERE e.match_id = m.id) ORDER BY ended_at").all() as Record<string, unknown>[]
  ).map((r) => r.id as string);
  const upMatch = db.prepare('UPDATE matches SET hp_timeline = ?, first_hit_ms = ? WHERE id = ?');
  const upPlayer = db.prepare(`UPDATE match_players SET result = ?, place = ?, final_hp = ?, kills = ?, deaths = ?, left_early = ?,
      wpm = ?, wpm_raw = ?, accuracy = ?, keystrokes = ?, shots = ?, hits = ?, dmg_dealt = ?, dmg_taken = ?, teleports = ?,
      dodge_rate = ?, summary = ? WHERE match_id = ? AND pid = ?`);
  return inTransaction(db, () => {
    for (const id of ids) {
      const events = legacyReadEvents(db, id);
      const s = summarize(events, readMeta(db, id)!);
      const places = endPlaces(events);
      upMatch.run(JSON.stringify(s.hpTimeline), s.firstHitAt, id);
      for (const p of s.players) {
        upPlayer.run(p.result, places.get(p.pid) ?? null, p.finalHp, p.kills, p.deaths, p.leftEarly ? 1 : 0, p.wpm, p.wpmRaw, p.accuracy,
          p.keystrokes, p.shots, p.hits, p.dmgDealt, p.dmgTaken, p.teleports, p.dodgeRate, JSON.stringify(p), id, p.pid);
      }
    }
    return ids.length;
  });
}
