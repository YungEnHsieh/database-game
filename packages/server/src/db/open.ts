/**
 * SQLite connection (spec v2.12 §4.1): Node's built-in `node:sqlite`, WAL,
 * foreign keys on, then every migration not applied yet (in one transaction).
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, type Migration } from './migrations.js';

export function openDb(path: string): DatabaseSync {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 2000;');
    migrate(db);
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

function appliedVersions(db: DatabaseSync): Set<number> {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get();
  if (!exists) return new Set();
  return new Set(db.prepare('SELECT version FROM schema_migrations').all().map((r) => Number(r.version)));
}

/**
 * Applies the missing migrations; a database that is up to date is only read.
 * v2.30.1: with foreign keys off (a table rebuild's DROP must not cascade, and the
 * pragma cannot change inside a transaction), checked with foreign_key_check before
 * COMMIT, then switched back on if they were on.
 * SPEC-events-storage §1.3: a migration's `run` goes right after its SQL; when one with `vacuum` was applied,
 * VACUUM once after the COMMIT (it cannot run in a transaction; a failure only warns, the data is already right).
 */
export function migrate(db: DatabaseSync): number {
  const applied = appliedVersions(db);
  if (MIGRATIONS.every((m) => applied.has(m.version))) return 0;
  const fk = Number((db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys) === 1;
  db.exec('PRAGMA foreign_keys = OFF');
  const t0 = performance.now();
  let done: Migration[];
  try {
    done = migrateLocked(db);
  } finally {
    if (fk) db.exec('PRAGMA foreign_keys = ON');
  }
  const big = done.filter((m) => m.vacuum);
  if (big.length) {
    const t1 = performance.now();
    let vac = 'failed';
    try {
      db.exec('VACUUM');
      vac = `${secs(performance.now() - t1)} s`;
    } catch (err) {
      console.warn('[db] VACUUM after the migrations failed (the data is right, the file is not shrunk yet):', err);
    }
    if (db.location() !== null) console.log(`[db] migration ${big.map((m) => m.name).join(', ')}: … done in ${secs(t1 - t0)} s, VACUUM ${vac}`);
  }
  return done.length;
}

const secs = (ms: number) => (ms / 1000).toFixed(1);

function migrateLocked(db: DatabaseSync): Migration[] {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    // Another process may have migrated while we waited for the write lock.
    const applied = appliedVersions(db);
    const insert = db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)');
    const done: Migration[] = [];
    for (const m of [...MIGRATIONS].sort((a, b) => a.version - b.version)) {
      if (applied.has(m.version)) continue;
      db.exec(m.sql);
      m.run?.(db);
      insert.run(m.version, new Date().toISOString());
      done.push(m);
    }
    const bad = db.prepare('PRAGMA foreign_key_check').all();
    if (bad.length) throw new Error(`migration left ${bad.length} foreign key violation(s): ${JSON.stringify(bad.slice(0, 5))}`);
    db.exec('COMMIT');
    return done;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * v2.15 §3: a snapshot leaves the server (pulled back to the Pi for analysis), so
 * it carries no session hashes, no auth audit log, no email addresses, (v2.30) no mail text (docs/SPEC-mail-ops.md: titles and other languages too), (SPEC-word-lists) no saved word lists and (docs/SPEC-ref-tracking.md) no visit log; then
 * VACUUM so the deleted pages are not left in the file. false = no account tables.
 */
export function stripAccountData(db: DatabaseSync): boolean {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'").get()) return false;
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM sessions; DELETE FROM auth_events; UPDATE users SET email = NULL; UPDATE auth_identities SET email = NULL;');
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mail_messages'").get()) db.exec("UPDATE mail_messages SET text = ''");
    // docs/SPEC-mail-ops.md §1.10: and the titles and other-language texts (a report's reason id stays; its description is a message text).
    if (db.prepare("SELECT 1 FROM pragma_table_info('mail_threads') WHERE name = 'title_i18n'").get()) {
      db.exec('UPDATE mail_threads SET title = NULL, title_i18n = NULL; UPDATE mail_messages SET text_i18n = NULL;');
    }
    // SPEC-word-lists §1.1: the players' own word lists are not for analysts.
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'word_lists'").get()) db.exec('DELETE FROM word_lists');
    // docs/SPEC-ref-tracking.md §1.4: nor the visit log (counts reach the growth side through GET /api/growth/funnel only).
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'visit_events'").get()) db.exec('DELETE FROM visit_events');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('VACUUM');
  return true;
}
