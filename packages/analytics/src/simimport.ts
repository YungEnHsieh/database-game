/**
 * `npm run sim:import -- <other sim.sqlite>` (spec v2.19.4 §3): copy every run of another
 * simulation database (e.g. one brought back from a faster machine) that the local one
 * (SIM_DB_FILE, else DATA_DIR/sim.sqlite) does not have yet — the `sim_runs` row and all
 * its `sim_results` rows — in one transaction. Runs already present (same `sim_runs.id`)
 * are skipped. The source is opened read-only and attached; the destination is migrated
 * first, and the columns copied are the destination's (a column the source lacks takes
 * the destination's default).
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { simDbFile } from './paths.js';
import { openSimDb } from './simdb.js';

export interface ImportResult {
  runs: number;
  results: number;
  skipped: number;
}

const cols = (db: DatabaseSync, schema: string, table: string): string[] =>
  (db.prepare(`PRAGMA ${schema}.table_info(${table})`).all() as { name: string }[]).map((r) => r.name);

/** Import the runs of `src` missing from `dest` (an open, migrated sim database). */
export function importSimRuns(dest: DatabaseSync, src: string): ImportResult {
  if (!existsSync(src)) throw new Error(`no such file: ${src}`);
  const uri = `file:${resolve(src)}?mode=ro`;
  dest.prepare('ATTACH DATABASE ? AS src').run(uri);
  try {
    for (const t of ['sim_runs', 'sim_results']) if (!cols(dest, 'src', t).length) throw new Error(`${src} has no ${t} table`);
    // Columns both sides have, in the destination's terms; missing ones take the destination's default.
    const common = (t: string) => {
      const s = new Set(cols(dest, 'src', t));
      return cols(dest, 'main', t).filter((c) => s.has(c));
    };
    const runCols = common('sim_runs').join(', ');
    const resCols = common('sim_results').join(', ');
    const total = Number((dest.prepare('SELECT COUNT(*) AS n FROM src.sim_runs').get() as { n: number }).n);
    dest.exec('BEGIN');
    try {
      dest.exec(`CREATE TEMP TABLE import_ids AS SELECT id FROM src.sim_runs WHERE id NOT IN (SELECT id FROM main.sim_runs)`);
      const runs = Number((dest.prepare('SELECT COUNT(*) AS n FROM temp.import_ids').get() as { n: number }).n);
      dest.exec(`INSERT INTO main.sim_runs (${runCols}) SELECT ${runCols} FROM src.sim_runs WHERE id IN (SELECT id FROM temp.import_ids)`);
      const r = dest.prepare(`INSERT INTO main.sim_results (${resCols}) SELECT ${resCols} FROM src.sim_results WHERE run_id IN (SELECT id FROM temp.import_ids)`).run();
      dest.exec('DROP TABLE temp.import_ids');
      dest.exec('COMMIT');
      return { runs, results: Number(r.changes), skipped: total - runs };
    } catch (e) {
      dest.exec('ROLLBACK');
      throw e;
    }
  } finally {
    dest.exec('DETACH DATABASE src');
  }
}

function main(): void {
  const arg = process.argv[2];
  if (!arg) {
    console.error('usage: npm run sim:import -- <other sim.sqlite>   (destination: SIM_DB_FILE, else DATA_DIR/sim.sqlite)');
    process.exit(2);
  }
  // npm -w runs this in packages/analytics: a relative path is relative to where npm was started.
  const src = resolve(process.env.INIT_CWD ?? process.cwd(), arg);
  const destPath = simDbFile();
  if (resolve(src) === destPath) {
    console.error(`source and destination are the same file: ${destPath}`);
    process.exit(2);
  }
  const db = openSimDb(destPath);
  try {
    const r = importSimRuns(db, src);
    console.log(`imported ${r.runs} runs (${r.results} results), skipped ${r.skipped} — into ${destPath}`);
  } catch (e) {
    console.error(`sim:import failed: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  } finally {
    db.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
