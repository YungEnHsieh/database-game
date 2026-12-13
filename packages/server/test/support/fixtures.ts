import { summarize, type MatchEvent, type MatchMeta, type PlayerRecord } from '@typewizard/shared';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FIXTURE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');

/** The fixture records (every PlayerRecord shape we have). */
export function fixtureRecords(): PlayerRecord[] {
  const out: PlayerRecord[] = [];
  for (const f of readdirSync(FIXTURE_DIR).filter((x) => /^summarize-.*\.json$/.test(x))) {
    const fx = JSON.parse(readFileSync(join(FIXTURE_DIR, f), 'utf8')) as { meta: MatchMeta; events: MatchEvent[] };
    out.push(...summarize(fx.events, fx.meta).players);
  }
  return out;
}
