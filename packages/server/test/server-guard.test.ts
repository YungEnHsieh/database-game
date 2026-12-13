/** docs/SPEC-server-guard.md §3.2: the global and per-IP caps on open /ws connections. Run with: npm test */
import './support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import type { S2C } from '@typewizard/shared';
import { loadAuthConfig } from '../src/auth/config.js';
import { createAuth } from '../src/auth/routes.js';
import { Matchmaker } from '../src/Matchmaker.js';
import { attachWebSocket, wsGuardCounts, wsLimits, WS_MAX_CONNS, type WsLimits } from '../src/ws.js';
import { words } from './support/duel.js';

/** A real server on a free port; the IP key is the `x-test-ip` header unless told otherwise. */
async function serve(
  limits: WsLimits,
  ipKey: (req: IncomingMessage) => string | null = (req) => (req.headers['x-test-ip'] as string | undefined) ?? null,
  alert: (text: string) => void = () => {},
) {
  const mm = new Matchmaker(words, { realtime: false });
  const server = createServer((_q, res) => res.writeHead(404).end());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const wss = attachWebSocket(server, mm, { resolveCookie: () => null, wsOriginOk: () => true, wsIpKey: ipKey }, undefined, limits, alert);
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;
  const sockets: WebSocket[] = [];
  /** Resolves once the socket is open and has either been refused (its error code + close code) or answered a ping. */
  const connect = async (headers: Record<string, string> = {}): Promise<{ ws: WebSocket; error?: string; code?: number }> => {
    const ws = new WebSocket(url, { headers });
    sockets.push(ws);
    const got: S2C[] = [];
    ws.on('message', (d) => got.push(JSON.parse(String(d)) as S2C));
    const closed = new Promise<number>((r) => ws.once('close', (code) => r(code)));
    await new Promise((r, j) => (ws.once('open', r), ws.once('error', j)));
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ t: 'ping', n: 1 }));
    const pong = (async () => {
      for (let i = 0; i < 500 && !got.some((m) => m.t === 'pong'); i++) await new Promise((r) => setTimeout(r, 5));
    })();
    const first = await Promise.race([closed.then((c) => ({ c })), pong.then(() => null)]);
    if (first) {
      const err = got.find((m) => m.t === 'error');
      return { ws, error: err?.t === 'error' ? err.code : undefined, code: first.c };
    }
    assert(got.some((m) => m.t === 'pong'), 'an admitted connection answers ping');
    return { ws };
  };
  const close = async (ws: WebSocket) => {
    if (ws.readyState === ws.CLOSED) return;
    await new Promise<void>((r) => (ws.once('close', () => r()), ws.close()));
  };
  /** The server sees a close a moment after the client does. */
  const settle = async (open: number) => {
    for (let i = 0; i < 400 && wsGuardCounts(wss).open !== open; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(wsGuardCounts(wss).open, open, `server counts ${open} open`);
  };
  const stop = () => {
    for (const s of sockets) s.terminate();
    wss.close();
    server.close();
  };
  return { wss, connect, close, settle, stop };
}

test('server-guard: wsLimits reads WS_MAX_CONNS / WS_MAX_CONNS_PER_IP (per-IP default = 25 % of global, rounded down)', () => {
  assert.deepEqual(wsLimits({}), { total: WS_MAX_CONNS, perIp: Math.floor(WS_MAX_CONNS * 0.25), warn: Math.floor(WS_MAX_CONNS * 0.75) });
  assert.deepEqual(wsLimits({ WS_MAX_CONNS: '1000' }), { total: 1000, perIp: 250, warn: 750 });
  assert.deepEqual(wsLimits({ WS_MAX_CONNS: '10', WS_MAX_CONNS_PER_IP: '2' }), { total: 10, perIp: 2, warn: 7 });
  assert.deepEqual(wsLimits({ WS_MAX_CONNS: '0' }), { total: 0, perIp: 0, warn: 0 }, '0 = no cap, and no per-IP cap derived from it');
  assert.deepEqual(wsLimits({ WS_MAX_CONNS: '0', WS_MAX_CONNS_PER_IP: '5' }), { total: 0, perIp: 5, warn: 0 });
  assert.deepEqual(wsLimits({ WS_MAX_CONNS: 'lots', WS_MAX_CONNS_PER_IP: '-1' }), { total: WS_MAX_CONNS, perIp: Math.floor(WS_MAX_CONNS * 0.25), warn: Math.floor(WS_MAX_CONNS * 0.75) }, 'invalid = default');
});

test('server-guard: global cap 3 — the 4th gets error server_full + 1013; after one closes a new one gets in', async () => {
  const s = await serve({ total: 3, perIp: 0 });
  try {
    const a = await s.connect();
    await s.connect();
    await s.connect();
    const d = await s.connect();
    assert.equal(d.error, 'server_full');
    assert.equal(d.code, 1013);
    await s.settle(3);
    await s.close(a.ws);
    await s.settle(2);
    const e = await s.connect();
    assert.equal(e.error, undefined, 'a slot freed: admitted');
    await s.settle(3);
  } finally {
    s.stop();
  }
});

test('server-guard: per-IP cap 2 (global 10) — the 3rd from one IP gets network_full; another IP still gets in', async () => {
  const s = await serve({ total: 10, perIp: 2, warn: 7 });
  try {
    const A = { 'x-test-ip': 'a' };
    await s.connect(A);
    await s.connect(A);
    const third = await s.connect(A);
    assert.equal(third.error, 'network_full');
    assert.equal(third.code, 1013);
    const other = await s.connect({ 'x-test-ip': 'b' });
    assert.equal(other.error, undefined, 'another IP is admitted');
    const noIp = await s.connect();
    assert.equal(noIp.error, undefined, 'no IP: only the global cap counts');
    await s.settle(4);
    assert.equal(wsGuardCounts(s.wss).ips, 2);
  } finally {
    s.stop();
  }
});

test('server-guard: the global cap is checked before the per-IP one', async () => {
  const s = await serve({ total: 2, perIp: 2 });
  try {
    const A = { 'x-test-ip': 'a' };
    await s.connect(A);
    await s.connect(A);
    assert.equal((await s.connect(A)).error, 'server_full');
  } finally {
    s.stop();
  }
});

test('server-guard: the real IP key — ip_hash of the X-Forwarded-For client with TRUST_PROXY=1', async () => {
  const config = loadAuthConfig({ AUTH_SECRET: 'cd'.repeat(32), TRUST_PROXY: '1' }, 0, false);
  const auth = createAuth(null, { config, timers: false });
  const s = await serve({ total: 10, perIp: 1 }, (req) => auth.wsIpKey(req));
  try {
    assert.equal((await s.connect({ 'x-forwarded-for': '203.0.113.7' })).error, undefined);
    assert.equal((await s.connect({ 'x-forwarded-for': '203.0.113.7' })).error, 'network_full');
    assert.equal((await s.connect({ 'x-forwarded-for': '198.51.100.9' })).error, undefined, 'another client IP');
  } finally {
    s.stop();
  }
});

test('server-guard: both caps 0 — no limit', async () => {
  const s = await serve({ total: 0, perIp: 0, warn: 0 });
  try {
    for (let i = 0; i < 12; i++) assert.equal((await s.connect({ 'x-test-ip': 'a' })).error, undefined);
    await s.settle(12);
  } finally {
    s.stop();
  }
});

test('server-guard: refused connections hold no slot; a thousand opens and closes count back to zero', async () => {
  const s = await serve({ total: 4, perIp: 2 });
  try {
    for (let round = 0; round < 250; round++) {
      const ip = { 'x-test-ip': `ip${round % 3}` };
      const a = await s.connect(ip);
      const b = await s.connect(ip);
      assert.equal((await s.connect(ip)).error, 'network_full');
      const c = await s.connect({ 'x-test-ip': 'other' });
      assert.equal(c.error, undefined, 'the refused one held no slot');
      a.ws.terminate(); // no close handshake: the slot comes back all the same
      await s.close(b.ws);
      await s.close(c.ws);
      await s.settle(0);
    }
    assert.deepEqual(wsGuardCounts(s.wss), { open: 0, ips: 0 });
  } finally {
    s.stop();
  }
});

test('server-guard: alert level — one alert when the open connections reach it, then quiet (throttled); none below it or when off', async () => {
  const alerts: string[] = [];
  const s = await serve({ total: 5, perIp: 0, warn: 2 }, undefined, (t) => alerts.push(t));
  try {
    const a = await s.connect();
    assert.equal(alerts.length, 0, 'below the level: nothing');
    await s.connect();
    assert.equal(alerts.length, 1, 'reached: one alert');
    assert.match(alerts[0]!, /2.*2.*5/s, 'names the count, the level and the cap');
    await s.connect();
    await s.close(a.ws);
    await s.settle(2);
    await s.connect();
    assert.equal(alerts.length, 1, 'still above / back above within the quiet period: no second alert');
  } finally {
    s.stop();
  }
  const off = await serve({ total: 5, perIp: 0 }, undefined, (t) => alerts.push(t));
  try {
    await off.connect();
    await off.connect();
    assert.equal(alerts.length, 1, 'no alert level: nothing');
  } finally {
    off.stop();
  }
});

test('server-guard: discordAlert posts once, never throws on failure, and is silent without a URL', async () => {
  const { discordAlert } = await import('../src/alert.js');
  const calls: { url: string; body: string }[] = [];
  const ok = (async (url: string, init: RequestInit) => (calls.push({ url, body: String(init.body) }), new Response(null, { status: 204 }))) as unknown as typeof fetch;
  discordAlert('http://hook.test/x', ok)('hello');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0]!.body), { content: 'hello', allowed_mentions: { parse: [] } });
  discordAlert('http://hook.test/x', (async () => Promise.reject(new Error('down'))) as unknown as typeof fetch)('x');
  discordAlert(undefined, ok)('x');
  discordAlert('  ', ok)('x');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.length, 1, 'a failing webhook does not throw; no URL sends nothing');
});
