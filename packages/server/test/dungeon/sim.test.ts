/**
 * docs/SPEC-pve-m3-sim.md §2.2: the dungeon simulator's smoke test — each policy plays 20 whole runs of woods-1 to the
 * end (cleared or failed) without throwing or getting stuck (a run past its simulated-time cap is a failure here). And
 * `dodge`'s choice of target (sporeblooms first unless another monster is near; sim/policies.ts `dodgeTarget`).
 * Run with: npm test
 */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DUNGEON, MONSTERS, RAGE_MAX, STAGES, dungeonFrame, inFrame, moveAt, type DungeonMonster, type MonsterKind } from '@typewizard/shared';
import { words } from '../support/duel.js';
import { SEED } from '../support/seed.js';
import { ALL_SEEN, BLOOM_FIRST_NEAR, POLICY_IDS, POLICIES, type Player, type Sight, type TypistInfo } from './sim/policies.js';
import { MAX_RUN_MS, simulate } from './sim/run.js';
import { run } from './support.js';

for (const policy of POLICY_IDS) {
  test(`dungeon sim: ${policy} plays 20 runs of woods-1 to the end`, () => {
    for (let i = 0; i < 20; i++) {
      // a spread of speeds, so runs end both ways
      const wpm = [15, 25, 40, 80][i % 4]!;
      const seed = SEED + i;
      const r = simulate({ stage: STAGES['woods-1'], weapon: 'wand', level: 1, wpm, acc: 0.92, policy: POLICIES[policy], seed, words, maxMs: MAX_RUN_MS });
      assert.notEqual(r.result, 'timeout', `run ${i} (${wpm} WPM, seed ${seed}) still going after ${MAX_RUN_MS} ms of simulated time`);
      assert(r.simMs <= MAX_RUN_MS, `run ${i}: ${r.simMs} ms`);
      if (r.result === 'cleared') assert.equal(r.wave, STAGES['woods-1'].waves.length - 1, `run ${i}: cleared before the last wave`);
    }
  });
}

test('dungeon sim: the same seed plays the same run', () => {
  const opts = { stage: STAGES['woods-1'], weapon: 'wand' as const, level: 1, wpm: 30, acc: 0.92, policy: POLICIES.dodge, seed: SEED, words };
  assert.deepEqual(simulate(opts), simulate(opts));
});

test('dungeon sim (docs/SPEC-pve-full-view.md §6): the fake player aims only at monsters whose centre is inside the camera\'s frame — one that entered and is still outside it is passed over', () => {
  let outside = 0;
  for (const stage of [STAGES['woods-1'], STAGES['woods-2'], STAGES['woods-3']]) {
    const frame = dungeonFrame(stage.circles);
    let aimed = 0;
    const policy = (info: TypistInfo): Player => {
      const p = POLICIES.dodge(info);
      return {
        decide: (s, see) => {
          for (const m of s.monsters) {
            const on = inFrame(frame, moveAt(m.move, s.now));
            assert.equal(see.plate(m), on, `${stage.id}: monster ${m.id}'s plate shows exactly inside the frame`);
            assert.equal(see.canTarget(m), on && !!m.name, `${stage.id}: monster ${m.id} can be aimed at exactly when its plate shows a name`);
            if (!on) outside++;
          }
          const i = p.decide(s, see);
          if (i && (i.kind === 'shot' || i.kind === 'ult')) {
            const m = s.monsters.find((x) => x.id === i.monsterId)!;
            aimed++;
            assert(inFrame(frame, moveAt(m.move, s.now)), `${stage.id}: aimed at monster ${m.id} outside the frame`);
          }
          return i;
        },
      };
    };
    for (let i = 0; i < 6; i++) simulate({ stage, weapon: 'wand', level: 1, wpm: 40, acc: 0.92, policy, seed: SEED + i, words });
    assert(aimed > 100, `${stage.id}: ${aimed} shots decided`);
  }
  assert(outside > 0, 'some monsters were out, still outside the frame, when a word was decided');
});

test('dungeon sim: dodge (and timed) shoots the nearest sporebloom it can target — over a nearer mossling, the ultimate too; with a monster that is no bloom within BLOOM_FIRST_NEAR of its circle, or no bloom it can target, the nearest monster; basic always the nearest', () => {
  const s = run({ seed: SEED, stage: STAGES['woods-2'] }).room.state();
  const c = s.circles[s.wizard.circleId]!;
  /** A monster standing at (dx, dy) from the centre of my circle. */
  const mon = (id: number, kind: MonsterKind, dx: number, dy: number): DungeonMonster => {
    const x = c.x + dx;
    const y = c.y + dy;
    return { id, kind, x, y, move: { at: s.now, speed: MONSTERS[kind].speed, path: [[x, y]] }, hp: 100, hpMax: 100, name: `${kind}${id}`, graceNames: [], windup: null, frostStacks: 0, frozenUntil: 0, stunnedUntil: 0 };
  };
  const info: TypistInfo = { wordMs: () => 1000 };
  const pick = (policy: 'basic' | 'dodge' | 'timed', see: Sight = ALL_SEEN) => POLICIES[policy](info).decide(s, see);
  const near = mon(1, 'mossling', BLOOM_FIRST_NEAR + 1, 0);
  s.monsters = [near, mon(3, 'bloom', 650, 0), mon(2, 'bloom', -650, 0), mon(4, 'bloom', 0, -700)];
  for (const p of ['dodge', 'timed'] as const) assert.deepEqual(pick(p), { kind: 'shot', word: 'bloom2', monsterId: 2 }, `${p}: the nearest bloom (ties: the lower id)`);
  assert.deepEqual(pick('basic'), { kind: 'shot', word: 'mossling1', monsterId: 1 }, 'basic: the nearest');
  // a bloom it cannot target (its plate not on screen) is passed over
  const noBlooms: Sight = { plate: (m) => m.kind !== 'bloom', canTarget: (m) => m.kind !== 'bloom' || m.id === 4 };
  assert.equal(pick('dodge', noBlooms)?.monsterId, 4, 'the nearest bloom it can target');
  assert.equal(pick('dodge', { plate: (m) => m.kind !== 'bloom', canTarget: (m) => m.kind !== 'bloom' })?.monsterId, 1, 'none: the nearest monster');
  // full resonance: the ultimate at the same target
  s.wizard.rage = RAGE_MAX;
  assert.deepEqual(pick('dodge'), { kind: 'ult', word: 'BLOOM2', monsterId: 2 });
  s.wizard.rage = 0;
  // a monster that is no bloom within BLOOM_FIRST_NEAR of my circle (the edge included): the nearest monster
  s.monsters = [mon(5, 'mossling', 0, BLOOM_FIRST_NEAR), near, ...s.monsters.slice(1)];
  assert.equal(pick('dodge')?.monsterId, 5, 'a mossling within BLOOM_FIRST_NEAR: the nearest');
  s.monsters[0] = mon(5, 'mossling', 0, DUNGEON.CIRCLE_R + MONSTERS.mossling.radius);
  s.monsters[0]!.windup = { attack: 'melee', circleId: c.id, landsAt: s.now + 500 };
  assert.equal(pick('dodge')?.monsterId, 5, 'winding up at my edge: the nearest');
  // one it cannot target does not count as near (its plate not showing): the bloom all the same
  assert.equal(pick('dodge', { plate: (m) => m.id !== 5, canTarget: (m) => m.id !== 5 })?.monsterId, 2, 'a near monster not seen: the bloom');
});

test('dungeon sim (docs/SPEC-pve-spore-flies.md §5): my circle marked by a spore — dodge (and timed) no longer tries to fell the bloom, however weak: a teleport to a circle not marked, the shield when the teleport would land too late; a spore whose bloom has left is dodged alike; a greathorn that marked it is still felled in its telegraph when there is time', () => {
  const s = run({ seed: SEED, stage: STAGES['woods-2'] }).room.state();
  const c = s.circles[s.wizard.circleId]!;
  const mon = (id: number, kind: MonsterKind, dx: number, dy: number): DungeonMonster => {
    const x = c.x + dx;
    const y = c.y + dy;
    return { id, kind, x, y, move: { at: s.now, speed: MONSTERS[kind].speed, path: [[x, y]] }, hp: 1, hpMax: 100, name: `${kind}${id}`, graceNames: [], windup: null, frostStacks: 0, frozenUntil: 0, stunnedUntil: 0 };
  };
  // (a word takes 100 ms: one bolt would fell the 1 HP bloom long before its spore lands)
  const info: TypistInfo = { wordMs: () => 100 };
  const pick = (policy: 'basic' | 'dodge' | 'timed') => POLICIES[policy](info).decide(s, ALL_SEEN);
  const bloom = mon(2, 'bloom', 300, 0);
  bloom.windup = { attack: 'shot', circleId: c.id, landsAt: s.now + 1900 };
  s.monsters = [bloom];
  for (const p of ['dodge', 'timed'] as const) {
    const i = pick(p)!;
    assert.equal(i.kind, 'teleport', `${p}: a spore on my circle — away, not a shot at its bloom`);
    assert.notEqual((i as { circleId: number }).circleId, c.id);
  }
  assert.equal(pick('basic')?.kind, 'shot', 'basic never dodges');
  // too late to land elsewhere before it falls: the shield
  bloom.windup = { attack: 'shot', circleId: c.id, landsAt: s.now + 150 };
  assert.deepEqual(pick('dodge'), { kind: 'shield', word: c.name, circleId: c.id });
  // the same spore, its bloom gone (DungeonState.spores): dodged all the same; nothing left to shoot
  s.monsters = [];
  s.spores = [{ monsterId: 2, circleId: c.id, landsAt: s.now + 1900, from: { x: bloom.x, y: bloom.y } }];
  assert.equal(pick('dodge')?.kind, 'teleport', 'a spore whose bloom has left');
  s.spores = [{ monsterId: 2, circleId: (c.id + 1) % s.circles.length, landsAt: s.now + 1900, from: { x: bloom.x, y: bloom.y } }];
  assert.equal(pick('dodge'), null, 'it marks another circle: nothing to do');
  const away = { ...s, monsters: [bloom], spores: [{ monsterId: 9, circleId: c.id, landsAt: s.now + 1900, from: { x: 0, y: 0 } }] };
  bloom.windup = null;
  const to = POLICIES.dodge(info).decide(away, ALL_SEEN) as { kind: string; circleId: number };
  assert.equal(to.kind, 'teleport');
  delete s.spores;
  // a greathorn's charge on my circle: felled in its telegraph when one bolt does it in time (the rule is as it was)
  const stag = mon(3, 'stag', 300, 0);
  stag.windup = { attack: 'charge', circleId: c.id, landsAt: s.now + 1900, line: { from: [stag.x, stag.y], to: [c.x - 300, c.y], dashAt: s.now + 1500 } };
  s.monsters = [stag];
  assert.deepEqual(pick('dodge'), { kind: 'shot', word: 'stag3', monsterId: 3 });
  // …but not when a spore marks it too: away
  bloom.windup = { attack: 'shot', circleId: c.id, landsAt: s.now + 1900 };
  s.monsters = [stag, bloom];
  assert.equal(pick('dodge')?.kind, 'teleport');
});
