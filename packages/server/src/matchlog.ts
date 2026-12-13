/**
 * Match data settings (spec v2.12 §4.1): where the SQLite database lives and
 * whether the server writes it, plus the version stamped on every match.
 * The per-player numbers are derived by `summarize` (shared/metrics.ts) from the
 * event stream; writing is db/store.ts.
 */
import { readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
/** packages/server/{src,dist} → repo root. */
export const ROOT = resolve(here, '../../..');

/** DATA_DIR (default: the repo's data/). */
export function dataDir(): string {
  return process.env.DATA_DIR ? resolve(process.env.DATA_DIR) : resolve(ROOT, 'data');
}

/** The match database: MATCH_DB_FILE, else DATA_DIR/typewizard.sqlite. */
export function matchDbFile(): string {
  return process.env.MATCH_DB_FILE ? resolve(process.env.MATCH_DB_FILE) : resolve(dataDir(), 'typewizard.sqlite');
}

/** MATCH_DB=0 turns writing off. */
export function matchDbEnabled(): boolean {
  return process.env.MATCH_DB !== '0';
}

const PACKAGE_JSON = resolve(ROOT, 'package.json');
let versionCache: { mtimeMs: number; version: string } | null = null;

/**
 * The root package.json version (or TW_VERSION), else 'dev'. Read when a record is
 * written, cached by the file's mtime (v2.11.1: a long-running `tsx watch` server
 * used to keep the version it saw at start-up).
 */
export function appVersion(): string {
  if (process.env.TW_VERSION) return process.env.TW_VERSION;
  try {
    const { mtimeMs } = statSync(PACKAGE_JSON);
    if (versionCache?.mtimeMs !== mtimeMs) {
      const v = JSON.parse(readFileSync(PACKAGE_JSON, 'utf8')).version;
      versionCache = { mtimeMs, version: typeof v === 'string' && v ? v : 'dev' };
    }
    return versionCache.version;
  } catch {
    return 'dev';
  }
}
