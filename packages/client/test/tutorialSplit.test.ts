/**
 * docs/SPEC-tutorial-split.md: the tutorial's two free fights, played on the fake server (DemoDirector) with a hand-driven
 * clock — step 3 (the opponent falls to three bolts, you never die) and step 5 (resonance fills from three bolts, the
 * clock stops, the ultimate kills). DOM-free.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WEAPONS } from '@typewizard/shared';
import { DemoDirector } from '../src/demo/director.js';
import { ClientState } from '../src/state.js';

/** A director on a clock this test moves; `run(ms)` advances it in small ticks, running what falls due. */
function setup() {
  let now = 1_000_000;
  let paused: number | null = null;
  const clock = { pause: (at: number) => void (paused = at), resume: () => void (paused = null) };
  const st = new ClientState();
  const d = new DemoDirector(st, () => paused ?? now, { tutorial: true, clock: clock as never });
  const events: string[] = [];
  d.onTutorial = (e) => events.push(`${e}:${d.tutorialStep}`);
  d.start();
  d.stop(); // no real timer: the test ticks it
  const tick = () => (d as unknown as { step(): void }).step();
  const run = (ms: number) => {
    for (let t = 0; t < ms; t += 50) {
      if (paused === null) now += 50;
      tick();
    }
  };
  const me = () => st.player('demo1')!;
  const foe = () => st.player('demo2')!;
  const foeIsland = () => st.room!.islands[foe().islandId]!.name;
  return { d, st, events, run, me, foe, foeIsland, isPaused: () => paused !== null };
}

test('step 3: the opponent falls to three bolts, and you never die', () => {
  const { d, events, run, me, foe, foeIsland } = setup();
  d.setTutorialStep(3);
  assert.equal(foe().hp, 3 * WEAPONS.wand.power, 'the opponent has three bolts of hp');
  run(30_000); // the opponent fires a few slow bolts at you
  assert.ok(me().alive && me().hp >= 1, `you never die (hp ${me().hp})`);
  for (let i = 0; i < 3; i++) {
    d.submit(foeIsland());
    run(1500);
  }
  assert.equal(foe().alive, false, 'three bolts knock the opponent out');
  assert.ok(events.includes('pass:3'), `step 3 passed (${events.join(',')})`);
  // §1.1: one run — the opponent gets back up once (full hp, same island) for the second part
  const island = foe().islandId;
  d.respawnFoe();
  assert.ok(foe().alive && foe().hp === foe().hpMax && foe().islandId === island, `the opponent is back up (${foe().hp})`);
});

test('the opponent never comes back on your island (you teleported onto its island while it was down)', () => {
  const { d, st, run, me, foe, foeIsland } = setup();
  d.setTutorialStep(3);
  for (let i = 0; i < 3; i++) {
    d.submit(foeIsland());
    run(1500);
  }
  assert.equal(foe().alive, false, 'knocked out');
  const its = foe().islandId;
  d.submit(st.room!.islands[its]!.name); // its island is empty now: a teleport onto it
  run(1000);
  assert.equal(me().islandId, its, 'you stand on the island it fell on');
  d.respawnFoe();
  assert.ok(foe().alive, 'it is back up');
  assert.notEqual(foe().islandId, me().islandId, `not on your island (${foe().islandId} vs ${me().islandId})`);
  assert.equal(st.room!.islands[foe().islandId]!.ownerId, foe().id, 'it owns the island it came back on');
});

test('a step that asks for one name says so as soon as it is sent right; a free fight never does', () => {
  const { d, events, run, foeIsland } = setup();
  d.setTutorialStep(1);
  d.submit('nosuchisland');
  assert.ok(!events.some((e) => e.startsWith('sent')), 'a miss is not a send');
  d.submit(foeIsland());
  assert.ok(events.includes('sent:1'), `step 1: sent at once, before the bolt lands (${events.join(',')})`);
  assert.ok(!events.includes('pass:1'), 'not passed yet: the bolt is still in the air');
  run(2000);
  assert.ok(events.includes('pass:1'), 'passed once it hits');
  d.setTutorialStep(3);
  const before = events.length;
  d.submit(foeIsland());
  assert.ok(!events.slice(before).some((e) => e.startsWith('sent')), 'the free fight: no send event');
});

test('the shield step: a shield raised just before the clock stops does not leave you stuck on its cooldown', () => {
  const { d, st, events, run, me, isPaused } = setup();
  d.setTutorialStep(3);
  run(500);
  d.submit(st.room!.islands[me().islandId]!.name); // a shield in the free fight: on cooldown for SHIELD_CD_MS
  assert.ok(me().shieldCdUntil > 0, 'the shield is on cooldown');
  d.setTutorialStep(4); // straight on (as if step 3 ended right then)
  for (let t = 0; t < 10_000 && !isPaused(); t += 50) run(50);
  assert.ok(isPaused() && events.includes('freeze:4'), 'the clock stopped before the bolt lands');
  d.submit(st.room!.islands[me().islandId]!.name);
  assert.ok(!isPaused(), 'the shield comes up and time runs on (no cooldown left on the stopped clock)');
  run(1500);
  assert.ok(events.includes('pass:4'), `the bolt is blocked: step 4 passed (${events.join(',')})`);
});

test('the opponent fires at the island it typed, not where you stand when the word is done', () => {
  const { d, st, run, me } = setup();
  d.setTutorialStep(3);
  const from = me().islandId;
  const full = me().hp;
  // wait until it is typing your island's name, then teleport away before the word is done
  for (let t = 0; t < 10_000 && !st.player('demo2')!.input; t += 50) run(50);
  assert.ok(st.player('demo2')!.input, 'the opponent started typing at you');
  const empty = st.room!.islands.find((i) => !st.room!.players.some((p) => p.islandId === i.id))!;
  d.submit(empty.name);
  run(3000); // its word is done and its bolt lands — on the island you left
  assert.notEqual(me().islandId, from, 'you teleported away');
  assert.equal(me().hp, full, 'its bolt went to the island it typed: you were not hit');
});

test('step 5: three bolts fill resonance, the clock stops, the ultimate kills', () => {
  const { d, events, run, me, foe, foeIsland, isPaused } = setup();
  d.setTutorialStep(5);
  assert.equal(me().rage, 0, 'resonance starts empty');
  d.submit(foeIsland().toUpperCase());
  assert.equal(me().rage, 0, 'capitals before full resonance do nothing');
  for (let i = 0; i < 3 && !isPaused(); i++) {
    d.submit(foeIsland());
    run(i < 2 ? 1500 : 200); // the third bolt is still in the air
  }
  assert.ok(!isPaused(), 'not while your bolt is still in the air');
  run(1300); // it lands: resonance full
  assert.ok(me().rage >= 100, `three hits fill resonance (${me().rage})`);
  // docs/SPEC-tutorial-headline.md §7: the clock stops the moment resonance fills (the ring runs on the wall clock)
  assert.ok(isPaused(), 'the clock stops as soon as resonance is full');
  assert.ok(events.includes('freeze:5'), `the page is told (${events.join(',')})`);
  assert.ok(foe().alive && foe().hp <= (WEAPONS.wand.ult.power ?? 0), `the opponent is left one ultimate's worth of hp (${foe().hp})`);
  d.submit(foeIsland()); // lower case while the ultimate is taught: only the hint
  assert.ok(isPaused() && foe().alive, 'a lower-case name does not resume');
  d.submit(foeIsland().toUpperCase());
  assert.ok(!isPaused(), 'the ultimate resumes the clock');
  run(2000);
  assert.equal(foe().alive, false, 'the ultimate kills');
  assert.ok(events.includes('pass:5'), `step 5 passed (${events.join(',')})`);
});
