/**
 * Where the analytics files live (spec v2.12.1 §2–§5). Same DATA_DIR / MATCH_DB_FILE
 * convention as the server (server/src/matchlog.ts) — duplicated on purpose:
 * analytics never imports the server package.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
/** packages/analytics/{src,dist} → repo root. */
export const ROOT = resolve(here, '../../..');

/** DATA_DIR (default: the repo's data/). */
export function dataDir(): string {
  return process.env.DATA_DIR ? resolve(process.env.DATA_DIR) : resolve(ROOT, 'data');
}

/** The live match database (read only here): MATCH_DB_FILE, else DATA_DIR/typewizard.sqlite. */
export function liveDbFile(): string {
  return process.env.MATCH_DB_FILE ? resolve(process.env.MATCH_DB_FILE) : resolve(dataDir(), 'typewizard.sqlite');
}

/** The simulation results database: SIM_DB_FILE, else DATA_DIR/sim.sqlite. */
export function simDbFile(): string {
  return process.env.SIM_DB_FILE ? resolve(process.env.SIM_DB_FILE) : resolve(dataDir(), 'sim.sqlite');
}

/** v2.33.5: the bot likeness results (`npm run likeness` appends, the report's 機器人平衡 tab shows): LIKENESS_FILE, else DATA_DIR/likeness.json. */
export function likenessFile(): string {
  return process.env.LIKENESS_FILE ? resolve(process.env.LIKENESS_FILE) : resolve(dataDir(), 'likeness.json');
}

/** The report output: DATA_DIR/report/index.html. */
export function reportFile(): string {
  return resolve(dataDir(), 'report', 'index.html');
}

/** The root package.json version (TW_VERSION overrides), else 'dev'. */
export function appVersion(): string {
  if (process.env.TW_VERSION) return process.env.TW_VERSION;
  try {
    const v = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8')).version;
    return typeof v === 'string' && v ? v : 'dev';
  } catch {
    return 'dev';
  }
}
