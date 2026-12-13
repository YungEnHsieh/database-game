/** docs/SPEC-pve-entrance.md §1.4, §1.6: the shared reward function and the chapter's unlock order (pure). Run with: npm test */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHAPTER_IDS,
  CHAPTERS,
  DUNGEON_REWARDS,
  STAGES,
  chapterNodeState,
  chapterOf,
  chapterOpen,
  dungeonReward,
  dungeonRewardFor,
  stageOpen,
  xpSplit,
  type DungeonResult,
  type StageId,
} from '@typewizard/shared';

test('§1.6 per-wave XP = ⌊⅔ × repeat ÷ waves⌋, the rest is the clear bonus: stage 1 8 + 20, stage 2 (75, 6 waves) 8 + 27', () => {
  assert.deepEqual(xpSplit(60, 5), { perWave: 8, clear: 20 });
  assert.deepEqual(xpSplit(75, 6), { perWave: 8, clear: 27 });
  assert.deepEqual(xpSplit(60, 0), { perWave: 0, clear: 60 });
  assert.equal(STAGES['woods-1'].waves.length, 5, 'woods-1 has 5 waves');
});

test('§1.6 woods-1: first clear 300 / 100 instead of the repeat clear; repeat clear 60 (40 + 20) / 8', () => {
  const first = dungeonReward('woods-1', { result: 'cleared', wavesCleared: 5, clearedBefore: false });
  assert.deepEqual(first, {
    wavesCleared: 5,
    firstClear: true,
    xp: { perWave: 8, waves: 0, clear: 0, firstClear: 300, total: 300 },
    coins: { clear: 0, firstClear: 100, total: 100 },
  });
  const again = dungeonReward('woods-1', { result: 'cleared', wavesCleared: 5, clearedBefore: true });
  assert.deepEqual(again, {
    wavesCleared: 5,
    firstClear: false,
    xp: { perWave: 8, waves: 40, clear: 20, firstClear: 0, total: 60 },
    coins: { clear: 8, firstClear: 0, total: 8 },
  });
});

test('§1.6 failed: waves cleared × per-wave XP, no coins (3 waves: 24; 2 waves: 16; none: 0) — never the first clear', () => {
  for (const [w, xp] of [
    [0, 0],
    [2, 16],
    [3, 24],
    [4, 32],
  ] as const) {
    for (const clearedBefore of [false, true]) {
      const r = dungeonReward('woods-1', { result: 'failed', wavesCleared: w, clearedBefore });
      assert.equal(r.xp.total, xp, `${w} waves`);
      assert.equal(r.xp.waves, xp);
      assert.equal(r.xp.clear + r.xp.firstClear, 0);
      assert.equal(r.coins.total, 0);
      assert.equal(r.firstClear, false);
      assert.equal(r.wavesCleared, w);
    }
  }
  // out-of-range or broken counts are clamped to 0..waves
  assert.equal(dungeonReward('woods-1', { result: 'failed', wavesCleared: 9, clearedBefore: true }).xp.total, 40);
  assert.equal(dungeonReward('woods-1', { result: 'failed', wavesCleared: -1, clearedBefore: true }).xp.total, 0);
  assert.equal(dungeonReward('woods-1', { result: 'failed', wavesCleared: NaN, clearedBefore: true }).xp.total, 0);
});

test('§1.6 abandoned and aborted: nothing, whatever was cleared', () => {
  for (const result of ['abandoned', 'aborted'] as const) {
    for (const clearedBefore of [false, true]) {
      const r = dungeonReward('woods-1', { result, wavesCleared: 4, clearedBefore });
      assert.equal(r.xp.total + r.coins.total, 0, result);
      assert.equal(r.firstClear, false);
    }
  }
});

test('§1.6 every stage with data: totals add up, a repeat clear is under a lost match’s 100 XP', () => {
  const results: DungeonResult[] = ['cleared', 'failed', 'abandoned', 'aborted'];
  for (const id of Object.keys(STAGES) as StageId[]) {
    const row = DUNGEON_REWARDS[id];
    assert.ok(row.repeatXp < 100, `${id}: repeat XP under 100`);
    const n = STAGES[id].waves.length;
    for (const result of results)
      for (let w = 0; w <= n; w++)
        for (const clearedBefore of [false, true]) {
          const r = dungeonRewardFor(row, n, { result, wavesCleared: w, clearedBefore });
          assert.equal(r.xp.total, r.xp.waves + r.xp.clear + r.xp.firstClear);
          assert.equal(r.coins.total, r.coins.clear + r.coins.firstClear);
          if (result === 'cleared') assert.equal(r.xp.total, clearedBefore ? row.repeatXp : row.firstXp);
        }
  }
});

test('§1.4 the chapter: seven nodes (six outer, then the centre); only stages with data, in order; node 1 open from the start', () => {
  assert.deepEqual(CHAPTER_IDS, ['woods']);
  const nodes = CHAPTERS.woods.nodes;
  assert.equal(nodes.length, 7);
  assert.deepEqual(
    nodes.map((n) => n.ring),
    ['outer', 'outer', 'outer', 'outer', 'outer', 'outer', 'centre'],
  );
  for (const n of nodes) if (n.stage !== null) assert.ok(Object.hasOwn(STAGES, n.stage), `${n.stage} has data`);
  assert.equal(chapterNodeState(0, [], nodes), 'open');
  assert.equal(stageOpen('woods-1', []), true);
  assert.equal(chapterNodeState(0, ['woods-1'], nodes), 'cleared');
  assert.equal(stageOpen('woods-1', ['woods-1']), true, 'a cleared stage stays open');
  // docs/SPEC-pve-stage2.md §4: node 2 is woods-2 — fog until stage 1 is cleared, then open; the rest have no data yet: fog
  assert.equal(nodes[1]!.stage, 'woods-2');
  assert.equal(chapterNodeState(1, [], nodes), 'fog');
  assert.equal(stageOpen('woods-2', []), false, 'stage 2 is shut until stage 1 is cleared');
  assert.equal(chapterNodeState(1, ['woods-1'], nodes), 'open');
  assert.equal(stageOpen('woods-2', ['woods-1']), true);
  // docs/SPEC-pve-stage3.md §6: node 3 is woods-3 — open once stage 2 is cleared; the rest have no data yet: fog
  assert.equal(nodes[2]!.stage, 'woods-3');
  assert.equal(chapterNodeState(2, ['woods-1'], nodes), 'fog');
  assert.equal(chapterNodeState(2, ['woods-1', 'woods-2'], nodes), 'open');
  assert.equal(stageOpen('woods-3', ['woods-1']), false);
  assert.equal(stageOpen('woods-3', ['woods-1', 'woods-2']), true);
  for (let i = 3; i < 7; i++) assert.equal(chapterNodeState(i, ['woods-1', 'woods-2', 'woods-3'], nodes), 'fog');
  assert.equal(chapterNodeState(7, ['woods-1'], nodes), 'fog', 'out of range');
  assert.equal(stageOpen('woods-9', ['woods-1']), false, 'unknown id');
  assert.equal(chapterOf('woods-1'), 'woods');
  assert.equal(chapterOf('woods-9'), null);
  assert.equal(chapterOpen('woods', []), true, 'the first chapter is open from the start');
  assert.equal(chapterOpen('nowhere', ['woods-1']), false, 'unknown chapter');
});

test('§1.4 unlock: clearing node N opens node N+1 (made-up chapter of three)', () => {
  const nodes = [{ stage: 'a' }, { stage: 'b' }, { stage: null }];
  const chapters = { one: { nodes } };
  assert.deepEqual([0, 1, 2].map((i) => chapterNodeState(i, [], nodes)), ['open', 'fog', 'fog']);
  assert.equal(stageOpen('b', [], chapters), false, 'b before a is cleared');
  assert.deepEqual([0, 1, 2].map((i) => chapterNodeState(i, ['a'], nodes)), ['cleared', 'open', 'fog']);
  assert.equal(stageOpen('b', new Set(['a']), chapters), true);
  assert.deepEqual([0, 1, 2].map((i) => chapterNodeState(i, ['a', 'b'], nodes)), ['cleared', 'cleared', 'fog']);
  // cleared out of order (data from an older order) still shows cleared
  assert.equal(chapterNodeState(1, ['b'], nodes), 'cleared');
});

test('§1.4 chapters: the next chapter opens once the last node of the one before is cleared (made-up world of three)', () => {
  const chapters = {
    one: { nodes: [{ stage: 'a1' }, { stage: 'a2' }] },
    two: { nodes: [{ stage: 'b1' }, { stage: null }] },
    three: { nodes: [{ stage: 'c1' }] },
  };
  assert.deepEqual(['one', 'two', 'three'].map((c) => chapterOpen(c, [], chapters)), [true, false, false]);
  assert.equal(stageOpen('b1', ['a1'], chapters), false, 'chapter two is shut until a2 (the last node of one) is cleared');
  assert.deepEqual(['one', 'two', 'three'].map((c) => chapterOpen(c, ['a1', 'a2'], chapters)), [true, true, false]);
  assert.equal(stageOpen('b1', ['a1', 'a2'], chapters), true, 'its first node opens with the chapter');
  // chapter two's last node has no stage data yet: chapter three never opens
  assert.equal(chapterOpen('three', ['a1', 'a2', 'b1'], chapters), false);
  assert.equal(stageOpen('c1', ['a1', 'a2', 'b1'], chapters), false);
  assert.equal(chapterOf('b1', chapters), 'two');
});
