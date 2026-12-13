/**
 * Schema migrations (spec v2.12 §4.2), embedded as strings so the built server
 * needs no .sql files. Append new versions; never edit an applied one.
 */
import type { DatabaseSync } from 'node:sqlite';
import { levelOf } from '@typewizard/shared';
import { packTuples, type EventTuple } from './store.js';
export interface Migration {
  version: number;
  name: string;
  sql: string;
  /** SPEC-events-storage §1.3: runs after `sql`, in the same transaction (data that SQL alone cannot convert). */
  run?: (db: DatabaseSync) => void;
  /** SPEC-events-storage §1.3: VACUUM once after the COMMIT when this migration was applied (it freed a lot of pages). */
  vacuum?: boolean;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: '001_init',
    sql: `
CREATE TABLE matches (
  id            TEXT PRIMARY KEY,
  schema        INTEGER NOT NULL,
  event_schema  INTEGER,
  version       TEXT NOT NULL,
  room_id       TEXT NOT NULL,
  mode          TEXT NOT NULL,
  started_at    TEXT NOT NULL,
  ended_at      TEXT NOT NULL,
  duration_ms   INTEGER NOT NULL,
  end_reason    TEXT NOT NULL,
  islands       INTEGER NOT NULL,
  island_names  TEXT NOT NULL,
  humans        INTEGER NOT NULL,
  bots          INTEGER NOT NULL,
  first_hit_ms  INTEGER,
  hp_timeline   TEXT NOT NULL,
  source        TEXT NOT NULL DEFAULT 'live'
);
CREATE INDEX matches_started_at ON matches(started_at);
CREATE INDEX matches_version ON matches(version);
CREATE UNIQUE INDEX matches_room_ended ON matches(room_id, ended_at);

CREATE TABLE match_players (
  match_id      TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  pid           TEXT NOT NULL,
  seat          INTEGER NOT NULL,
  user_id       INTEGER,
  client_hash   TEXT,
  nick          TEXT NOT NULL,
  human         INTEGER NOT NULL,
  bot_profile   TEXT,
  bot_wpm       REAL,
  weapon        TEXT NOT NULL,
  result        TEXT NOT NULL,
  place         INTEGER,
  final_hp      INTEGER NOT NULL,
  kills         INTEGER NOT NULL,
  deaths        INTEGER NOT NULL,
  joined_at_ms  INTEGER NOT NULL,
  left_early    INTEGER NOT NULL,
  user_agent    TEXT,
  wpm           REAL,
  wpm_raw       REAL,
  accuracy      REAL,
  keystrokes    INTEGER NOT NULL,
  shots         INTEGER NOT NULL,
  hits          INTEGER NOT NULL,
  dmg_dealt     INTEGER NOT NULL,
  dmg_taken     INTEGER NOT NULL,
  teleports     INTEGER NOT NULL,
  dodge_rate    REAL,
  summary       TEXT NOT NULL,
  PRIMARY KEY (match_id, pid),
  UNIQUE (match_id, seat),
  CHECK ((human = 1 AND bot_profile IS NULL AND bot_wpm IS NULL)
      OR (human = 0 AND bot_profile IS NOT NULL AND bot_wpm IS NOT NULL AND client_hash IS NULL AND user_agent IS NULL))
);
CREATE INDEX match_players_user ON match_players(user_id);
CREATE INDEX match_players_client ON match_players(client_hash);
CREATE INDEX match_players_weapon ON match_players(weapon);

CREATE TABLE events (
  match_id  TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  seq       INTEGER NOT NULL,
  t_ms      INTEGER NOT NULL,
  type      TEXT NOT NULL,
  pid       TEXT,
  data      TEXT NOT NULL,
  PRIMARY KEY (match_id, seq),
  FOREIGN KEY (match_id, pid) REFERENCES match_players(match_id, pid)
);
CREATE INDEX events_match_type ON events(match_id, type);
CREATE INDEX events_type ON events(type);
`,
  },
  {
    // v2.15 accounts: users (guest / full), provider identities, opaque sessions
    // (sha256 of the token only) and the auth audit log. match_players.user_id
    // (001) is filled from now on; SQLite cannot add the FK afterwards.
    version: 2,
    name: '002_accounts',
    sql: `
CREATE TABLE users (
  id                INTEGER PRIMARY KEY,
  kind              TEXT NOT NULL CHECK (kind IN ('guest','full')),
  handle            TEXT COLLATE NOCASE,
  handle_changed_at TEXT,
  email             TEXT,
  email_verified    INTEGER NOT NULL DEFAULT 0,
  avatar_url        TEXT,
  settings          TEXT NOT NULL DEFAULT '{}',
  created_at        TEXT NOT NULL,
  last_seen_at      TEXT NOT NULL,
  deleted_at        TEXT,
  banned_until      TEXT
);
CREATE UNIQUE INDEX users_handle ON users(handle) WHERE handle IS NOT NULL;
CREATE INDEX users_last_seen ON users(last_seen_at);

CREATE TABLE auth_identities (
  id               INTEGER PRIMARY KEY,
  user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider         TEXT NOT NULL CHECK (provider IN ('google','discord','facebook')),
  provider_user_id TEXT NOT NULL,
  email            TEXT,
  display_name     TEXT,
  avatar_url       TEXT,
  created_at       TEXT NOT NULL,
  last_login_at    TEXT NOT NULL,
  UNIQUE (provider, provider_user_id)
);
CREATE INDEX auth_identities_user ON auth_identities(user_id);

CREATE TABLE sessions (
  id           TEXT PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  last_used_at TEXT NOT NULL,
  ip_hash      TEXT,
  user_agent   TEXT,
  revoked_at   TEXT
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE INDEX sessions_expires ON sessions(expires_at);

CREATE TABLE auth_events (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER,
  type       TEXT NOT NULL CHECK (type IN ('guest','login','logout','link','unlink','handle','upgrade','delete','denied')),
  provider   TEXT,
  at         TEXT NOT NULL,
  ip_hash    TEXT,
  user_agent TEXT,
  detail     TEXT
);
CREATE INDEX auth_events_user ON auth_events(user_id, at);
`,
  },
  {
    // v2.16 progression: career xp on the account (the level is always levelOf(xp),
    // never stored); level / HP cap / xp gained per match row. Rows written before
    // v2.16 keep NULL (read as Lv1 / 150 / 0) — no backfill.
    version: 3,
    name: '003_progression',
    sql: `
ALTER TABLE users ADD COLUMN xp INTEGER NOT NULL DEFAULT 0;
CREATE INDEX users_xp ON users(xp);
ALTER TABLE match_players ADD COLUMN level   INTEGER;
ALTER TABLE match_players ADD COLUMN hp_max  INTEGER;
ALTER TABLE match_players ADD COLUMN xp_gain INTEGER;
`,
  },
  {
    // v2.18 shop: coin balance and equipped cosmetics (JSON, always read through
    // sanitizeCosmetics) on the account; owned items (with the price paid); a coin
    // ledger (match +, buy −) so users.coins = SUM(delta); coins gained per match row
    // (humans with an account; bots / no account / rows before v2.18: NULL, no backfill).
    version: 4,
    name: '004_shop',
    sql: `
ALTER TABLE users ADD COLUMN coins    INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN equipped TEXT    NOT NULL DEFAULT '{}';

CREATE TABLE user_items (
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item      TEXT    NOT NULL,
  price     INTEGER NOT NULL,
  bought_at TEXT    NOT NULL,
  PRIMARY KEY (user_id, item)
);

CREATE TABLE coin_ledger (
  id      INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delta   INTEGER NOT NULL,
  kind    TEXT    NOT NULL CHECK (kind IN ('match','buy')),
  ref     TEXT,
  at      TEXT    NOT NULL
);
CREATE INDEX coin_ledger_user ON coin_ledger(user_id, id);

ALTER TABLE match_players ADD COLUMN coin_gain INTEGER;
`,
  },
  {
    // v2.19 private rooms: a match played in a private room / practice (no XP, no coins,
    // left out of every statistic) and whether it used a custom word list. Older rows: 0.
    version: 5,
    name: '005_rooms',
    sql: `
ALTER TABLE matches ADD COLUMN private      INTEGER NOT NULL DEFAULT 0;
ALTER TABLE matches ADD COLUMN custom_words INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    // v2.23 built-in word lists: which list a match used (wordListId: 'std' | 'tier:2-5' |
    // 'v7000:3-4' | 'custom'). Older rows: 'custom' when custom_words, else the default list = 'std'.
    version: 6,
    name: '006_word_list',
    sql: `
ALTER TABLE matches ADD COLUMN word_list TEXT NOT NULL DEFAULT '';
UPDATE matches SET word_list = CASE custom_words WHEN 1 THEN 'custom' ELSE 'std' END;
`,
  },
  {
    // v2.28 hidden rating (Elo, matchmaking and the fill bot's WPM only): the account's rating
    // and rated-game count; the rating before / after on a public duel's row (others, bots,
    // no account, rows before v2.28: NULL, no backfill). Not derived from events: db:rebuild leaves them.
    version: 7,
    name: '007_rating',
    sql: `
ALTER TABLE users ADD COLUMN rating      INTEGER NOT NULL DEFAULT 1000;
ALTER TABLE users ADD COLUMN rated_games INTEGER NOT NULL DEFAULT 0;
ALTER TABLE match_players ADD COLUMN rating_before INTEGER;
ALTER TABLE match_players ADD COLUMN rating_after  INTEGER;
`,
  },
  {
    // v2.30 mailbox: one thread per question (player ↔ GM), its messages as plain text. A player
    // message keeps the client version, the UA (first 200) and ip_hash, never the address.
    version: 8,
    name: '008_mail',
    sql: `
CREATE TABLE mail_threads (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category   TEXT    NOT NULL CHECK (category IN ('bug','balance','idea','other')),
  status     TEXT    NOT NULL CHECK (status IN ('new','answered','closed')),
  created_at TEXT    NOT NULL,
  updated_at TEXT    NOT NULL
);
CREATE INDEX mail_threads_user   ON mail_threads(user_id, updated_at);
CREATE INDEX mail_threads_status ON mail_threads(status, updated_at);

CREATE TABLE mail_messages (
  id         INTEGER PRIMARY KEY,
  thread_id  INTEGER NOT NULL REFERENCES mail_threads(id) ON DELETE CASCADE,
  sender     TEXT    NOT NULL CHECK (sender IN ('player','gm')),
  text       TEXT    NOT NULL,
  at         TEXT    NOT NULL,
  read_at    TEXT,
  version    TEXT,
  user_agent TEXT,
  ip_hash    TEXT
);
CREATE INDEX mail_messages_thread ON mail_messages(thread_id, id);
`,
  },
  {
    // v2.30.1 system mail and coin attachments. SQLite cannot drop a NOT NULL or change a CHECK in
    // place, so three tables are rebuilt (new → copy → drop → rename → indexes; migrate() runs with
    // foreign keys off and checks them before COMMIT): mail_threads (user_id NULL for a broadcast,
    // + kind, expires_at), mail_messages (sender 'system', + coins), coin_ledger (kind 'mail').
    // Read marks of broadcasts and claimed attachments get tables of their own.
    version: 9,
    name: '009_mail_system',
    sql: `
CREATE TABLE mail_threads_new (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT    NOT NULL DEFAULT 'ticket' CHECK (kind IN ('ticket','broadcast')),
  category   TEXT    NOT NULL CHECK (category IN ('bug','balance','idea','other')),
  status     TEXT    NOT NULL CHECK (status IN ('new','answered','closed')),
  created_at TEXT    NOT NULL,
  updated_at TEXT    NOT NULL,
  expires_at TEXT,
  CHECK ((kind = 'ticket' AND user_id IS NOT NULL) OR (kind = 'broadcast' AND user_id IS NULL AND expires_at IS NOT NULL))
);
INSERT INTO mail_threads_new (id, user_id, category, status, created_at, updated_at)
  SELECT id, user_id, category, status, created_at, updated_at FROM mail_threads;
DROP TABLE mail_threads;
ALTER TABLE mail_threads_new RENAME TO mail_threads;
CREATE INDEX mail_threads_user   ON mail_threads(user_id, updated_at);
CREATE INDEX mail_threads_status ON mail_threads(status, updated_at);
CREATE INDEX mail_threads_kind   ON mail_threads(kind, expires_at);

CREATE TABLE mail_messages_new (
  id         INTEGER PRIMARY KEY,
  thread_id  INTEGER NOT NULL REFERENCES mail_threads(id) ON DELETE CASCADE,
  sender     TEXT    NOT NULL CHECK (sender IN ('player','gm','system')),
  text       TEXT    NOT NULL,
  at         TEXT    NOT NULL,
  read_at    TEXT,
  version    TEXT,
  user_agent TEXT,
  ip_hash    TEXT,
  coins      INTEGER NOT NULL DEFAULT 0
);
INSERT INTO mail_messages_new (id, thread_id, sender, text, at, read_at, version, user_agent, ip_hash)
  SELECT id, thread_id, sender, text, at, read_at, version, user_agent, ip_hash FROM mail_messages;
DROP TABLE mail_messages;
ALTER TABLE mail_messages_new RENAME TO mail_messages;
CREATE INDEX mail_messages_thread ON mail_messages(thread_id, id);

CREATE TABLE coin_ledger_new (
  id      INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delta   INTEGER NOT NULL,
  kind    TEXT    NOT NULL CHECK (kind IN ('match','buy','mail')),
  ref     TEXT,
  at      TEXT    NOT NULL
);
INSERT INTO coin_ledger_new (id, user_id, delta, kind, ref, at) SELECT id, user_id, delta, kind, ref, at FROM coin_ledger;
DROP TABLE coin_ledger;
ALTER TABLE coin_ledger_new RENAME TO coin_ledger;
CREATE INDEX coin_ledger_user ON coin_ledger(user_id, id);

CREATE TABLE mail_reads (
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  thread_id INTEGER NOT NULL REFERENCES mail_threads(id) ON DELETE CASCADE,
  at        TEXT    NOT NULL,
  PRIMARY KEY (user_id, thread_id)
);
CREATE TABLE mail_claims (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES mail_messages(id) ON DELETE CASCADE,
  at         TEXT    NOT NULL,
  PRIMARY KEY (user_id, message_id)
);
`,
  },
  {
    // v2.32 Glicko: the account's rating deviation (how unsure the rating is, 350 for a new or
    // existing account) and the RD before / after a rated match, next to rating_before / after.
    version: 10,
    name: '010_rating_dev',
    sql: `
ALTER TABLE users ADD COLUMN rating_dev INTEGER NOT NULL DEFAULT 350;
ALTER TABLE match_players ADD COLUMN rating_dev_before INTEGER;
ALTER TABLE match_players ADD COLUMN rating_dev_after  INTEGER;
`,
  },
  {
    // v2.34 /tutorial: how each tutorial ended (completion rate, where people skip).
    version: 11,
    name: '011_tutorial_runs',
    sql: `
CREATE TABLE tutorial_runs (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode      TEXT    NOT NULL CHECK (mode IN ('scene','card')),
  step      INTEGER NOT NULL CHECK (step BETWEEN 0 AND 5),
  skipped   INTEGER NOT NULL CHECK (skipped IN (0,1)),
  next_name INTEGER NOT NULL CHECK (next_name IN (0,1)),
  ms        INTEGER NOT NULL CHECK (ms BETWEEN 0 AND 3600000),
  version   TEXT    NOT NULL,
  at        TEXT    NOT NULL
);
CREATE INDEX tutorial_runs_user ON tutorial_runs(user_id, at);
`,
  },
  {
    // spec xp-model §2: XP moves to the ×10 scale (levels are recomputed from the new table);
    // users.xp = SUM(match_players.xp_gain) still holds.
    version: 12,
    name: '012_xp_x10',
    sql: `
UPDATE users SET xp = xp * 10;
UPDATE match_players SET xp_gain = xp_gain * 10 WHERE xp_gain IS NOT NULL;
`,
  },
  {
    // spec scale-x10 §2: HP and damage ×10 on the matches recorded before it (event_schema < 8; NULL = the jsonl imports
    // from before the event log, also at the old scale). Columns, the summary JSON's HP-scale fields and matches.hp_timeline
    // are all scaled here so the DB is consistent on its own; `npm run db:rebuild` then recomputes the matches that have
    // events (the jsonl ones have none and keep these values).
    version: 13,
    name: '013_hp_x10',
    sql: `
UPDATE match_players SET hp_max = hp_max * 10, final_hp = final_hp * 10, dmg_dealt = dmg_dealt * 10, dmg_taken = dmg_taken * 10
 WHERE match_id IN (SELECT id FROM matches WHERE event_schema IS NULL OR event_schema < 8);
${[
  'hpMax', 'finalHp', 'dmgDealt', 'dmgTaken', 'scorchDealt', 'scorchTaken', 'ultDmgDealt',
  'shatterDealt', 'shatterTaken', 'vineDealt', 'vineTaken', 'healed',
]
  .map(
    (k) => `UPDATE match_players SET summary = json_set(summary, '$.${k}', json_extract(summary, '$.${k}') * 10)
 WHERE json_type(summary, '$.${k}') IN ('integer', 'real')
   AND match_id IN (SELECT id FROM matches WHERE event_schema IS NULL OR event_schema < 8);`,
  )
  .join('\n')}
UPDATE matches SET hp_timeline = (
  SELECT json_group_array(json(r)) FROM (
    SELECT (SELECT json_group_array(CASE WHEN e2.key = 0 THEN e2.value ELSE e2.value * 10 END) FROM json_each(e1.value) e2) AS r
      FROM json_each(matches.hp_timeline) e1 ORDER BY e1.key))
 WHERE hp_timeline IS NOT NULL AND (event_schema IS NULL OR event_schema < 8);
`,
  },
  {
    // SPEC-guest-name-and-pages §1.1: guests created before it get a Guest_XXXX name too. id × odd mod 2^16 is a bijection,
    // so nothing collides and the order is not readable.
    version: 14,
    name: '014_guest_handles',
    sql: `
UPDATE users SET handle = 'Guest_' || printf('%04X', (id * 40503) % 65536) WHERE kind = 'guest' AND handle IS NULL AND deleted_at IS NULL;
`,
  },
  {
    // SPEC-settings-page §1.6: the gem balance and its ledger (users.gems = SUM(gem_ledger.delta)); §1.7: gems attached to mail.
    version: 15,
    name: '015_gems',
    sql: `
ALTER TABLE users ADD COLUMN gems INTEGER NOT NULL DEFAULT 0;

CREATE TABLE gem_ledger (
  id      INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delta   INTEGER NOT NULL,
  kind    TEXT    NOT NULL CHECK (kind IN ('rename','mail')),
  ref     TEXT,
  at      TEXT    NOT NULL
);
CREATE INDEX gem_ledger_user ON gem_ledger(user_id, id);

ALTER TABLE mail_messages ADD COLUMN gems INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    // SPEC-no-facebook §1: Facebook sign-in is gone; drop its identities (name, email, avatar) instead of keeping unused data.
    // The accounts and their sessions stay, so a signed-in player can still link Google or Discord in Settings.
    version: 16,
    name: '016_drop_facebook',
    sql: `
DELETE FROM auth_identities WHERE provider = 'facebook';
`,
  },
  {
    // SPEC-word-lists §1.1: a full account's saved custom word lists (the parsed words, space-separated; never the raw text);
    // share_code is set while sharing is on (§1.2).
    version: 17,
    name: '017_word_lists',
    sql: `
CREATE TABLE word_lists (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT    NOT NULL,
  words      TEXT    NOT NULL,
  share_code TEXT    UNIQUE,
  created_at TEXT    NOT NULL,
  updated_at TEXT    NOT NULL
);
CREATE INDEX word_lists_user ON word_lists(user_id, id);
`,
  },
  {
    // SPEC-events-storage §1.1 / §1.3: a match's events become one deflated JSON blob (format 1, packEvents in store.ts);
    // the old rows are converted match by match in seq order, then the `events` table and its two indexes are dropped.
    // A match whose seq is not 0..n-1 fails the whole migration (rolled back, nothing changed).
    version: 18,
    name: '018_match_events',
    sql: `
CREATE TABLE match_events (
  match_id TEXT PRIMARY KEY REFERENCES matches(id) ON DELETE CASCADE,
  n        INTEGER NOT NULL,
  format   INTEGER NOT NULL,
  data     BLOB NOT NULL
);
`,
    run: convertEvents,
    vacuum: true,
  },
  {
    // docs/SPEC-mail-ops.md §1.10: mail_threads rebuilt as in 009 (category CHECK + report / notice) with a title (+ other languages),
    // a broadcast's start / eligibility cut-off / recall, the player hiding a ticket, and a report's match / seat / reason. Live
    // broadcasts start at, and are only for accounts created by, their send time (the hole of "every account ever" closed);
    // expired ones get the same values (never visible again anyway). Messages: other languages and item ids (JSON). mail_reads:
    // a broadcast the player deleted. gm_actions: the GM audit log — no foreign keys, so neither the mail cleanup nor an account
    // deletion removes a row (ids only, no text).
    version: 19,
    name: '019_mail_ops',
    sql: `
CREATE TABLE mail_threads_new (
  id               INTEGER PRIMARY KEY,
  user_id          INTEGER REFERENCES users(id) ON DELETE CASCADE,
  kind             TEXT    NOT NULL DEFAULT 'ticket' CHECK (kind IN ('ticket','broadcast')),
  category         TEXT    NOT NULL CHECK (category IN ('bug','balance','idea','other','report','notice')),
  status           TEXT    NOT NULL CHECK (status IN ('new','answered','closed')),
  created_at       TEXT    NOT NULL,
  updated_at       TEXT    NOT NULL,
  expires_at       TEXT,
  title            TEXT,
  title_i18n       TEXT,
  starts_at        TEXT,
  eligible_before  TEXT,
  recalled_at      TEXT,
  player_hidden_at TEXT,
  match_id         TEXT,
  target_pid       TEXT,
  reason           TEXT    CHECK (reason IN ('cheat','name','abuse','other')),
  CHECK ((kind = 'ticket' AND user_id IS NOT NULL) OR (kind = 'broadcast' AND user_id IS NULL AND expires_at IS NOT NULL AND starts_at IS NOT NULL)),
  CHECK ((category = 'report') = (match_id IS NOT NULL AND target_pid IS NOT NULL AND reason IS NOT NULL))
);
INSERT INTO mail_threads_new (id, user_id, kind, category, status, created_at, updated_at, expires_at, starts_at, eligible_before)
  SELECT id, user_id, kind, category, status, created_at, updated_at, expires_at,
         CASE kind WHEN 'broadcast' THEN created_at END, CASE kind WHEN 'broadcast' THEN created_at END
    FROM mail_threads;
DROP TABLE mail_threads;
ALTER TABLE mail_threads_new RENAME TO mail_threads;
CREATE INDEX mail_threads_user   ON mail_threads(user_id, updated_at);
CREATE INDEX mail_threads_status ON mail_threads(status, updated_at);
CREATE INDEX mail_threads_kind   ON mail_threads(kind, expires_at);
CREATE UNIQUE INDEX mail_threads_report ON mail_threads(user_id, match_id, target_pid) WHERE category = 'report';

ALTER TABLE mail_messages ADD COLUMN text_i18n TEXT;
ALTER TABLE mail_messages ADD COLUMN items     TEXT;
ALTER TABLE mail_reads    ADD COLUMN hidden    INTEGER NOT NULL DEFAULT 0;

CREATE TABLE gm_actions (
  id          INTEGER PRIMARY KEY,
  gm_id       INTEGER NOT NULL,
  action      TEXT    NOT NULL CHECK (action IN ('reply','close','direct','broadcast','edit','recall')),
  thread_id   INTEGER,
  message_id  INTEGER,
  target_user INTEGER,
  coins       INTEGER NOT NULL DEFAULT 0,
  gems        INTEGER NOT NULL DEFAULT 0,
  items       TEXT,
  fields      TEXT,
  at          TEXT    NOT NULL
);
`,
  },
  {
    // SPEC-name-moderation §1.4: the GM's ban / unban / forced rename go in gm_actions too — its action CHECK is rebuilt
    // (SQLite cannot change a CHECK in place); every row is copied as it is.
    version: 20,
    name: '020_gm_moderation',
    sql: `
CREATE TABLE gm_actions_new (
  id          INTEGER PRIMARY KEY,
  gm_id       INTEGER NOT NULL,
  action      TEXT    NOT NULL CHECK (action IN ('reply','close','direct','broadcast','edit','recall','ban','unban','rename')),
  thread_id   INTEGER,
  message_id  INTEGER,
  target_user INTEGER,
  coins       INTEGER NOT NULL DEFAULT 0,
  gems        INTEGER NOT NULL DEFAULT 0,
  items       TEXT,
  fields      TEXT,
  at          TEXT    NOT NULL
);
INSERT INTO gm_actions_new (id, gm_id, action, thread_id, message_id, target_user, coins, gems, items, fields, at)
  SELECT id, gm_id, action, thread_id, message_id, target_user, coins, gems, items, fields, at FROM gm_actions;
DROP TABLE gm_actions;
ALTER TABLE gm_actions_new RENAME TO gm_actions;
`,
  },
  {
    // docs/SPEC-default-staff-recolor.md §3: the painted staffs became the rare skins; whoever already has the weapon gets its skin
    // (price 0) and wears it (unless that weapon already wears a look): frost / thunder / vine by their item, fire by level (Lv 5).
    version: 21,
    name: '021_rare_staff_skins',
    sql: '',
    run: grantRareStaffSkins,
  },
  {
    // docs/SPEC-ref-tracking.md §1.4: where visitors came from (land) and whether they pressed start — a browser's clientId hash,
    // the ref code and the referrer's host only; no user id, no IP. Kept 90 days (VisitQueries.purge).
    version: 22,
    name: '022_visit_events',
    sql: `
CREATE TABLE visit_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          TEXT    NOT NULL,
  kind        TEXT    NOT NULL CHECK (kind IN ('land','start')),
  client_hash TEXT,
  is_new      INTEGER NOT NULL CHECK (is_new IN (0,1)),
  ref         TEXT,
  host        TEXT,
  path        TEXT    NOT NULL,
  touch       INTEGER NOT NULL CHECK (touch IN (0,1)),
  version     TEXT    NOT NULL
);
CREATE INDEX visit_events_at ON visit_events(at);
CREATE INDEX visit_events_client ON visit_events(client_hash, at);
`,
  },
  {
    // docs/SPEC-ip-retention.md §1.1: the raw IP of an account event / a new session (NULLed after 90 days by purgeIps, and
    // at account deletion), and the browser's first Accept-Language tag on a visit row. Old rows stay NULL.
    version: 23,
    name: '023_ip_retention',
    sql: `
ALTER TABLE auth_events  ADD COLUMN ip   TEXT;
ALTER TABLE sessions     ADD COLUMN ip   TEXT;
ALTER TABLE visit_events ADD COLUMN lang TEXT;
`,
  },
  {
    // docs/SPEC-first-match-path.md §1.5: a tutorial row sent when the tab was closed mid-way (pagehide); old rows 0.
    version: 24,
    name: '024_tutorial_closed',
    sql: `
ALTER TABLE tutorial_runs ADD COLUMN closed INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    // docs/SPEC-newcomer-path.md §1.2: per step entered — [{ ms, submits, misses, hint }, …] as JSON text; old rows NULL.
    version: 25,
    name: '025_tutorial_steps',
    sql: `
ALTER TABLE tutorial_runs ADD COLUMN steps TEXT;
`,
  },
  {
    // docs/SPEC-visit-funnel.md §1.3: two more kinds ('ready', 'enter') + ms (since the page load began) + bg (ready only).
    // SQLite cannot change a CHECK in place, so the table is rebuilt (new → copy with ids → AUTOINCREMENT counter carried
    // over → drop → rename → both indexes; migrate() runs in one transaction with foreign keys off). Old rows: ms / bg NULL.
    version: 26,
    name: '026_visit_funnel',
    sql: `
CREATE TABLE visit_events_new (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          TEXT    NOT NULL,
  kind        TEXT    NOT NULL CHECK (kind IN ('land','ready','enter','start')),
  client_hash TEXT,
  is_new      INTEGER NOT NULL CHECK (is_new IN (0,1)),
  ref         TEXT,
  host        TEXT,
  path        TEXT    NOT NULL,
  touch       INTEGER NOT NULL CHECK (touch IN (0,1)),
  version     TEXT    NOT NULL,
  lang        TEXT,
  ms          INTEGER,
  bg          INTEGER CHECK (bg IS NULL OR bg IN (0,1))
);
INSERT INTO visit_events_new (id, at, kind, client_hash, is_new, ref, host, path, touch, version, lang)
  SELECT id, at, kind, client_hash, is_new, ref, host, path, touch, version, lang FROM visit_events;
DELETE FROM sqlite_sequence WHERE name = 'visit_events_new';
INSERT INTO sqlite_sequence (name, seq) SELECT 'visit_events_new', seq FROM sqlite_sequence WHERE name = 'visit_events';
DROP TABLE visit_events;
ALTER TABLE visit_events_new RENAME TO visit_events;
CREATE INDEX visit_events_at ON visit_events(at);
CREATE INDEX visit_events_client ON visit_events(client_hash, at);
`,
  },
  {
    // docs/SPEC-trophies.md §3: the visible trophies (from 0), the rank (users.arena) and its demotion shields left; a public duel's
    // trophies before / after per player (NULL: a match that moves no trophies).
    version: 27,
    name: '027_trophies',
    sql: `
ALTER TABLE users         ADD COLUMN trophies        INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users         ADD COLUMN arena           INTEGER NOT NULL DEFAULT 1;
ALTER TABLE users         ADD COLUMN rank_shields    INTEGER NOT NULL DEFAULT 0;
ALTER TABLE match_players ADD COLUMN trophies_before INTEGER;
ALTER TABLE match_players ADD COLUMN trophies_after  INTEGER;
`,
  },
  {
    // docs/SPEC-mobile-playable.md §1.8: the human played this match in phone mode (1) or not (0), as its join said; NULL = not
    // said (old rows, older clients) and always for bots. Analysis only (the balance / calibration tools leave phone = 1 out).
    version: 28,
    name: '028_match_players_phone',
    sql: `
ALTER TABLE match_players ADD COLUMN phone INTEGER CHECK (phone IS NULL OR (phone IN (0,1) AND human = 1));
`,
  },
  {
    // docs/SPEC-ranked-season.md §3.1, §6: the seasons (the current one = the latest started; season 1 starts when this runs),
    // when each account last took its starting trophies / saw the season dialog (ISO; NULL = never), and which public duels were
    // ranked (and in which season).
    version: 29,
    name: '029_ranked_season',
    sql: `
CREATE TABLE seasons (
  id        INTEGER PRIMARY KEY,
  number    INTEGER NOT NULL UNIQUE,
  starts_at TEXT    NOT NULL
);
INSERT INTO seasons (number, starts_at) VALUES (1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
ALTER TABLE users   ADD COLUMN season_placed_at TEXT;
ALTER TABLE users   ADD COLUMN season_seen_at   TEXT;
ALTER TABLE matches ADD COLUMN ranked    INTEGER NOT NULL DEFAULT 0 CHECK (ranked IN (0,1));
ALTER TABLE matches ADD COLUMN season_id INTEGER REFERENCES seasons(id);
`,
  },
  {
    // docs/SPEC-ranked-bo3.md §6: a ranked series (its games are matches rows with series_id / game_no; the row is written with
    // its first game, ended_at / end_reason when it ends — NULL: still going, or aborted by a restart) and each seat's result and
    // trophies (the trophies of a series move once, here; its games' match_players.trophies_* stay NULL).
    version: 30,
    name: '030_series',
    sql: `
CREATE TABLE series (
  id         TEXT    PRIMARY KEY,
  season_id  INTEGER REFERENCES seasons(id),
  started_at TEXT    NOT NULL,
  ended_at   TEXT,
  end_reason TEXT    CHECK (end_reason IS NULL OR end_reason IN ('won', 'surrender', 'none')),
  games      INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE series_players (
  series_id       TEXT    NOT NULL REFERENCES series(id) ON DELETE CASCADE,
  seat            INTEGER NOT NULL,
  user_id         INTEGER REFERENCES users(id),
  nick            TEXT    NOT NULL,
  human           INTEGER NOT NULL CHECK (human IN (0,1)),
  wins            INTEGER NOT NULL,
  result          TEXT    NOT NULL CHECK (result IN ('win', 'loss')),
  trophies_before INTEGER,
  trophies_after  INTEGER,
  PRIMARY KEY (series_id, seat)
);
CREATE INDEX series_players_user ON series_players(user_id);
ALTER TABLE matches ADD COLUMN series_id TEXT REFERENCES series(id);
ALTER TABLE matches ADD COLUMN game_no   INTEGER;
`,
  },
  {
    // docs/SPEC-pve-entrance.md §1.7 (appendix 資料庫): each account's progress per dungeon stage (a row from its first clear),
    // every player run (all four results; the run's id is also its coin ledger ref), and the coin ledger kind 'dungeon'.
    // No IP anywhere. dungeon_runs.user_id is NULL once the account is deleted (as match_players.user_id; the progress
    // rows go with the account). SQLite cannot change a CHECK in place, so coin_ledger is rebuilt as in 009 (new → copy
    // with ids → drop → rename → index; migrate() runs in one transaction with foreign keys off and checks them).
    version: 31,
    name: '031_dungeon',
    sql: `
CREATE TABLE dungeon_progress (
  user_id          INTEGER NOT NULL REFERENCES users(id),
  stage            TEXT    NOT NULL,
  first_cleared_at TEXT    NOT NULL,
  clears           INTEGER NOT NULL CHECK (clears >= 1),
  best_ms          INTEGER NOT NULL,
  PRIMARY KEY (user_id, stage)
);
CREATE TABLE dungeon_runs (
  id            TEXT    PRIMARY KEY,
  user_id       INTEGER REFERENCES users(id),
  stage         TEXT    NOT NULL,
  weapon        TEXT    NOT NULL,
  level         INTEGER NOT NULL,
  result        TEXT    NOT NULL CHECK (result IN ('cleared','failed','abandoned','aborted')),
  ms            INTEGER NOT NULL,
  wave          INTEGER NOT NULL,
  waves_cleared INTEGER NOT NULL,
  submits       INTEGER NOT NULL,
  misses        INTEGER NOT NULL,
  chars         INTEGER NOT NULL,
  dmg_taken     INTEGER NOT NULL,
  xp_gain       INTEGER NOT NULL,
  coin_gain     INTEGER NOT NULL,
  first_clear   INTEGER NOT NULL CHECK (first_clear IN (0,1)),
  version       TEXT    NOT NULL,
  started_at    TEXT    NOT NULL,
  ended_at      TEXT    NOT NULL
);
CREATE INDEX dungeon_runs_user_stage ON dungeon_runs(user_id, stage);

CREATE TABLE coin_ledger_new (
  id      INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delta   INTEGER NOT NULL,
  kind    TEXT    NOT NULL CHECK (kind IN ('match','buy','mail','dungeon')),
  ref     TEXT,
  at      TEXT    NOT NULL
);
INSERT INTO coin_ledger_new (id, user_id, delta, kind, ref, at) SELECT id, user_id, delta, kind, ref, at FROM coin_ledger;
DROP TABLE coin_ledger;
ALTER TABLE coin_ledger_new RENAME TO coin_ledger;
CREATE INDEX coin_ledger_user ON coin_ledger(user_id, id);
`,
  },
  {
    // docs/SPEC-rank-divisions.md §6: the eight ranks' gates (0, 300, 600, 1000, 1400, 1900, 2400, 2900) — every account keeps its
    // trophies and its rank is recounted from them (a demotion shield up from the fourth rank on)
    version: 32,
    name: '032_rank_divisions',
    sql: `
UPDATE users SET arena = CASE
  WHEN trophies >= 2900 THEN 8 WHEN trophies >= 2400 THEN 7 WHEN trophies >= 1900 THEN 6 WHEN trophies >= 1400 THEN 5
  WHEN trophies >= 1000 THEN 4 WHEN trophies >= 600 THEN 3 WHEN trophies >= 300 THEN 2 ELSE 1 END;
UPDATE users SET rank_shields = CASE WHEN arena > 3 THEN 1 ELSE 0 END;
`,
  },
  {
    // docs/SPEC-tutorial-coins.md §1.2: coins for finishing the forced tutorial — a new coin_ledger kind 'tutorial'
    // (the CHECK is part of the table: rebuild it as 031 did — new table, copy with ids, drop, rename, index)
    version: 33,
    name: '033_tutorial_coins',
    sql: `
CREATE TABLE coin_ledger_new (
  id      INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delta   INTEGER NOT NULL,
  kind    TEXT    NOT NULL CHECK (kind IN ('match','buy','mail','dungeon','tutorial')),
  ref     TEXT,
  at      TEXT    NOT NULL
);
INSERT INTO coin_ledger_new (id, user_id, delta, kind, ref, at) SELECT id, user_id, delta, kind, ref, at FROM coin_ledger;
DROP TABLE coin_ledger;
ALTER TABLE coin_ledger_new RENAME TO coin_ledger;
CREATE INDEX coin_ledger_user ON coin_ledger(user_id, id);
`,
  },
  {
    // docs/SPEC-pve-grimoire.md (appendix 伺服器): each account's grimoire — every word typed right in a player dungeon run
    // and how many times (first_at: the end of the run that first recorded it). No IP, no personal data; the rows go with
    // the account (as dungeon_progress).
    version: 34,
    name: '034_dungeon_words',
    sql: `
CREATE TABLE dungeon_words (
  user_id  INTEGER NOT NULL REFERENCES users(id),
  word     TEXT    NOT NULL,
  count    INTEGER NOT NULL CHECK (count >= 1),
  first_at TEXT    NOT NULL,
  PRIMARY KEY (user_id, word)
) WITHOUT ROWID;
`,
  },
  {
    // docs/SPEC-pve-launch.md §5: each player run's own typing speed — the result card's WPM (`dgEnd.wpm`,
    // docs/SPEC-pve-card-wpm.md), so the report can set live clear rates against the simulation's card wpm. NULL: a row
    // from before this migration, or a run with no measurable keys (`dgEnd.wpm` null).
    version: 35,
    name: '035_dungeon_run_wpm',
    sql: `
ALTER TABLE dungeon_runs ADD COLUMN wpm REAL;
`,
  },
  {
    // docs/SPEC-pve-flawless.md §3: flawless clears (cleared with dmg_taken 0) — per account and stage the end of the first
    // one's run (flawless_at, NULL: none yet) and how many (flawless); per run whether it was one (flawless 0 / 1). Rows from
    // before this migration read as none (a clear with dmg_taken 0 back then is not counted after the fact).
    version: 36,
    name: '036_dungeon_flawless',
    sql: `
ALTER TABLE dungeon_progress ADD COLUMN flawless_at TEXT;
ALTER TABLE dungeon_progress ADD COLUMN flawless    INTEGER NOT NULL DEFAULT 0 CHECK (flawless >= 0);
ALTER TABLE dungeon_runs     ADD COLUMN flawless    INTEGER NOT NULL DEFAULT 0 CHECK (flawless IN (0,1));
`,
  },
];

function grantRareStaffSkins(db: DatabaseSync): void {
  const at = new Date().toISOString();
  const byItem: Record<string, [string, string]> = {
    weapon_frost: ['frost', 'wskin_everfrost'],
    weapon_thunder: ['thunder', 'wskin_skywrath'],
    weapon_vine: ['vine', 'wskin_worldtree'],
  };
  const items = db.prepare("SELECT item FROM user_items WHERE user_id = ? AND item IN ('weapon_frost', 'weapon_thunder', 'weapon_vine')");
  const grant = db.prepare('INSERT OR IGNORE INTO user_items (user_id, item, price, bought_at) VALUES (?, ?, 0, ?)');
  const equip = db.prepare('UPDATE users SET equipped = ? WHERE id = ?');
  for (const u of db.prepare('SELECT id, xp, equipped FROM users').all() as { id: number; xp: number; equipped: string }[]) {
    const gets = (items.all(u.id) as { item: string }[]).map((r) => byItem[r.item]!);
    if (levelOf(Number(u.xp)) >= 5) gets.push(['fire', 'wskin_moltencore']);
    if (gets.length === 0) continue;
    let look: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(u.equipped);
      look = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      look = {};
    }
    const ws = look.weaponSkins;
    const skins: Record<string, unknown> = ws && typeof ws === 'object' && !Array.isArray(ws) ? { ...(ws as Record<string, unknown>) } : {};
    for (const [weapon, skin] of gets) {
      grant.run(u.id, skin, at);
      if (!skins[weapon]) skins[weapon] = skin;
    }
    equip.run(JSON.stringify({ ...look, weaponSkins: skins }), u.id);
  }
}

function convertEvents(db: DatabaseSync): void {
  const ids = (db.prepare('SELECT match_id FROM events GROUP BY match_id').all() as { match_id: string }[]).map((r) => r.match_id);
  if (db.location() !== null) console.log(`[db] migration 018_match_events: converting ${ids.length} matches…`);
  const rows = db.prepare('SELECT seq, t_ms, type, pid, data FROM events WHERE match_id = ? ORDER BY seq');
  const insert = db.prepare('INSERT INTO match_events (match_id, n, format, data) VALUES (?, ?, ?, ?)');
  for (const id of ids) {
    const tuples = (rows.all(id) as { seq: number; t_ms: number; type: string; pid: string | null; data: string }[]).map((r, i): EventTuple => {
      if (Number(r.seq) !== i) throw new Error(`018_match_events: match ${id} has seq ${r.seq} at position ${i}`);
      return [Number(r.t_ms), r.type, r.pid, JSON.parse(r.data)];
    });
    const p = packTuples(tuples);
    insert.run(id, p.n, p.format, p.data);
  }
  db.exec('DROP TABLE events');
}
