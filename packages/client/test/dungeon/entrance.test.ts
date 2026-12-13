import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MONSTERS, NO_COSMETICS, STAGES, TELEPORT_DELAY_MS, type DungeonAward, type DungeonMonster, type DungeonS2C, type DungeonState, type MeDungeon } from '@typewizard/shared';
import { chapterPath, clearedStages, isChapterId, landingChapter, mapNodes, mapPathOf, runClock, stageAt, stageMonsters, stageNumber, stagePath } from '../../src/dungeon/chapterLayout.js';
import { GateLink } from '../../src/dungeon/gateLink.js';
import { DungeonModel, wpmText, type DgEnd, type DgIn } from '../../src/dungeon/model.js';
import { runCard } from '../../src/dungeon/runCard.js';
import { PROBE_MS, RunGate, type GateOut } from '../../src/dungeon/runGate.js';
import { parseLobbyMode } from '../../src/prefs.js';

/** docs/SPEC-pve-entrance.md (appendix 誰做什麼 → 客戶端): the lobby's mode, the chapter map, the run gate, the result card. */

// ---------------------------------------------------------------------------------------------------- the lobby's mode

test('lobby mode: tw.lobbyMode is read as one of three; without it the old tw.ranked decides', () => {
  assert.equal(parseLobbyMode('dungeon', null), 'dungeon');
  assert.equal(parseLobbyMode('ranked', '0'), 'ranked');
  assert.equal(parseLobbyMode('casual', '1'), 'casual', 'the new key wins over the old one');
  assert.equal(parseLobbyMode(null, '1'), 'ranked', 'an old browser that picked 排位賽');
  assert.equal(parseLobbyMode(null, '0'), 'casual');
  assert.equal(parseLobbyMode(null, null), 'casual');
  assert.equal(parseLobbyMode('ffa', '1'), 'ranked', 'an unknown value falls back to the old key');
});

// ---------------------------------------------------------------------------------------------------- the chapter map

const dungeon = (cleared: boolean, clears = cleared ? 1 : 0): MeDungeon => ({
  stages: {
    'woods-1': { clearedAt: cleared ? '2026-11-26T10:00:00.000Z' : null, clears, bestMs: cleared ? 61_234 : null },
    'woods-2': { clearedAt: null, clears: 0, bestMs: null },
    'woods-3': { clearedAt: null, clears: 0, bestMs: null },
  },
  live: null,
  grimoire: { known: 0, total: 1789, points: 0, full: 0 },
});

test('chapter map: seven nodes, the first open and the other six under fog to start with', () => {
  const nodes = mapNodes(dungeon(false), 'woods');
  assert.equal(nodes.length, 7);
  assert.deepEqual(
    nodes.map((n) => n.state),
    ['open', 'fog', 'fog', 'fog', 'fog', 'fog', 'fog'],
  );
  assert.deepEqual(
    nodes.map((n) => n.ring),
    ['outer', 'outer', 'outer', 'outer', 'outer', 'outer', 'centre'],
  );
  assert.equal(nodes[0]!.stage, 'woods-1');
  // every node has its own place on the island, inside the box
  const places = new Set(nodes.map((n) => `${n.x},${n.y}`));
  assert.equal(places.size, 7);
  for (const n of nodes) assert.ok(n.x > 0 && n.x < 100 && n.y > 0 && n.y < 100, `node ${n.index + 1} inside the box`);
});

test('chapter map: a cleared stage is lit; a node with no stage data is "soon" once the one before is cleared, never open', () => {
  const nodes = mapNodes(dungeon(true), 'woods');
  assert.equal(nodes[0]!.state, 'cleared');
  // docs/SPEC-pve-stage2.md §4: node 2 is woods-2, open once woods-1 is cleared
  assert.equal(nodes[1]!.state, 'open');
  // docs/SPEC-pve-stage3.md §6: node 3 is woods-3, open once woods-2 is cleared; node 4 has no data yet
  const won = (id: 'woods-2' | 'woods-3') => ({ [id]: { clearedAt: '2026-11-27T10:00:00.000Z', clears: 1, bestMs: 90_000 } });
  const all = mapNodes({ ...dungeon(true), stages: { ...dungeon(true).stages, ...won('woods-2'), ...won('woods-3') } }, 'woods');
  assert.equal(all[2]!.state, 'cleared');
  assert.equal(all[3]!.stage, null);
  // docs/SPEC-pve-coming-soon.md §1: its fog lifts ("coming soon"); the ones after it stay under fog
  assert.equal(all[3]!.state, 'soon');
  assert.deepEqual(all.slice(4).map((n) => n.state), ['fog', 'fog', 'fog']);
  assert.deepEqual(clearedStages(dungeon(true)), ['woods-1']);
  assert.deepEqual(clearedStages(dungeon(false)), []);
  assert.deepEqual(clearedStages(undefined), []);
});

test('chapters: the addresses (a map per chapter, a 備戰室 by chapter and number) and where /chapter lands', () => {
  assert.ok(isChapterId('woods'));
  assert.ok(!isChapterId('woods-1'));
  assert.ok(!isChapterId('toString'));
  assert.equal(chapterPath('woods'), '/chapter/woods');
  assert.equal(stagePath('woods-1'), '/chapter/woods/1');
  assert.equal(stagePath('nowhere'), '/chapter', 'a stage no chapter has: on to a map');
  assert.equal(mapPathOf('woods-1'), '/chapter/woods');
  assert.equal(mapPathOf(null), '/chapter');
  assert.equal(stageAt('woods', 1), 'woods-1');
  assert.equal(stageAt('woods', 2), 'woods-2');
  assert.equal(stageAt('woods', 3), 'woods-3');
  assert.equal(stagePath('woods-3'), '/chapter/woods/3');
  assert.equal(stageAt('woods', 4), null, 'a node with no stage data yet');
  assert.equal(stageAt('woods', 0), null);
  assert.equal(stageAt('woods', 8), null);
  assert.equal(stageAt('woods', 1.5), null);
  // /chapter: the chapter last looked at when it is open, else the furthest open one (one chapter: always it)
  assert.equal(landingChapter(dungeon(false), null), 'woods');
  assert.equal(landingChapter(dungeon(true), 'woods'), 'woods');
  assert.equal(landingChapter(undefined, 'nowhere'), 'woods', 'a remembered id that names no chapter');
});

test('備戰室: a stage number, its monsters (the waves, then what they summon), the time format', () => {
  assert.equal(stageNumber('woods-1'), 1);
  assert.equal(stageNumber('nowhere'), 0);
  assert.deepEqual(stageMonsters('woods-1'), ['mossling', 'stump']);
  assert.equal(STAGES['woods-1'].waves.length, 5);
  assert.equal(runClock(61_234), '1:01.2');
  assert.equal(runClock(5_000), '0:05.0');
});

// ---------------------------------------------------------------------------------------------------- the run gate

function state(over: Partial<DungeonState> = {}): DungeonState {
  return {
    stage: 'woods-1',
    phase: 'countdown',
    phaseEndsAt: 4000,
    now: 1000,
    wave: -1,
    waveEndsAt: 0,
    playStartedAt: 0,
    clearedAt: 0,
    circles: [
      { id: 0, x: 330, y: 350, name: 'amber', nextName: 'cedar', graceNames: [] },
      { id: 1, x: 1270, y: 350, name: 'river', nextName: 'flint', graceNames: [] },
      { id: 2, x: 800, y: 980, name: 'maple', nextName: 'raven', graceNames: [] },
    ],
    monsters: [],
    wizard: {
      nick: 'You',
      weapon: 'wand',
      level: 1,
      hp: 1500,
      hpMax: 1500,
      attack: 100,
      rage: 0,
      input: '',
      circleId: 2,
      teleportTo: null,
      teleportAt: 0,
      landedAt: 1000,
      shieldUntil: 0,
      shieldBroken: false,
      shieldCdUntil: 0,
      cosmetics: NO_COSMETICS,
    },
    bolts: [],
    scorches: [],
    vines: [],
    inscription: null,
    ...over,
  };
}

function monster(id: number, kind: DungeonMonster['kind'], from?: number): DungeonMonster {
  return {
    id,
    kind,
    x: 800,
    y: 100,
    move: { at: 0, speed: 0, path: [[800, 100]] },
    hp: MONSTERS[kind].hp,
    hpMax: MONSTERS[kind].hp,
    name: `m${id}`,
    graceNames: [],
    windup: null,
    ...(from !== undefined ? { from } : {}),
    frostStacks: 0,
    frozenUntil: 0,
    stunnedUntil: 0,
  };
}

const award = (over: Partial<DungeonAward> = {}): DungeonAward => ({
  wavesCleared: 5,
  firstClear: true,
  xp: { perWave: 8, waves: 0, clear: 0, firstClear: 300, total: 300 },
  coins: { clear: 0, firstClear: 100, total: 100 },
  xpBefore: 0,
  xpGain: 300,
  xpAfter: 300,
  levelBefore: 1,
  levelAfter: 2,
  coinsBefore: 20,
  coinGain: 100,
  coinsAfter: 120,
  ...over,
});

const end = (result: DgEnd['result'], extra: Partial<DgEnd> = {}): DgEnd => ({ t: 'dgEnd', result, ms: 90_000, wave: 4, submits: 40, misses: 4, chars: 300, wpm: 47.6, dmgTaken: 120, ...extra });

/** A gate on a fake transport: what it sent, a clock the test moves. */
function rig() {
  const sent: GateOut[] = [];
  let now = 1000;
  let up = true;
  const gate = new RunGate();
  gate.use({ send: (m) => sent.push(m), now: () => now, up: () => up, ready: () => Promise.resolve(true) });
  const settled: number[] = [];
  gate.onSettled = () => settled.push(now);
  return {
    gate,
    sent,
    settled,
    at: (t: number) => (now = t),
    setUp: (u: boolean) => (up = u),
  };
}

const welcome = (resumed: boolean, s: DungeonState = state()): DungeonS2C => ({ t: 'dgWelcome', state: s, run: { resumed } });

test('run gate: START → enter → welcome (new run) → the fight → dgEnd with award: the card is up, the award is the server’s', async () => {
  const r = rig();
  await r.gate.enter('woods-1', 'fire');
  assert.equal(r.gate.state.status, 'entering');
  assert.deepEqual(r.sent, [{ t: 'dungeon', op: 'enter', stage: 'woods-1', weapon: 'fire' }]);
  r.gate.receive(welcome(false), 1000);
  assert.equal(r.gate.state.status, 'live');
  assert.equal(r.gate.state.resumed, false);
  assert.equal(r.gate.state.seq, 1);
  r.gate.receive({ t: 'dgPhase', phase: 'playing', phaseEndsAt: 0 }, 4000);
  r.gate.receive({ t: 'dgPhase', phase: 'cleared', phaseEndsAt: 0 }, 90_000);
  assert.equal(r.gate.state.status, 'live');
  const e = end('cleared', { award: award() });
  r.gate.receive(e, 90_001);
  assert.equal(r.gate.state.status, 'ended');
  assert.equal(r.gate.state.end, e);
  assert.equal(r.settled.length, 1, '/api/me is read again');
  const card = runCard(r.gate.state.end!);
  assert.equal(card.title, 'cleared');
  assert.deepEqual(card.xp, { xpBefore: 0, xpGain: 300, xpAfter: 300, levelBefore: 1, levelAfter: 2 });
  assert.equal(card.coins, 100);
  assert.equal(card.firstClear, true);
  assert.equal(card.levelUp, true);
  // 回地圖
  r.gate.close();
  assert.equal(r.gate.state.status, 'none');
});

test('run gate: a dgEnd with no award (nothing was written) — the card has the numbers and nothing else', () => {
  const r = rig();
  r.gate.receive(welcome(false), 1000);
  r.gate.receive(end('failed'), 50_000);
  assert.equal(r.gate.state.status, 'ended');
  const card = runCard(r.gate.state.end!);
  assert.equal(card.title, 'failed');
  assert.equal(card.xp, null);
  assert.equal(card.coins, null);
  assert.equal(card.firstClear, false);
  assert.equal(card.levelUp, false);
  assert.equal(card.numbers!.ms, 90_000);
  assert.equal(card.numbers!.accuracy, 0.9);
  // docs/SPEC-pve-card-wpm.md: the server's dgEnd.wpm (300 letters in 90 s would read 40.0); null: —
  assert.equal(card.numbers!.wpm, 47.6);
  assert.equal(wpmText(card.numbers!.wpm), '47.6');
  assert.equal(wpmText(runCard(end('failed', { wpm: null })).numbers!.wpm), '—');
});

test('result card: only what award carries — its coin gain as sent, a repeat clear has no first-clear mark, aborted says 這場不計', () => {
  // the coin line is award.coinGain, even where the parts say otherwise (the client never adds them up)
  const repeat = runCard(end('cleared', { award: award({ firstClear: false, xp: { perWave: 8, waves: 40, clear: 20, firstClear: 0, total: 60 }, coins: { clear: 8, firstClear: 0, total: 8 }, xpGain: 60, xpBefore: 300, xpAfter: 360, levelBefore: 2, levelAfter: 2, coinGain: 7 }) }));
  assert.equal(repeat.coins, 7);
  assert.equal(repeat.firstClear, false);
  assert.equal(repeat.levelUp, false);
  assert.equal(repeat.xp!.xpGain, 60);
  const failed = runCard(end('failed', { award: award({ firstClear: false, xpGain: 16, coinGain: 0, levelAfter: 1 }) }));
  assert.equal(failed.title, 'failed');
  assert.equal(failed.xp!.xpGain, 16);
  assert.equal(failed.coins, 0);
  const aborted = runCard(end('aborted', { award: award({ firstClear: false, xpGain: 0, coinGain: 0, levelAfter: 1 }) }));
  assert.deepEqual(aborted, { title: 'aborted', numbers: null, xp: null, coins: null, firstClear: false, levelUp: false, grimoire: null, flawless: false, flawlessCoins: null, hurt: null, frame: null });
});

test('run gate: a welcome taken back (resumed) rebuilds the clock from playStartedAt / clearedAt and the boss bar from `from`', () => {
  const r = rig();
  const model = new DungeonModel();
  // the boss wave under way: the stumpback (no `from`), two mosslings it summoned (`from` = its id), one left over from wave 4
  const s = state({
    phase: 'inscription',
    now: 200_000,
    wave: 4,
    playStartedAt: 10_000,
    clearedAt: 150_000,
    monsters: [monster(30, 'stump'), monster(31, 'mossling', 30), monster(32, 'mossling', 30), monster(29, 'mossling')],
    wizard: { ...state().wizard, teleportTo: 1, teleportAt: 200_200 },
    inscription: { words: [...STAGES['woods-1'].inscription], done: 2 },
  });
  r.gate.receive(welcome(true, s), 200_010);
  assert.equal(r.gate.state.status, 'live');
  assert.equal(r.gate.state.resumed, true);
  // /run attaches later (its chunk was loading): the whole run so far is replayed, at the times it arrived
  const link = new GateLink(r.gate, (m: DgIn, at?: number) => model.apply(m, at ?? 0));
  link.attach();
  assert.equal(model.phase, 'inscription');
  assert.equal(model.playingSince, 10_000);
  assert.equal(model.inscriptionSince, 150_000);
  assert.equal((model.inscriptionSince || 999_999) - model.playingSince, 140_000, 'the clock stopped at the clear');
  assert.equal(model.monsters.get(30)!.boss, true, 'the boss wave’s own monster gets the big bar');
  assert.equal(model.monsters.get(31)!.boss, false, 'a summoned one does not');
  assert.equal(model.monsters.get(32)!.boss, false);
  assert.equal(model.monsters.get(29)!.boss, false, 'a mossling left from an earlier wave does not');
  assert.equal(model.wizard!.teleportStartedAt, 200_200 - TELEPORT_DELAY_MS, 'a channel under way starts TELEPORT_DELAY_MS before it lands');
  assert.deepEqual(model.inscription, { words: [...STAGES['woods-1'].inscription], done: 2 });
  // what comes after reaches the attached link at once
  r.gate.receive({ t: 'dgInscribe', done: 3 }, 200_500);
  assert.equal(model.inscription!.done, 3);
  // closing the link sends nothing (leaving the page is not giving up)
  link.close();
  assert.deepEqual(r.sent, []);
});

test('run gate: a fresh welcome keeps the clock at zero until play starts', () => {
  const model = new DungeonModel();
  model.apply(welcome(false), 1000);
  assert.equal(model.playingSince, 0);
  assert.equal(model.inscriptionSince, 0);
  model.apply({ t: 'dgPhase', phase: 'playing', phaseEndsAt: 0 }, 4000);
  assert.equal(model.playingSince, 1000, 'from the last tick (the welcome), as before');
});

test('run gate: messages before the welcome, and dev runs (no `run`), are not the player run’s', () => {
  const r = rig();
  r.gate.receive({ t: 'dgTick', now: 5, hp: 1, rage: 0, monsters: [] }, 5);
  r.gate.receive({ t: 'dgWelcome', state: state() }, 10);
  assert.equal(r.gate.state.status, 'none');
  assert.equal(r.gate.holding, false);
  let got = 0;
  r.gate.attach(() => got++);
  assert.equal(got, 0);
  // and the other socket messages are skipped
  r.gate.receive({ t: 'mail' }, 11);
  assert.equal(r.gate.state.status, 'none');
});

test('run gate: abandon — 離開 confirmed sends `abandon`, the page waits for dgEnd abandoned, then the map', () => {
  const r = rig();
  r.gate.receive(welcome(false), 1000);
  r.gate.abandon();
  assert.equal(r.gate.state.status, 'leaving');
  assert.deepEqual(r.sent, [{ t: 'dungeon', op: 'abandon' }]);
  assert.equal(r.settled.length, 0, 'not before its end');
  r.gate.receive(end('abandoned', { award: award({ firstClear: false, xpGain: 0, coinGain: 0, levelAfter: 1 }) }), 3000);
  assert.equal(r.gate.state.status, 'none');
  assert.equal(r.gate.state.exit, 'map');
  assert.equal(r.settled.length, 1, '/api/me is read again');
  // abandon only from a live run
  r.gate.abandon();
  assert.equal(r.sent.length, 1);
});

test('run gate: abandon answered by no_seat (the run was gone) — the map too', () => {
  const r = rig();
  r.gate.receive(welcome(true), 1000);
  r.gate.abandon();
  r.gate.receive({ t: 'error', code: 'no_seat' }, 1100);
  assert.equal(r.gate.state.status, 'none');
  assert.equal(r.gate.state.exit, 'map');
  assert.equal(r.settled.length, 1);
});

test('run gate: a reconnect sends `resume`; no_seat (the run ended meanwhile) goes to the map', () => {
  const r = rig();
  r.gate.setConnected(true);
  r.gate.receive(welcome(false), 1000);
  r.gate.setConnected(false);
  assert.deepEqual(r.sent, []);
  r.gate.setConnected(true);
  assert.deepEqual(r.sent, [{ t: 'resume' }]);
  r.gate.setConnected(true); // the session store changing for another reason: nothing more
  assert.equal(r.sent.length, 1);
  r.gate.receive({ t: 'error', code: 'no_seat' }, 2000);
  assert.equal(r.gate.state.status, 'none');
  assert.equal(r.gate.state.exit, 'map');
});

test('run gate: a reconnect while leaving — taken back, the `abandon` is sent again', () => {
  const r = rig();
  r.gate.setConnected(true);
  r.gate.receive(welcome(false), 1000);
  r.gate.abandon();
  r.gate.setConnected(false);
  r.gate.setConnected(true);
  r.gate.receive(welcome(true), 2000);
  assert.equal(r.gate.state.status, 'leaving');
  assert.deepEqual(r.sent, [{ t: 'dungeon', op: 'abandon' }, { t: 'resume' }, { t: 'dungeon', op: 'abandon' }]);
});

test('run gate: joined_elsewhere — another tab took the run; this one goes to the lobby', () => {
  const r = rig();
  r.gate.receive(welcome(false), 1000);
  r.gate.receive({ t: 'error', code: 'joined_elsewhere' }, 1500);
  assert.equal(r.gate.state.status, 'none');
  assert.equal(r.gate.state.exit, 'lobby');
  assert.equal(r.gate.holding, false);
  // its later messages are not taken
  let got = 0;
  r.gate.attach(() => got++);
  r.gate.receive({ t: 'dgTick', now: 1600, hp: 1, rage: 0, monsters: [] }, 1600);
  assert.equal(got, 0);
});

test('run gate: a refused enter is kept for the 備戰室 (each refusal counted), then cleared when it closes', async () => {
  const r = rig();
  await r.gate.enter('woods-1', 'thunder');
  r.gate.receive({ t: 'error', code: 'weapon_locked', weapon: 'thunder' }, 1000);
  assert.equal(r.gate.state.status, 'none');
  assert.deepEqual(r.gate.state.refusal, { code: 'weapon_locked', weapon: 'thunder', n: 1 });
  assert.equal(r.gate.state.exit, null);
  for (const code of ['dungeon_locked', 'dungeon_no_session', 'draining']) {
    await r.gate.enter('woods-1', 'wand');
    r.gate.receive({ t: 'error', code }, 1000);
    assert.equal(r.gate.state.refusal!.code, code);
  }
  assert.equal(r.gate.state.refusal!.n, 4);
  r.gate.clearRefusal();
  assert.equal(r.gate.state.refusal, null);
  // an error not about entering, while not entering: nothing
  r.gate.receive({ t: 'error', code: 'dungeon_locked' }, 1000);
  assert.equal(r.gate.state.refusal, null);
});

test('run gate: an enter answered by a public match (welcome) is not waited on any more', async () => {
  const r = rig();
  await r.gate.enter('woods-1', 'wand');
  r.gate.receive({ t: 'welcome' }, 1000);
  assert.equal(r.gate.state.status, 'none');
});

test('run gate: an enter whose socket dropped can be pressed again', async () => {
  const r = rig();
  r.gate.setConnected(true);
  await r.gate.enter('woods-1', 'wand');
  r.gate.setConnected(false);
  assert.equal(r.gate.state.status, 'none');
});

test('run gate: /run opened with no run (a reload) asks with `resume`; no_seat or no answer → the map', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig();
  r.gate.probe();
  assert.equal(r.gate.state.status, 'probing');
  assert.deepEqual(r.sent, [{ t: 'resume' }]);
  r.gate.receive({ t: 'error', code: 'no_seat' }, 1000);
  assert.equal(r.gate.state.exit, 'map');
  // answered with the run: it is live
  const r2 = rig();
  r2.gate.probe();
  r2.gate.receive(welcome(true), 1000);
  assert.equal(r2.gate.state.status, 'live');
  // no answer at all
  const r3 = rig();
  r3.gate.probe();
  t.mock.timers.tick(PROBE_MS - 1);
  assert.equal(r3.gate.state.status, 'probing');
  t.mock.timers.tick(1);
  assert.equal(r3.gate.state.status, 'none');
  assert.equal(r3.gate.state.exit, 'map');
});

test('run gate: a new welcome (再打一次) starts the log over — an attaching page sees only the new run', () => {
  const r = rig();
  r.gate.receive(welcome(false), 1000);
  r.gate.receive({ t: 'dgPhase', phase: 'playing', phaseEndsAt: 0 }, 4000);
  r.gate.receive(end('failed'), 9000);
  r.gate.receive(welcome(false, state({ now: 20_000 })), 20_000);
  assert.equal(r.gate.state.seq, 2);
  const got: string[] = [];
  r.gate.attach((m) => got.push(m.t));
  assert.deepEqual(got, ['dgWelcome']);
});
