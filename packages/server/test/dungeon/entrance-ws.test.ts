/**
 * docs/SPEC-pve-entrance.md §4.1 1, 2, 5, 6, 8, 9 (appendix 情境與訊息): the player path on /ws — a server without a run
 * directory (docs/SPEC-pve-launch.md §1: one without its account database), the enter checks in
 * their order, unlock, one live thing per account (runs and public matches), the old tab, cheats ignored, the drain, two
 * enters racing. A loopback /ws server, the run directory on a fake clock. Run with: npm test
 */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { S2C } from '@typewizard/shared';
import { quickStage, quietStage, wsHarness, type Dg } from './entrance-support.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const enter = (stage = 'woods-1', weapon = 'wand') => ({ t: 'dungeon', op: 'enter', stage, weapon });
const welcomes = (got: S2C[]) => got.filter((m) => m.t === 'dgWelcome') as Dg<'dgWelcome'>[];

test('docs/SPEC-pve-launch.md §1: no run directory (a server without its account database) — enter and abandon answer dungeon_off, nothing starts (the dev flag does not open it)', async () => {
  const s = await wsHarness({ open: false, dev: true });
  try {
    const { cookie } = s.account();
    const c = await s.connect(cookie);
    c.send(enter());
    c.send({ t: 'dungeon', op: 'abandon' });
    await c.sync();
    assert.deepEqual(c.errors(), ['dungeon_off', 'dungeon_off']);
    assert.equal(welcomes(c.got).length, 0);
  } finally {
    s.close();
  }
});

test('§4.1 2: no session, a handle missing, a closed / unknown stage, a weapon not owned — each its error, no run; a newcomer enters', async () => {
  const s = await wsHarness();
  try {
    const anon = await s.connect();
    anon.send(enter());
    await anon.sync();
    assert.deepEqual(anon.errors(), ['dungeon_no_session']);
    const noHandle = await s.connect(s.account({ kind: 'full', handle: null }).cookie);
    noHandle.send(enter());
    await noHandle.sync();
    assert.deepEqual(noHandle.errors(), ['handle_required']);
    // docs/SPEC-no-newcomer-gates.md §1.4, §3 3: an account still in its newcomer matches is not refused
    const newbie = await s.connect(s.account({ rated: 0 }).cookie);
    newbie.send(enter());
    await newbie.sync();
    assert.deepEqual(newbie.errors(), []);
    assert.deepEqual(welcomes(newbie.got).map((w) => w.run), [{ resumed: false }], 'a newcomer enters like anyone');
    const ok = s.account({ weapons: ['wand'] });
    const c = await s.connect(ok.cookie);
    for (const st of ['woods-9', 'WOODS-1', '', 7]) c.send(enter(st as string));
    c.send(enter('woods-1', 'fire'));
    await c.sync();
    assert.deepEqual(c.errors(), ['dungeon_locked', 'dungeon_locked', 'dungeon_locked', 'dungeon_locked', 'weapon_locked']);
    assert.equal((c.got.find((m) => m.t === 'error' && m.code === 'weapon_locked') as { weapon?: string }).weapon, 'fire', 'weapon_locked names the weapon');
    // an unknown weapon id reads as the wand (owned): accepted
    c.send(enter('woods-1', 'banana'));
    await c.sync();
    const w = welcomes(c.got);
    assert.equal(w.length, 1);
    assert.deepEqual(w[0]!.run, { resumed: false });
    assert.equal(w[0]!.state.wizard.weapon, 'wand');
    assert.equal(w[0]!.state.phase, 'countdown');
    for (const x of [anon, noHandle]) assert.equal(welcomes(x.got).length, 0);
    assert.equal(s.runs.liveRuns().length, 2, "the newcomer's run and this one");
  } finally {
    s.close();
  }
});

test('§4.1 5: the second stage stays locked until the first is cleared (a made-up chapter of two)', async () => {
  const s = await wsHarness({
    stages: { 'woods-1': quickStage(1), 'test-2': quickStage(1, 'test-2') },
    chapters: { test: { nodes: [{ stage: 'woods-1' }, { stage: 'test-2' }] } },
    rewards: { 'woods-1': { repeatXp: 60, repeatCoins: 8, firstXp: 300, firstCoins: 100 }, 'test-2': { repeatXp: 75, repeatCoins: 12, firstXp: 300, firstCoins: 100 } },
  });
  try {
    const a = s.account();
    const c = await s.connect(a.cookie);
    c.send(enter('test-2'));
    await c.sync();
    assert.deepEqual(c.errors(), ['dungeon_locked'], 'stage 2 before stage 1 is cleared');
    c.send(enter('woods-1'));
    await c.sync();
    const run = s.runs.liveOf(a.id.userId)!;
    s.until(() => !run.live, 60_000, 'stage 1 cleared', run);
    await c.sync();
    assert.equal((c.all('dgEnd').at(-1) as Dg<'dgEnd'>).result, 'cleared');
    c.send(enter('test-2'));
    await c.sync();
    assert.deepEqual(c.errors(), ['dungeon_locked'], 'no new error');
    assert.equal(s.runs.liveStage(a.id.userId), 'test-2', 'stage 2 entered');
    // the first stays open for ever
    const run2 = s.runs.liveOf(a.id.userId)!;
    s.until(() => !run2.live, 60_000, 'stage 2 cleared', run2);
    c.send(enter('woods-1'));
    await c.sync();
    assert.equal(s.runs.liveStage(a.id.userId), 'woods-1');
  } finally {
    s.close();
  }
});

test('§4.1 6: one live run per account — another tab connecting changes nothing; its join / enter / resume take the run back', async () => {
  const s = await wsHarness({ stages: { 'woods-1': quietStage() } });
  try {
    const a = s.account();
    const c1 = await s.connect(a.cookie);
    c1.send(enter());
    await c1.sync();
    const run = s.runs.liveOf(a.id.userId)!;
    assert.ok(run);
    s.step(4000); // through the countdown
    // another tab only connects: nothing for it, the first plays on
    const c2 = await s.connect(a.cookie);
    await c2.sync();
    assert.equal(welcomes(c2.got).length, 0, 'connecting does not take a run another connection holds');
    assert.equal(run.holder !== null, true);
    c1.send({ t: 'input', text: 'abc' });
    await c1.sync();
    assert.equal(run.room.wizard.input, 'abc', 'the first tab still types into it');
    // its join: the first hears joined_elsewhere, the second gets the run (resumed); no ticket, no queued
    c2.send({ t: 'join', mode: 'duel', weapon: 'wand' });
    await c2.sync();
    await c1.sync();
    assert.deepEqual(c1.errors(), ['joined_elsewhere']);
    const w2 = welcomes(c2.got);
    assert.equal(w2.length, 1);
    assert.deepEqual(w2[0]!.run, { resumed: true });
    assert.equal(w2[0]!.state.phase, 'playing');
    assert.ok(!c2.got.some((m) => m.t === 'queued'), 'no queued');
    assert.equal(s.mm.queueLength('duel'), 0, 'no ticket');
    assert.equal(s.runs.liveRuns().length, 1, 'no new run');
    // the old tab: no longer reaches the run (input / submit go nowhere); abandon answers no_seat
    c2.send({ t: 'input', text: 'mine' });
    await c2.sync();
    c1.send({ t: 'input', text: 'zzz' });
    c1.send({ t: 'submit', text: 'zzz' });
    c1.send({ t: 'dungeon', op: 'abandon' });
    await c1.sync();
    assert.equal(run.room.wizard.input, 'mine', 'the old tab’s input does not reach it');
    assert.equal(run.room.submits, 0, 'nor its submit');
    assert.deepEqual(c1.errors(), ['joined_elsewhere', 'no_seat']);
    assert.ok(run.live, 'the old tab’s abandon did not end it');
    // the old tab's enter takes it back (the second hears joined_elsewhere)
    c1.send(enter('woods-1', 'wand'));
    await c1.sync();
    await c2.sync();
    assert.deepEqual(c2.errors(), ['joined_elsewhere']);
    assert.deepEqual(welcomes(c1.got).at(-1)!.run, { resumed: true });
    assert.equal(s.runs.liveRuns().length, 1);
    // the holder's own enter / join again: its state again, nobody else hears anything
    c1.send(enter());
    await c1.sync();
    assert.equal(welcomes(c1.got).length, 3, 'new, taken back, again');
    assert.deepEqual(welcomes(c1.got).at(-1)!.run, { resumed: true });
    // resume from the holder: no message; from the other tab: taken over
    const n = c1.got.length;
    c1.send({ t: 'resume' });
    await c1.sync();
    assert.deepEqual(c1.got.slice(n).map((m) => m.t), ['pong'], 'resume while holding it: nothing');
    c2.send({ t: 'resume' });
    await c2.sync();
    await c1.sync();
    assert.equal(c1.errors().at(-1), 'joined_elsewhere');
    assert.deepEqual(welcomes(c2.got).at(-1)!.run, { resumed: true });
    // the holder goes; a new connection is taken back at once
    await c2.close();
    assert.equal(run.holder, null, 'let go on close');
    const c3 = await s.connect(a.cookie);
    await c3.sync();
    assert.deepEqual(welcomes(c3.got).map((w) => w.run), [{ resumed: true }], 'a run nobody holds: taken back on connect');
    // only the account's own runs: another account connecting gets nothing
    const b = await s.connect(s.account().cookie);
    await b.sync();
    assert.equal(welcomes(b.got).length, 0);
    // abandon from the holder: dgEnd abandoned (no award: the test's sink wrote it — it is there)
    c3.send({ t: 'dungeon', op: 'abandon' });
    await c3.sync();
    const end = c3.all('dgEnd').at(-1) as Dg<'dgEnd'>;
    assert.equal(end.result, 'abandoned');
    assert.equal(end.award!.xp.total + end.award!.coins.total, 0);
    assert.equal(s.runs.liveOf(a.id.userId), null);
    // resume with nothing: no_seat
    c3.send({ t: 'resume' });
    await c3.sync();
    assert.deepEqual(c3.errors(), ['no_seat']);
  } finally {
    s.close();
  }
});

test('§4.1 6: enter from another tab cancels that account’s queue tickets; enter during a live public match goes back to the match', async () => {
  const s = await wsHarness();
  try {
    const a = s.account();
    const q = await s.connect(a.cookie);
    q.send({ t: 'join', mode: 'duel', weapon: 'wand', humansOnly: true });
    await q.sync();
    assert.equal(s.mm.queueLength('duel'), 1);
    const c = await s.connect(a.cookie);
    c.send(enter());
    await c.sync();
    await q.sync();
    assert.deepEqual(q.errors(), ['joined_elsewhere'], 'the queued tab is told');
    assert.equal(s.mm.queueLength('duel'), 0, 'its ticket is gone');
    assert.equal(welcomes(c.got).length, 1);
    c.send({ t: 'dungeon', op: 'abandon' });
    await c.sync();

    // a newcomer's duel is seated at once (a fill bot): a live public match
    const m = s.account({ rated: 0 });
    const p = await s.connect(m.cookie);
    p.send({ t: 'join', mode: 'duel', weapon: 'wand' });
    await p.sync();
    assert.ok(p.got.some((x) => x.t === 'welcome'), 'seated');
    const room = s.mm.liveMatches()[0]!;
    // the same tab: the match's welcome again, no run
    p.send(enter());
    await p.sync();
    assert.equal(p.got.filter((x) => x.t === 'welcome').length, 2);
    // another tab: it takes the match (the first hears joined_elsewhere), the match goes on
    const p2 = await s.connect(m.cookie);
    p2.send(enter());
    await p2.sync();
    await p.sync();
    assert.deepEqual(p.errors(), ['joined_elsewhere']);
    assert.ok(p2.got.some((x) => x.t === 'welcome'), 'back to the match');
    assert.equal(welcomes(p2.got).length + welcomes(p.got).length, 0, 'no run');
    assert.equal(s.runs.liveOf(m.id.userId), null);
    assert.ok(!room.closed && room.phase !== 'ended', 'the match is untouched');
    assert.deepEqual(p2.errors(), [], 'not refused as a newcomer: the match came first');
  } finally {
    s.close();
  }
});

test('§4.1 6: two enters racing from two connections make one run', async () => {
  const s = await wsHarness();
  try {
    const a = s.account();
    const c1 = await s.connect(a.cookie);
    const c2 = await s.connect(a.cookie);
    c1.send(enter());
    c2.send(enter());
    await c1.sync();
    await c2.sync();
    await c1.sync();
    assert.equal(s.runs.liveRuns().length, 1, 'one run');
    const all = [...welcomes(c1.got), ...welcomes(c2.got)].map((w) => w.run!.resumed).sort();
    assert.deepEqual(all, [false, true], 'one new, one taken back');
    assert.equal(c1.errors().length + c2.errors().length, 1, 'the one that lost it hears joined_elsewhere');
    assert.equal(s.count('SELECT COUNT(*) n FROM dungeon_runs'), 0);
  } finally {
    s.close();
  }
});

test('§4.1 8, decisions 2–3: a player run ignores the cheat and the dev leave; the match leave never touches it; a room or dev start lets go of it', async () => {
  for (const dev of [false, true]) {
    const s = await wsHarness({ dev });
    try {
      const a = s.account();
      const c = await s.connect(a.cookie);
      c.send(enter());
      await c.sync();
      const run = s.runs.liveOf(a.id.userId)!;
      s.step(4000);
      const { hp, rage } = run.room.wizard;
      c.send({ t: 'dungeon', op: 'set', hp: 1, rage: 100 });
      c.send({ t: 'dungeon', op: 'leave' });
      c.send({ t: 'leave' });
      await c.sync();
      assert.deepEqual([run.room.wizard.hp, run.room.wizard.rage], [hp, rage], `cheat had no effect (DUNGEON=${dev ? 1 : 0})`);
      assert.deepEqual(c.errors(), dev ? [] : ['dungeon_off', 'dungeon_off'], dev ? 'ignored, no answer' : 'the dev path is off');
      assert.ok(run.live && run.holder !== null, 'still running, still held');
      if (dev) {
        // decision 2: a dev start from the holder lets go of the run (it plays on, not given up)
        c.send({ t: 'dungeon', op: 'start', stage: 'woods-1', weapon: 'wand' });
        await c.sync();
        assert.ok(run.live && run.holder === null, 'let go, still live');
        assert.equal(welcomes(c.got).at(-1)!.run, undefined, 'the dev run’s welcome has no run');
        // input goes to the dev run now, not the player run
        c.send({ t: 'dungeon', op: 'leave' });
        c.send(enter());
        await c.sync();
        assert.deepEqual(welcomes(c.got).at(-1)!.run, { resumed: true }, 'enter takes the player run back');
      } else {
        c.send({ t: 'createRoom', weapon: 'wand' });
        await c.sync();
        assert.ok(run.live && run.holder === null, 'a private room lets go of it');
      }
    } finally {
      s.close();
    }
  }
});

test('§4.1 9: draining — enter refused with draining, but a live run is still taken back first', async () => {
  const s = await wsHarness();
  try {
    const a = s.account();
    const c = await s.connect(a.cookie);
    c.send(enter());
    await c.sync();
    s.runs.drain();
    const c2 = await s.connect(a.cookie);
    c2.send(enter());
    await c2.sync();
    assert.deepEqual(welcomes(c2.got).map((w) => w.run), [{ resumed: true }], 'taken back while draining');
    const b = await s.connect(s.account().cookie);
    b.send(enter());
    await b.sync();
    assert.deepEqual(b.errors(), ['draining']);
    const newbie = await s.connect(s.account({ rated: 0 }).cookie);
    newbie.send(enter('nope'));
    await newbie.sync();
    assert.deepEqual(newbie.errors(), ['draining'], 'draining is checked before the stage check');
    await sleep(0);
  } finally {
    s.close();
  }
});
