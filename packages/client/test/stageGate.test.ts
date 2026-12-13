/**
 * docs/SPEC-asset-tiers.md §1.4 (changed 2026-11-22): nothing that puts this client into a match is sent before its stage is
 * ready — the queue join (cancel while waiting sends nothing; a weapon change rides on the join), a room's 準備 and the
 * host's Start. Once the stage is ready, they go at once. No socket, no scene: `net` is stubbed, the stage is resolved by hand.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

const g = globalThis as Record<string, unknown>;
g.location ??= { protocol: 'http:', host: 'localhost', search: '', pathname: '/', href: 'http://localhost/', hash: '' };
g.__APP_VERSION__ ??= 'test';
g.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
// phone/mode.ts (the join carries phone mode, docs/SPEC-mobile-playable.md §1.8): a desktop
g.matchMedia ??= () => ({ matches: false, addEventListener: () => {} });
g.document ??= { documentElement: { toggleAttribute: () => {} }, querySelector: () => null };

const { GameClient } = await import('../src/client.js');

const tick = () => new Promise((r) => setTimeout(r, 0));

function make() {
  const c = new GameClient({ prepareBattle() {}, dropBattle() {} } as never, false);
  const sent: Record<string, unknown>[] = [];
  const net = c.net as unknown as { whenOpen: () => Promise<void>; send: (m: Record<string, unknown>) => void };
  net.whenOpen = async () => {};
  net.send = (m) => void sent.push(m);
  const stageReady = () => (c as unknown as { readyResolve: () => void }).readyResolve();
  return { c, sent, stageReady };
}

test('stage gate: the join waits for the stage; the lobby shows the search at once; the weapon picked meanwhile rides on it', async () => {
  const { c, sent, stageReady } = make();
  void c.join('me', 'duel', 'wand');
  assert.equal(c.session.get().phase, 'queue');
  await tick();
  assert.deepEqual(sent, []);
  c.queueWeapon('fire');
  stageReady();
  await tick();
  await tick();
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.t, 'join');
  assert.equal(sent[0]!.weapon, 'fire');
});

test('stage gate: cancel while waiting sends nothing, and no join follows', async () => {
  const { c, sent, stageReady } = make();
  void c.join('me', 'duel', 'wand');
  await tick();
  c.cancel();
  assert.equal(c.session.get().phase, 'idle');
  stageReady();
  await tick();
  await tick();
  assert.deepEqual(sent, []);
});

test('stage gate: a stage already ready adds no wait; room 準備 and Start wait for the stage', async () => {
  const { c, sent, stageReady } = make();
  c.lobbyRoom.set({ code: 'ABCDE' } as never);
  c.setRoomReady(true);
  c.startRoom();
  await tick();
  assert.deepEqual(sent, []);
  stageReady();
  await tick();
  await tick();
  assert.deepEqual(sent.map((m) => m.t).sort(), ['roomReady', 'startRoom']);
  sent.length = 0;
  c.lobbyRoom.set(null);
  void c.join('me', 'duel', 'wand');
  await tick();
  await tick();
  assert.equal(sent[0]?.t, 'join');
});
