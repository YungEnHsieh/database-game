/**
 * docs/SPEC-embed-crazygames.md §3.4: with `externalLogin` false (embedded on CrazyGames) Account.init() leaves `providers`
 * empty even when /api/auth/providers offers two; on the official site it keeps them. `fetch`, `location` and `document`
 * are small fakes; no server, no DB.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Account } from '../src/account/model.js';
import { initPlatform } from '../src/platform.js';

const g = globalThis as Record<string, unknown>;
g.location = { search: '', href: 'https://typewizard.games/', pathname: '/', hash: '' };
g.document = { addEventListener: () => {}, visibilityState: 'visible' };

/** /api/auth/providers → two providers, enabled; /api/me → 401 (no session yet). Records the embed header of each call. */
const headers: (string | null)[] = [];
g.fetch = async (path: string, init: { headers?: Record<string, string> } = {}) => {
  headers.push(init.headers?.['x-tw-embed'] ?? null);
  if (path === '/api/auth/providers') return new Response(JSON.stringify({ enabled: true, providers: ['google', 'discord'] }), { status: 200 });
  return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 });
};

const storage = () => {
  let v: string | null = null;
  return { get: () => v, set: (x: string) => void (v = x) };
};

test('account: externalLogin false → no providers, the account system stays enabled', async () => {
  initPlatform({ search: '?embed=crazygames&ref=crazygames', framed: true, storage: storage(), replaceSearch: () => {} });
  headers.length = 0;
  const a = new Account();
  await a.init();
  assert.deepEqual(a.state.get().providers, []);
  assert.equal(a.state.get().enabled, true, 'guests are still created');
  assert.deepEqual(headers, ['crazygames', 'crazygames'], 'every /api call carries x-tw-embed');
});

test('account: the official site keeps the server’s providers', async () => {
  initPlatform({ search: '', framed: false, storage: storage(), replaceSearch: () => {} });
  headers.length = 0;
  const a = new Account();
  await a.init();
  assert.deepEqual(a.state.get().providers, ['google', 'discord']);
  assert.deepEqual(headers, [null, null]);
});
