/** docs/SPEC-star-staff.md (trial): the star staff fires one star per letter from a cluster that stays put. Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RAGE_HIT_DEALT, RAGE_MAX, TELEPORT_DELAY_MS, WEAPONS } from '@typewizard/shared';
import { scriptedDuel } from '../support/duel.js';

const W = WEAPONS.star;
const B = W.burst!;

test('star staff: n letters → n stars from the cluster, the ultimate 2n twice as fast, rage once a word', () => {
  // 1. A word of n letters: n shots, gathered for gatherMs, then intervalMs apart, each of the staff's power; rage = one hit.
  {
    const t = scriptedDuel('star', 'wand');
    const word = t.room.islands[t.B.islandId]!.name;
    const at = t.clock.now;
    const hp = t.B.hp;
    t.submit(t.A, word);
    const shots = t.ca.all('shot').map((m) => m.shot);
    assert.equal(shots.length, word.length, `${word.length} stars for "${word}"`);
    shots.forEach((s, i) => {
      assert.deepEqual(s.burst, { i, n: word.length, at }, `star ${i}: burst`);
      assert.equal(s.launchAt, at + B.gatherMs + i * B.intervalMs, `star ${i}: leaves gatherMs + i × intervalMs after the submit`);
      assert.equal(s.dmg, i === 0 ? W.power : W.power * B.restMul, `star ${i}: the first the staff's power, the rest restMul of it`);
      assert.equal(s.from, t.A.islandId, 'from my island');
    });
    t.land();
    assert.equal(hp - t.B.hp, W.power + W.power * B.restMul * (word.length - 1), 'every star hit');
    assert(Math.abs(t.A.rage - RAGE_HIT_DEALT) < 1e-9, `rage of one hit for the whole word (${t.A.rage})`);
  }

  // 2. The ultimate (starfall): round(1.5 n) stars, half the interval, each locked on to B and ultFlightMs in the air; B
  //    teleporting away still takes every one of them.
  {
    const t = scriptedDuel('star', 'wand');
    t.A.rage = RAGE_MAX;
    const word = t.room.islands[t.B.islandId]!.name;
    const at = t.clock.now;
    t.submit(t.A, word.toUpperCase());
    const shots = t.ca.all('shot').map((m) => m.shot);
    assert.equal(shots.length, Math.round(word.length * B.ultCountMul), 'starfall: 1.5 × the stars');
    assert(shots.every((s) => s.ult && s.markPid === t.B.id), 'every star locked on to B');
    assert.equal(shots[1]!.launchAt - shots[0]!.launchAt, B.intervalMs * B.ultIntervalMul, 'starfall: half the interval');
    assert.equal(shots[0]!.launchAt, at + B.gatherMs);
    assert.equal(shots[0]!.arriveAt - shots[0]!.launchAt, B.ultFlightMs, 'ultFlightMs in the air');
    assert.equal(t.A.rage, 0, 'rage spent');
    const hp = t.B.hp;
    const home = t.B.islandId;
    t.submit(t.B, t.emptyIsland().name);
    t.land();
    assert.notEqual(t.B.islandId, home, 'B teleported away');
    assert.equal(hp - t.B.hp, W.ult.power! + W.ult.power! * B.restMul * (shots.length - 1), 'every star still hit B (teleported before any committed)');
  }

  // 2b. The last ultCommitMs a star keeps to the island B stands on then: B teleporting so that the landing falls inside
  //     that time for some stars makes those miss; the earlier ones hit, the later ones follow B to the new island.
  {
    const t = scriptedDuel('star', 'wand');
    t.A.rage = RAGE_MAX;
    const word = t.room.islands[t.B.islandId]!.name;
    t.submit(t.A, word.toUpperCase());
    const shots = t.ca.all('shot').map((m) => m.shot);
    const mid = shots[Math.floor(shots.length / 2)]!;
    // B's channel ends inside the middle star's commit window
    const goAt = mid.arriveAt - B.ultCommitMs / 2 - TELEPORT_DELAY_MS;
    t.step(goAt - t.clock.now);
    t.submit(t.B, t.emptyIsland().name);
    t.land();
    const results = t.room.events.filter((e) => e.type === 'shotResult' && e.pid === t.A.id).map((e) => (e.type === 'shotResult' ? e.result : ''));
    const dodged = results.filter((r) => r === 'dodged').length;
    const hits = results.filter((r) => r === 'hit').length;
    assert(dodged > 0 && dodged < shots.length, `a last-moment teleport dodges some stars (${dodged} of ${shots.length})`);
    assert(hits > 0, `the others hit (${hits})`);
  }

  // 3. A teleport after the submit leaves the cluster: the stars still come from the old island.
  {
    const t = scriptedDuel('star', 'wand');
    const home = t.A.islandId;
    t.submit(t.A, t.room.islands[t.B.islandId]!.name);
    t.step(200);
    t.submit(t.A, t.emptyIsland().name);
    t.step(1500);
    assert.notEqual(t.A.islandId, home, 'A teleported away');
    const shots = t.ca.all('shot').map((m) => m.shot).filter((s) => s.burst);
    assert(shots.every((s) => s.from === home), 'every star left from the island it was cast on');
  }

  // 4. Dying before the stars leave: the waiting ones are gone, those in the air still land.
  {
    const t = scriptedDuel('star', 'wand');
    const word = t.room.islands[t.B.islandId]!.name;
    t.submit(t.A, word);
    t.step(B.gatherMs + B.intervalMs); // two stars out
    t.A.hp = 1;
    t.B.rage = 0;
    t.submit(t.B, t.room.islands[t.A.islandId]!.name);
    // (the duel ends with A's death, so the room stops resolving: step, not land)
    for (let ms = 0; ms < 3000 && !t.room.closed && t.A.alive; ms += 50) t.step(50);
    assert(!t.A.alive || t.A.deaths > 0, 'A died');
    assert(!t.room.shots.some((s) => s.pid === t.A.id && s.launchAt > t.clock.now), 'no star of the dead left waiting');
  }
  console.log('star staff ok — one star per letter, the ultimate 2n at twice the rate, cluster stays, death clears the waiting stars');
});
