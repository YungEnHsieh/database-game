/**
 * Consistent copy of the live database (spec v2.12 §5): `VACUUM INTO`, safe while
 * the server is writing (copying the WAL-mode file directly is not). Default
 * output: DATA_DIR/snapshots/typewizard-<YYYYMMDD-HHmm>.sqlite.
 * v2.15: the copy leaves the server, so it is stripped of account secrets and
 * contact data — no `sessions` / `auth_events` rows, every email NULL, (v2.30) every mail text '' (docs/SPEC-mail-ops.md: titles and other-language texts NULL) — and
 * vacuumed again so the deleted pages are gone from the file too.
 * Run with: npm run db:snapshot [out]
 */
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { stripAccountData } from '../src/db/open.js';
import { dataDir, matchDbFile } from '../src/matchlog.js';

const pad = (n: number) => String(n).padStart(2, '0');
const d = new Date();
const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
const out = process.argv[2]
  ? resolve(process.env.INIT_CWD ?? process.cwd(), process.argv[2])
  : resolve(dataDir(), 'snapshots', `typewizard-${stamp}.sqlite`);
const src = matchDbFile();
if (!existsSync(src)) {
  console.log(`No match database at ${src}.`);
  process.exit(1);
}
if (existsSync(out)) {
  console.log(`${out} already exists — pass another path.`);
  process.exit(1);
}
mkdirSync(dirname(out), { recursive: true });
const db = new DatabaseSync(src, { readOnly: true });
db.prepare('VACUUM INTO ?').run(out);
db.close();
const snap = new DatabaseSync(out);
try {
  if (stripAccountData(snap)) console.log('snapshot: sessions / auth_events emptied, emails cleared, mail text blanked, word lists removed');
} finally {
  snap.close();
}
console.log(`snapshot ${src} → ${out} (${(statSync(out).size / 1024).toFixed(0)} KiB)`);

