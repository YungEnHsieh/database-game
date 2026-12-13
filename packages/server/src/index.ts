// docs/SPEC-star-staff.md: first, so WEAPON_IDS holds the trial weapons (STAR_STAFF=1) before anything reads it.
import './trialWeapons.js';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DRAIN_MAX_MS, Matchmaker, drainStep } from './Matchmaker.js';
import { RoomDirectory } from './Rooms.js';
import { loadAuthConfig } from './auth/config.js';
import { createAuth, sameOrigin } from './auth/routes.js';
import { attachWebSocket, wsLimits } from './ws.js';
import { discordAlert } from './alert.js';
import { cleanupListen, listen, listenTarget } from './listen.js';
import { openDb } from './db/open.js';
import type { MatchSink } from './db/sink.js';
import { SqliteSink } from './db/store.js';
import { matchDbEnabled, matchDbFile } from './matchlog.js';
import { loadWordLists, wordCatalog } from './words.js';
import { createHttpHandler } from './http.js';
import { openPlayerDungeons } from './db/dungeon.js';
import { Grimoire } from './dungeon/grimoire.js';
import { createSfxSave } from './devSfxSave.js';

// SPEC-ws-hardening §5.3: the last line of defence (rooms and messages catch their own) — the process state is unknown,
// so no drain: log and exit, systemd (Restart=always) starts a fresh one.
for (const ev of ['uncaughtException', 'unhandledRejection'] as const) {
  process.on(ev, (err) => {
    console.error(`[fatal] ${ev}`, err);
    process.exit(1);
  });
}

// v2.20.1: PORT is still read in socket mode (LISTEN_PATH) — it only sets the default BASE_URL.
const PORT = Number(process.env.PORT ?? 8090);
const target = listenTarget(process.env);
const here = dirname(fileURLToPath(import.meta.url));
const STATIC_DIR = resolve(here, '../../client/dist');

const lists = loadWordLists();

/** v2.12: finished matches go to SQLite (MATCH_DB=0: nowhere). A broken DB never stops the server. */
function openSink(): MatchSink | null {
  if (!matchDbEnabled()) {
    console.log('match database disabled (MATCH_DB=0)');
    return null;
  }
  const file = matchDbFile();
  try {
    const sink = new SqliteSink(openDb(file));
    console.log(`match database: ${file}`);
    return sink;
  } catch (err) {
    console.error(`match database ${file} could not be opened — matches will not be recorded:`, err);
    return null;
  }
}
const sink = openSink();
// v2.23: quick match plays the standard list; rooms and practice pick any built-in list or a custom one.
const matchmaker = new Matchmaker(lists, { sink });
// v2.19: private rooms and practice share the sink (their matches are marked private).
const rooms = new RoomDirectory(lists, { sink });
console.log(`loaded word lists: std ${lists.std.length}, tiers ${lists.tiers.map((t) => t.length).join('/')}, 7000 ${lists.v7000 ? lists.v7000.map((l) => l.length).join('/') : 'not installed'}`);
const catalogJson = JSON.stringify(wordCatalog(lists));
// docs/SPEC-pve-launch.md §1: the player path into the dungeons is there whenever the account database is (no switch; the
// dev page /dungeon is DUNGEON=1, another thing). No database (MATCH_DB=0, or one that failed to open): no accounts, no dungeons.
// docs/SPEC-pve-grimoire.md §2: the grimoire, from the same list, worked out once here.
const grimoire = new Grimoire(lists.std);
const dungeons = openPlayerDungeons(sink, lists.std, grimoire);
console.log(dungeons ? `dungeons open; grimoire ${grimoire.total} words` : 'dungeons off (no match database)');

// v2.15 accounts: the same DatabaseSync as the match sink (MATCH_DB=0 → disabled, guests only).
const authConfig = loadAuthConfig(process.env, PORT, sink instanceof SqliteSink);
const auth = createAuth(sink instanceof SqliteSink ? sink.db : null, { config: authConfig, dungeon: dungeons ? { live: (id) => dungeons.liveStage(id), book: grimoire } : undefined });
if (!auth.enabled) console.log('accounts disabled (no match database)');
else console.log(`accounts: login providers ${auth.providerList().join(', ') || '(none — guests only)'}`);
// docs/SPEC-embed-crazygames.md §1.2: only when set (unset = frame-ancestors 'self', as before).
if (authConfig.embedAncestors.length) console.log(`embedding allowed: frame-ancestors 'self' ${authConfig.embedAncestors.join(' ')}`);

// ------------------------------------------------------------ static files
// In production the built client is served from the same origin; in dev
// Vite serves the client and proxies /ws here. Caching rules: static.ts (v2.22.4); routing: http.ts.
// docs/SPEC-demo-sound-mixer.md §1.6: dev only (npm run dev / dev:private set DEMO_SAVE=1) — writes into the client's source.
const ours = new URL(authConfig.baseUrl).origin;
const devSfxSave =
  process.env.DEMO_SAVE === '1'
    ? createSfxSave(
        { sfxTs: resolve(here, '../../client/src/audio/sfx.ts'), musicTs: resolve(here, '../../client/src/audio/music.ts'), assetsDir: resolve(here, '../../client/public/assets') },
        (req) => sameOrigin(req, ours) ?? req.headers['sec-fetch-site'] === 'same-origin',
      )
    : null;
if (devSfxSave) console.log('DEMO_SAVE=1: /demo Save to source is on (POST /api/dev/sfx-save)');
const http = createServer(createHttpHandler(auth, STATIC_DIR, catalogJson, devSfxSave, authConfig.embedAncestors));
// docs/SPEC-server-guard.md §1.1: read once at startup (0 = no cap).
const limits = wsLimits(process.env);
console.log(`ws limits: ${limits.total} total, ${limits.perIp} per ip, alert at ${limits.warn ?? 0}`);
const wss = attachWebSocket(http, matchmaker, auth, rooms, limits, discordAlert(process.env.ALERT_WEBHOOK_URL), { dungeons });

listen(http, target);

let stopping = false;
function shutdown(): void {
  if (stopping) return;
  stopping = true;
  console.log('shutting down');
  matchmaker.closeAll();
  rooms.closeAll();
  dungeons?.closeAll();
  auth.stop();
  wss.close();
  // v2.20.1: socket mode removes its socket file on the way out.
  const exit = (): never => {
    cleanupListen(target);
    process.exit(0);
  };
  http.close(exit);
  setTimeout(exit, 1000).unref();
}
/**
 * SPEC-match-lifecycle §3.1: in production a stop signal drains first — no new matches, the live ones play out
 * (≤ DRAIN_MAX_MS, checked every second), then shutdown; what is still live then, or at a second signal, is aborted
 * (§3.2). Dev (tsx watch) restarts at once.
 */
let drainStartedAt = 0;
let drainLoggedAt = 0;
let drainTimer: ReturnType<typeof setInterval> | null = null;
// docs/SPEC-pve-entrance.md §1.8: player dungeon runs are waited for (and aborted) like matches
const liveMatches = () => [...matchmaker.liveMatches(), ...rooms.liveMatches(), ...(dungeons?.liveRuns() ?? [])];
function drainCheck(force: boolean): void {
  const now = Date.now();
  const { left, aborted } = drainStep(liveMatches(), drainStartedAt, now, force);
  if (left > 0) {
    if (now - drainLoggedAt >= 30_000) {
      drainLoggedAt = now;
      console.log(`[drain] ${left} live matches / dungeon runs left`);
    }
    return;
  }
  if (drainTimer) clearInterval(drainTimer);
  console.log(`[drain] done in ${Math.round((now - drainStartedAt) / 1000)} s, ${aborted} aborted`);
  shutdown();
}
function onSignal(): void {
  if (process.env.NODE_ENV !== 'production') return shutdown();
  if (drainStartedAt) return drainCheck(true);
  drainStartedAt = drainLoggedAt = Date.now();
  matchmaker.drain();
  rooms.drain();
  dungeons?.drain();
  console.log(`[drain] ${liveMatches().length} live matches / dungeon runs (up to ${DRAIN_MAX_MS / 1000} s)`);
  drainTimer = setInterval(() => drainCheck(false), 1000);
  drainCheck(false);
}
process.on('SIGINT', onSignal);
process.on('SIGTERM', onSignal);
