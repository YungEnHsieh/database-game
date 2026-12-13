/**
 * docs/SPEC-mail-ops.md tests: the HTTP harness of test/mail.test.ts (cookie jar, fake Google sign-in, ADMIN_USER_IDS added at runtime)
 * plus the /ws endpoint (the `mail` push) and a seeded match for reports. In-memory databases and FakeProviders only.
 */
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { WebSocket } from 'ws';
import type { S2C } from '@typewizard/shared';
import { openDb } from '../../src/db/open.js';
import { loadAuthConfig, type AuthConfig, type ProviderId } from '../../src/auth/config.js';
import { FakeProvider, type Profile } from '../../src/auth/providers.js';
import { createAuth, type Auth } from '../../src/auth/routes.js';
import { Matchmaker } from '../../src/Matchmaker.js';
import { attachWebSocket } from '../../src/ws.js';
import { words } from './duel.js';

export class Jar {
  readonly cookies = new Map<string, string>();
  header(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  store(res: Response): void {
    for (const c of res.headers.getSetCookie()) {
      const [kv, ...attrs] = c.split(';').map((s) => s.trim());
      const i = kv!.indexOf('=');
      const maxAge = attrs.find((a) => a.toLowerCase().startsWith('max-age='));
      if (maxAge && Number(maxAge.split('=')[1]) <= 0) this.cookies.delete(kv!.slice(0, i));
      else this.cookies.set(kv!.slice(0, i), kv!.slice(i + 1));
    }
  }
}

const profile = (pid: string, name: string): Profile => ({ providerUserId: pid, email: `${pid}@example.com`, emailVerified: true, displayName: name, avatarUrl: null });
const NAMES = ['wen', 'bob', 'gina', 'otto', 'pia', 'quin', 'rho', 'sam'];
const PROFILES: Record<string, Profile> = Object.fromEntries(NAMES.map((n) => [n, profile(`g-${n}`, n)]));

export interface Harness {
  db: DatabaseSync;
  auth: Auth;
  base: string;
  clock: { now: number };
  config: AuthConfig;
  req(jar: Jar | null, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }>;
  /** An open /ws connection with `jar`'s session; `mails()` = how many `{ t: 'mail' }` it got so far. */
  socket(jar: Jar): Promise<{ mails(): number; close(): void }>;
  close(): Promise<void>;
}

export async function harness(): Promise<Harness> {
  const db = openDb(':memory:');
  const clock = { now: Date.UTC(2026, 10, 14, 12) };
  let auth!: Auth;
  const server: Server = createServer((req, res) => {
    if (!auth.handleApi(req, res)) res.writeHead(404).end('static');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config: AuthConfig = { ...loadAuthConfig({ BASE_URL: base, AUTH_SECRET: 'ab'.repeat(32) }), credentials: {} };
  const fakes = new Map<ProviderId, FakeProvider>([['google', new FakeProvider('google', PROFILES)]]);
  auth = createAuth(db, { config, providers: fakes, now: () => clock.now, timers: false, limits: { auth: 1e4, handle: 1e4, api: 1e4, mail: 1e4, wordlist: 1e4, ws: 1e4 } });
  const mm = new Matchmaker(words, { realtime: false });
  const wss = attachWebSocket(server, mm, auth);
  const sockets: WebSocket[] = [];
  return {
    db,
    auth,
    base,
    clock,
    config,
    async req(jar, method, path, body) {
      const headers: Record<string, string> = { origin: base, 'user-agent': 'mail-ops-test/1.0' };
      if (jar?.cookies.size) headers.cookie = jar.header();
      if (body !== undefined) headers['content-type'] = 'application/json';
      const res = await fetch(base + path, { method, headers, redirect: 'manual', body: body === undefined ? undefined : JSON.stringify(body) });
      jar?.store(res);
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    },
    async socket(jar) {
      const ws = new WebSocket(base.replace('http', 'ws') + '/ws', { headers: { cookie: jar.header(), origin: base } });
      sockets.push(ws);
      let n = 0;
      ws.on('message', (d) => {
        if ((JSON.parse(String(d)) as S2C).t === 'mail') n++;
      });
      await new Promise((r, j) => (ws.once('open', r), ws.once('error', j)));
      return { mails: () => n, close: () => ws.close() };
    },
    async close() {
      for (const ws of sockets) ws.terminate();
      mm.closeAll();
      wss.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      db.close();
    },
  };
}

export const me = async (h: Harness, j: Jar) => (await h.req(j, 'GET', '/api/me')).body;

export async function guest(h: Harness): Promise<Jar> {
  const j = new Jar();
  assert((await h.req(j, 'POST', '/api/auth/guest')).status === 200, 'guest created');
  return j;
}

/** A full account via the fake Google provider; `admin` adds its id to ADMIN_USER_IDS. */
export async function fullVia(h: Harness, code: string, handle: string, admin = false): Promise<Jar> {
  const j = new Jar();
  const s = await fetch(`${h.base}/api/auth/login/google`, { redirect: 'manual' });
  j.store(s);
  const state = new URL(s.headers.get('location')!).searchParams.get('state')!;
  const cb = await fetch(`${h.base}/api/auth/callback/google?code=${code}&state=${state}`, { redirect: 'manual', headers: { cookie: j.header() } });
  j.store(cb);
  assert(cb.status === 302, `callback ${code}: 302`);
  assert((await h.req(j, 'POST', '/api/me/handle', { handle })).status === 200, `handle ${handle}`);
  if (admin) h.config.adminUserIds.add((await me(h, j)).user.id as number);
  return j;
}

/** A finished match straight into the database: `seats` in order (a null user = a bot, or a human without an account when `human`). */
export function seedMatch(db: DatabaseSync, id: string, seats: { pid: string; nick: string; userId?: number | null; human?: boolean }[], startedAt = '2026-11-14T11:00:00.000Z'): void {
  const humans = seats.filter((s) => s.human !== false).length;
  db.prepare(
    `INSERT INTO matches (id, schema, version, room_id, mode, started_at, ended_at, duration_ms, end_reason, islands, island_names, humans, bots, hp_timeline)
     VALUES (?, 2, 'test', ?, 'duel', ?, ?, 60000, 'hp', 2, '[]', ?, ?, '[]')`,
  ).run(id, id, startedAt, startedAt, humans, seats.length - humans);
  const ins = db.prepare(
    `INSERT INTO match_players (match_id, pid, seat, user_id, nick, human, bot_profile, bot_wpm, weapon, result, final_hp, kills, deaths, joined_at_ms, left_early,
       keystrokes, shots, hits, dmg_dealt, dmg_taken, teleports, summary)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'wand', 'loss', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, '{}')`,
  );
  seats.forEach((s, i) => {
    const human = s.human !== false;
    ins.run(id, s.pid, i, s.userId ?? null, s.nick, human ? 1 : 0, human ? null : 'human', human ? null : 45);
  });
}

/** Lets pending socket messages arrive. */
export const settle = () => new Promise((r) => setTimeout(r, 50));
