/**
 * `npm run report -- --serve` (spec v2.12.1 §5.1, v2.12.2): serves the report
 * directory with node:http on REPORT_HOST:REPORT_PORT (default 127.0.0.1:8092 —
 * the report holds player nicknames, so nothing outside the Pi sees it unless
 * `--host` says so), regenerating index.html before every request of `/`.
 * `GET /version` returns { live, sim, token } (two MAX queries, no report build);
 * the page polls it and reloads when the token changes. Never 8090 / 5173 / 5174
 * (the game's dev ports).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, timingSafeEqual } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { networkInterfaces } from 'node:os';
import { dirname, extname, join, normalize, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { ROOT } from './paths.js';
import { setupEnv, setups } from './setups.js';
import { buildReportData, DEFAULT_POLL_MS, lazyListPart, openReportDb, plotlyFile, renderReportHtml, reportVersion, writeReport, type ReportAuth, type ReportPaths, type ReportVersion } from './report.js';

export const DEFAULT_REPORT_PORT = 8092;
export const DEFAULT_REPORT_HOST = '127.0.0.1';

const sha256 = (s: string): Buffer => createHash('sha256').update(s, 'utf8').digest();

/** `Authorization: Basic base64(user:pass)` matches `auth` (constant-time on the hashes). */
export function authorized(header: string | undefined, auth: ReportAuth): boolean {
  const m = /^Basic\s+([A-Za-z0-9+/=]+)$/.exec(header ?? '');
  if (!m) return false;
  const given = Buffer.from(m[1]!, 'base64').toString('utf8');
  return timingSafeEqual(sha256(given), sha256(`${auth.user}:${auth.pass}`));
}
const FORBIDDEN_PORTS = new Set([8090, 5173, 5174]);
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const ALL = new Set(['0.0.0.0', '::']);
const LOCAL = new Set(['127.0.0.1', 'localhost', '::1']);

/** The URLs that actually reach a server bound to `host` (spec v2.12.2 §2). */
export function lanUrls(host: string, port: number): string[] {
  if (LOCAL.has(host)) return [`http://localhost:${port}/`];
  if (!ALL.has(host)) return [`http://${host.includes(':') ? `[${host}]` : host}:${port}/`];
  const out = [`http://localhost:${port}/`];
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}:${port}/`);
  }
  return out;
}

export type RunKind = 'grid' | 'cross' | 'surface' | 'likeness' | 'snapshot';
const RUN_KINDS = new Set<string>(['grid', 'cross', 'surface', 'likeness', 'snapshot']);
const RUN_TAIL_LINES = 30;
/** What `POST /run` starts: the repo's own npm scripts. Tests inject something cheap. */
export type RunCommand = (kind: RunKind, env?: Record<string, string>) => { cmd: string; args: string[]; env?: NodeJS.ProcessEnv };
// v2.33.5: `env` is the set-up's (setups.ts setupEnv); grid and surface at 1000 games a cell, likeness 5 replays a match.
const npmRun: RunCommand = (kind, env = {}) => ({
  cmd: process.platform === 'win32' ? 'npm.cmd' : 'npm',
  args: kind === 'likeness' ? ['run', 'likeness', '-w', '@typewizard/server'] : ['run', `balance:${kind}`],
  env: { SIM_NOTE: 'report button', ...(kind === 'likeness' ? { K: '5' } : { GAMES: '1000' }), ...env },
});

export interface ServeOptions {
  /** Default REPORT_PORT or 8092; 0 = any free port (tests). */
  port?: number;
  /** Default REPORT_HOST or 127.0.0.1. */
  host?: string;
  /** Poll interval embedded in the page; 0 = no polling script. Default REPORT_POLL_MS or 15000. */
  pollMs?: number;
  /**
   * Tests: serve this open connection (live as main, sim attached as `sim` when `sim`)
   * instead of opening the files; `/` is rendered in memory and nothing is written.
   */
  db?: DatabaseSync;
  sim?: boolean;
  /** Chart.js source for the in-memory mode (default: the real one). */
  chartJs?: string;
  quiet?: boolean;
  /**
   * The run buttons (`POST /run`). Default: on only when the server is bound to localhost and serves the real files
   * (a server that listens on other interfaces must be told with `--allow-run`).
   */
  run?: boolean;
  /** Tests: what `POST /run` starts instead of `npm run balance:<kind>`. */
  runCommand?: RunCommand;
  /**
   * v2.38.2: the 更新真人資料 button (`POST /run?kind=snapshot`) runs this shell script (default SNAPSHOT_CMD; unset = no button).
   * Only with the run buttons on. Machine-specific (the VPS pull), so it lives outside the repo (data/refresh-snapshot.sh).
   */
  snapshotCmd?: string;
  /** v2.23.2: require this Basic Auth pair on every path (main() takes it from REPORT_AUTH); unset = off. */
  auth?: ReportAuth;
}

export function serveReport(p: ReportPaths, o: ServeOptions = {}): Server {
  const port = o.port ?? Number(process.env.REPORT_PORT ?? DEFAULT_REPORT_PORT);
  const host = o.host ?? (process.env.REPORT_HOST || DEFAULT_REPORT_HOST);
  const pollMs = o.pollMs ?? (process.env.REPORT_POLL_MS ? Number(process.env.REPORT_POLL_MS) : DEFAULT_POLL_MS);
  if (FORBIDDEN_PORTS.has(port)) throw new Error(`port ${port} belongs to the game's dev servers; use another REPORT_PORT`);
  const runEnabled = o.run ?? (LOCAL.has(host) && !o.db);
  const auth = o.auth; // main() parses REPORT_AUTH; tests are not affected by the shell's env
  const snapshotCmd = runEnabled ? (o.snapshotCmd ?? process.env.SNAPSHOT_CMD) || null : null;
  const paths: ReportPaths = { ...p, serve: true, pollMs, run: runEnabled, snapshot: !!snapshotCmd };
  const root = dirname(p.out);

  const version = (): ReportVersion => {
    if (o.db) return reportVersion(o.db, !!o.sim);
    const { db, sim } = openReportDb(p);
    try {
      return reportVersion(db, sim);
    } finally {
      db.close();
    }
  };

  // One simulation at a time; its output tail is what GET /run shows.
  const run: { running: boolean; kind: RunKind | null; setup: string | null; startedAt: number; exitCode: number | null; tail: string[]; child: ChildProcess | null } = {
    running: false,
    kind: null,
    setup: null,
    startedAt: 0,
    exitCode: null,
    tail: [],
    child: null,
  };
  const runStatus = () => ({ enabled: runEnabled, running: run.running, kind: run.kind, setup: run.setup, startedAt: run.startedAt, exitCode: run.exitCode, tail: run.tail });
  const pushTail = (chunk: Buffer) => {
    for (const line of chunk.toString().split('\n')) if (line.trim()) run.tail.push(line.replace(/\u001b\[[0-9;]*m/g, ''));
    if (run.tail.length > RUN_TAIL_LINES) run.tail.splice(0, run.tail.length - RUN_TAIL_LINES);
  };
  const startRun = (kind: RunKind, setupId: string | null = null): void => {
    const s = setupId ? setups().find((x) => x.id === setupId) : undefined;
    const c = kind === 'snapshot' ? { cmd: 'sh', args: [snapshotCmd!], env: {} } : (o.runCommand ?? npmRun)(kind, s ? setupEnv(s) : undefined);
    run.running = true;
    run.kind = kind;
    run.setup = s?.id ?? null;
    run.startedAt = Date.now();
    run.exitCode = null;
    run.tail = [];
    const child = spawn(c.cmd, c.args, { cwd: ROOT, env: { ...process.env, ...c.env }, stdio: ['ignore', 'pipe', 'pipe'] });
    run.child = child;
    child.stdout.on('data', pushTail);
    child.stderr.on('data', pushTail);
    const done = (code: number | null) => {
      if (run.child !== child) return;
      run.running = false;
      run.exitCode = code ?? 1;
      run.child = null;
    };
    child.on('error', (e) => {
      pushTail(Buffer.from(String(e)));
      done(1);
    });
    child.on('close', done);
  };
  /** The page that posts must be ours: a local Host header and the custom header (a cross-site page cannot send it without a preflight). */
  const runAllowed = (req: IncomingMessage): boolean => {
    const hostName = (req.headers.host ?? '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
    return req.headers['x-tw-report'] === '1' && (LOCAL.has(hostName) || hostName === host || ALL.has(host));
  };

  /**
   * The page (several MB of inline data): an ETag of its bytes — the browser keeps it (no-cache, not no-store) and a reload of an
   * unchanged page is a 304 — and gzip when the browser takes it (about a fifth of the bytes). The last gzip is reused.
   */
  let zipped: { etag: string; body: Buffer } | null = null;
  let plotly: Buffer | null = null;
  const sendPage = (req: IncomingMessage, res: ServerResponse, html: string | Buffer) => {
    const body = typeof html === 'string' ? Buffer.from(html) : html;
    // the build time inside the data changes on every build; the rest is what the page shows
    const etag = `"${createHash('sha1').update(body.toString('latin1').replace(/"generatedAt":"[^"]*"/, '')).digest('base64url')}"`;
    const head = { 'content-type': TYPES['.html']!, 'cache-control': 'no-cache', etag, vary: 'accept-encoding' };
    if (req.headers['if-none-match'] === etag) return void res.writeHead(304, head).end();
    if (!/\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) return void res.writeHead(200, head).end(body);
    if (zipped?.etag !== etag) zipped = { etag, body: gzipSync(body) };
    res.writeHead(200, { ...head, 'content-encoding': 'gzip' }).end(zipped.body);
  };

  const server = createServer((req, res) => {
    try {
      if (auth && !authorized(req.headers.authorization, auth)) {
        res.writeHead(401, { 'www-authenticate': 'Basic realm="TypeWizard report", charset="UTF-8"', 'content-type': 'text/plain', 'cache-control': 'no-store' });
        res.end('unauthorized');
        return;
      }
      const url = new URL(req.url ?? '/', 'http://x');
      let rel = decodeURIComponent(url.pathname);
      if (rel === '/run') {
        res.setHeader('cache-control', 'no-store');
        if (req.method === 'GET') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(runStatus()));
          return;
        }
        if (req.method !== 'POST') {
          res.writeHead(405, { 'content-type': 'text/plain', allow: 'GET, POST' }).end('method not allowed');
          return;
        }
        if (!runEnabled || !runAllowed(req)) {
          res.writeHead(403, { 'content-type': 'text/plain' }).end('forbidden');
          return;
        }
        const kind = url.searchParams.get('kind') ?? '';
        if (!RUN_KINDS.has(kind)) {
          res.writeHead(400, { 'content-type': 'text/plain' }).end('kind must be grid, cross, surface, likeness or snapshot');
          return;
        }
        if (kind === 'snapshot' && !snapshotCmd) {
          res.writeHead(403, { 'content-type': 'text/plain' }).end('no SNAPSHOT_CMD');
          return;
        }
        const setupId = url.searchParams.get('setup') || null;
        const setup = setupId ? setups().find((x) => x.id === setupId) : undefined;
        if (setupId && !setup) {
          res.writeHead(400, { 'content-type': 'text/plain' }).end(`unknown set-up ${setupId}`);
          return;
        }
        if (kind === 'likeness' && setup?.profileB) {
          res.writeHead(400, { 'content-type': 'text/plain' }).end('a two-profile set-up has no likeness score');
          return;
        }
        if (run.running) {
          res.writeHead(409, { 'content-type': 'application/json' }).end(JSON.stringify(runStatus()));
          return;
        }
        startRun(kind as RunKind, setupId);
        res.writeHead(202, { 'content-type': 'application/json' }).end(JSON.stringify(runStatus()));
        return;
      }
      // the 3D tab's Plotly.js (the page asks for it with ?v=its version, so the browser may keep it for good)
      if (rel === '/plotly.js') {
        plotly ??= gzipSync(readFileSync(plotlyFile()));
        const head = { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=31536000, immutable', vary: 'accept-encoding' };
        if (/\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) res.writeHead(200, { ...head, 'content-encoding': 'gzip' }).end(plotly);
        else res.writeHead(200, head).end(readFileSync(plotlyFile()));
        return;
      }
      // the 真人 tabs' other word lists of a served page (report.ts lazyPage), by its token; gone (an old page): 404, the page says reload
      if (rel === '/part') {
        const b = lazyListPart(url.searchParams.get('t') ?? '', url.searchParams.get('list') ?? '');
        if (!b) return void res.writeHead(404, { 'content-type': 'text/plain', 'cache-control': 'no-store' }).end('gone');
        const body = Buffer.from(JSON.stringify(b));
        const head = { 'content-type': 'application/json', 'cache-control': 'private, max-age=600', vary: 'accept-encoding' };
        if (/\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) res.writeHead(200, { ...head, 'content-encoding': 'gzip' }).end(gzipSync(body));
        else res.writeHead(200, head).end(body);
        return;
      }
      if (rel === '/version') {
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify(version()));
        return;
      }
      if (rel === '/' || rel === '/index.html') {
        if (o.db) {
          const data = buildReportData({ db: o.db, sim: !!o.sim, livePath: p.live, simPath: p.sim, runId: p.runId });
          sendPage(req, res, o.chartJs === undefined ? renderReportHtml(data, undefined, paths) : renderReportHtml(data, o.chartJs, paths));
          return;
        }
        // v2.33.5: `?setup=` picks the 機器人 tab's set-up; such a page is rendered in memory (the file keeps the default one).
        const setupQ = url.searchParams.get('setup');
        if (setupQ) {
          const { db, sim } = openReportDb(p);
          try {
            const data = buildReportData({ db, sim, livePath: p.live, simPath: p.sim, runId: p.runId, setup: setupQ });
            sendPage(req, res, renderReportHtml(data, undefined, paths));
          } finally {
            db.close();
          }
          return;
        }
        writeReport(paths);
        rel = '/' + p.out.slice(root.length + 1);
      }
      const file = normalize(join(root, rel));
      if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) {
        res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
        return;
      }
      if (extname(file) === '.html') return sendPage(req, res, readFileSync(file));
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(readFileSync(file));
    } catch (e) {
      console.error(e);
      res.writeHead(500, { 'content-type': 'text/plain' }).end(String(e));
    }
  });
  server.on('close', () => run.child?.kill());
  server.listen(port, host, () => {
    if (o.quiet) return;
    const addr = server.address();
    const actual = typeof addr === 'object' && addr ? addr.port : port;
    console.log(`serving ${root} on ${host}:${actual} (regenerated on every request of /; ${pollMs > 0 ? `page polls /version every ${pollMs} ms` : 'auto-update off'}):`);
    for (const u of lanUrls(host, actual)) console.log(`  ${u}`);
    console.log(auth ? `  身份驗證：已開啟（帳號 ${auth.user}）` : '  身份驗證：關閉');
    if (ALL.has(host)) console.log('  警告：所有介面都能連，含公網介面（若有）；報表含玩家暱稱');
    if (runEnabled && !LOCAL.has(host)) console.log('  警告：「跑模擬」按鈕已開啟，連得到的人都能在這台機器上啟動模擬');
    if (snapshotCmd) console.log(`  「更新真人資料」按鈕：${snapshotCmd}`);
  });
  return server;
}
