import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findTarget, goodLetters, marksFor, uniquePrefix, willTeleport, type Target } from '../../src/dungeon/typing.js';

/** docs/SPEC-pve-m1-slice.md §4.1: what a word names. */

const T = (on: 'circle' | 'monster', id: number, name: string, grace: string[] = [], until = 1000): Target => ({ on, id, name, graceNames: grace.map((g) => ({ name: g, until })) });

test('typing: monsters before circles, grace names after current ones, CAPS counts, mixed case never', () => {
  const ts = [T('circle', 0, 'amber'), T('monster', 5, 'lamp', ['bell']), T('circle', 1, 'river', ['lamp'])];
  assert.equal(findTarget(ts, 'lamp', 0)?.on, 'monster');
  assert.equal(findTarget(ts, 'LAMP', 0)?.on, 'monster');
  assert.equal(findTarget(ts, 'Lamp', 0), undefined);
  assert.equal(findTarget(ts, 'bell', 0)?.id, 5);
  assert.equal(findTarget(ts, 'bell', 2000), undefined, 'grace over');
  assert.equal(findTarget([T('monster', 3, '')], '', 0), undefined, 'an empty (doomed) name is never a target');
  assert.equal(willTeleport(ts, 'river', 0, 0), true);
  assert.equal(willTeleport(ts, 'amber', 0, 0), false, 'my own circle is a shield');
  assert.equal(willTeleport(ts, 'RIVER', 0, 0), false, 'CAPS is an ultimate');
});

test('typing: the plate closest to my letters gets the marks; a typo marks red; a unique prefix aims', () => {
  const ts = [T('circle', 0, 'amber'), T('monster', 5, 'arch'), T('monster', 6, 'bolt')];
  const m = marksFor(ts, 'amx', 0);
  assert.deepEqual(m.get('circle:0'), [1, 1, 2, 0, 0]);
  assert.equal(m.has('monster:5'), false);
  assert.equal(marksFor(ts, 'zz', 0).size, 0, 'a first letter fitting nothing marks nothing');
  assert.equal(uniquePrefix(ts, 'a', 0), null, 'two names start with a');
  assert.equal(uniquePrefix(ts, 'am', 0)?.t.id, 0);
  assert.equal(goodLetters(ts, 'boxx', 0), 2);
});

test('typing: the inscription’s current word — any case, right / wrong per letter, one letter past it hangs wrong', async () => {
  const { inscriptionMarks } = await import('../../src/dungeon/typing.js');
  assert.equal(inscriptionMarks('quiet', ''), null);
  assert.deepEqual(inscriptionMarks('quiet', 'qu'), { marks: [1, 1, 0, 0, 0], over: '' });
  assert.deepEqual(inscriptionMarks('quiet', 'QUI'), { marks: [1, 1, 1, 0, 0], over: '' });
  assert.deepEqual(inscriptionMarks('quiet', 'qx'), { marks: [1, 2, 0, 0, 0], over: '' });
  assert.deepEqual(inscriptionMarks('the', 'thee'), { marks: [1, 1, 1, 2], over: 'e' });
});
