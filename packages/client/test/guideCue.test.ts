/**
 * docs/SPEC-first-match-teaches.md §3.8, docs/SPEC-game-guide.md §3.6: the game guide's cue, a pure function of the room.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RAGE_MAX, type Island, type PlayerState, type RoomState, type Shot } from '@typewizard/shared';
import { aimsAt, guideCue } from '../src/guideCue.js';

type Room = Pick<RoomState, 'islands' | 'players' | 'shots'>;

const isl = (id: number, name: string, x: number, ownerId: string | null = null, scorches: Island['scorches'] = []) =>
  ({ id, name, nextName: `${name}x`, x, y: 0, ownerId, scorches, graceNames: [] }) as unknown as Island;
const player = (id: string, islandId: number, input = '', extra: Partial<PlayerState> = {}) =>
  ({ id, islandId, input, alive: true, teleportTo: null, rage: 0, ...extra }) as unknown as PlayerState;
const shot = (pid: string, to: number) => ({ id: 1, pid, from: 0, to, word: 'x', launchAt: 0, arriveAt: 3000 }) as unknown as Shot;

/** Me on island 0 (x 0), the opponent on island 5 (x 500); empty islands 1 (x 100), 2 (x 200), 3 (x 300). */
function room(foeInput = '', shots: Shot[] = [], burn1 = false): Room {
  return {
    islands: [isl(0, 'a', 0, 'me'), isl(1, 'b', 100, null, burn1 ? [{ from: 0, until: 10_000 }] as Island['scorches'] : []), isl(2, 'go', 200), isl(3, 'up', 300), isl(5, 'z', 500, 'foe')],
    players: [player('me', 0), player('foe', 5, foeInput)],
    shots,
  };
}

test('guideCue: attack by default, under the opponent', () => {
  assert.deepEqual(guideCue(room(), 'me', 0), { mode: 'attack', island: 5 });
  assert.deepEqual(guideCue(room('a'.slice(0, 0)), 'me', 0), { mode: 'attack', island: 5 }, 'an empty buffer is no threat');
});

test("guideCue: the opponent's buffer is my island's name (any case) → dodge to the nearest empty island that is not burning", () => {
  assert.deepEqual(guideCue(room('a'), 'me', 0), { mode: 'dodge', island: 1 });
  assert.deepEqual(guideCue(room('A'), 'me', 0), { mode: 'dodge', island: 1 }, 'capitals too');
  assert.deepEqual(guideCue(room('a', [], true), 'me', 0), { mode: 'dodge', island: 2 }, 'island 1 burns → the next nearest');
  assert.deepEqual(guideCue(room('go'), 'me', 0), { mode: 'attack', island: 5 }, 'typing another island is no threat');
});

test('guideCue: a bolt flying at me → dodge; my teleport sent → attack at once', () => {
  assert.deepEqual(guideCue(room('', [shot('foe', 0)]), 'me', 0), { mode: 'dodge', island: 1 });
  assert.deepEqual(guideCue(room('', [shot('foe', 2)]), 'me', 0), { mode: 'attack', island: 5 }, 'a bolt at another island');
  assert.deepEqual(guideCue(room('', [shot('me', 0)]), 'me', 0), { mode: 'attack', island: 5 }, 'my own bolt');
  const r = room('a', [shot('foe', 0)]);
  r.players[0] = player('me', 0, 'b', { teleportTo: 1 });
  assert.deepEqual(guideCue(r, 'me', 0), { mode: 'attack', island: 5 }, 'channeling a teleport: attack');
});

test('guideCue: a dodge keeps its island while it stays empty; the attack follows the opponent', () => {
  const first = guideCue(room('a'), 'me', 0)!;
  // island 1 starts burning: still the same island for this dodge
  assert.deepEqual(guideCue(room('a', [], true), 'me', 0, first), first, 'kept while empty');
  const taken = room('a');
  taken.islands[1] = isl(1, 'b', 100, 'someone');
  assert.deepEqual(guideCue(taken, 'me', 0, first), { mode: 'dodge', island: 2 }, 'taken → picked again');
  // the opponent moves
  const moved = room();
  moved.players[1] = player('foe', 3);
  assert.deepEqual(guideCue(moved, 'me', 0, { mode: 'attack', island: 5 }), { mode: 'attack', island: 3 });
});

test('guideCue: my rage full → ult under the opponent; a dodge comes first; rage back to 0 → attack', () => {
  const full = (foeInput = '', shots: Shot[] = []) => {
    const r = room(foeInput, shots);
    r.players[0] = player('me', 0, '', { rage: RAGE_MAX });
    return r;
  };
  assert.deepEqual(guideCue(full(), 'me', 0), { mode: 'ult', island: 5 });
  const moved = full();
  moved.players[1] = player('foe', 3);
  assert.deepEqual(guideCue(moved, 'me', 0), { mode: 'ult', island: 3 }, 'follows the opponent');
  assert.deepEqual(guideCue(full('a'), 'me', 0), { mode: 'dodge', island: 1 }, 'aimed at (its buffer is my name) → dodge');
  assert.deepEqual(guideCue(full('', [shot('foe', 0)]), 'me', 0), { mode: 'dodge', island: 1 }, 'a bolt at me → dodge');
  const almost = room();
  almost.players[0] = player('me', 0, '', { rage: RAGE_MAX - 0.5 });
  assert.deepEqual(guideCue(almost, 'me', 0), { mode: 'attack', island: 5 }, 'not quite full');
  const spent = room();
  spent.players[0] = player('me', 0, '', { rage: 0 });
  assert.deepEqual(guideCue(spent, 'me', 0, { mode: 'ult', island: 5 }), { mode: 'attack', island: 5 }, 'the ultimate sent, rage 0 → attack');
});

test('guideCue: no cue when I am out or alone', () => {
  const r = room();
  assert.equal(guideCue(r, 'nobody', 0), null, 'not a player (watching)');
  r.players[0] = player('me', 0, '', { alive: false });
  assert.equal(guideCue(r, 'me', 0), null, 'knocked out');
  const alone = room();
  alone.players[1] = player('foe', 5, '', { alive: false });
  assert.equal(guideCue(alone, 'me', 0), null, 'no opponent alive');
});

test("guideCue (docs/SPEC-game-guide.md §1.6): a longer name is aimed at from its second letter; one letter of it is not", () => {
  // me on 'how' (x 0); empty islands 'h' (x 100), 'go' (x 200); the opponent on 'z'
  const r = (foeInput: string, mine = 'how'): Room => ({
    islands: [isl(0, mine, 0, 'me'), isl(1, 'h', 100), isl(2, 'go', 200), isl(5, 'z', 500, 'foe')],
    players: [player('me', 0), player('foe', 5, foeInput)],
    shots: [],
  });
  assert.deepEqual(guideCue(r('h'), 'me', 0), { mode: 'attack', island: 5 }, "one letter ('h') of 'how': no dodge (it may be the island 'h')");
  assert.deepEqual(guideCue(r('ho'), 'me', 0), { mode: 'dodge', island: 1 }, "two letters ('ho'): dodge");
  assert.deepEqual(guideCue(r('HO'), 'me', 0), { mode: 'dodge', island: 1 }, 'capitals too');
  assert.deepEqual(guideCue(r('how'), 'me', 0), { mode: 'dodge', island: 1 }, 'the whole name: dodge');
  assert.deepEqual(guideCue(r('hw'), 'me', 0), { mode: 'attack', island: 5 }, 'not its start: no dodge');
  assert.deepEqual(guideCue(r('howl'), 'me', 0), { mode: 'attack', island: 5 }, 'past the name: no dodge');
  // a two-letter name: its first letter is not enough, both are
  assert.deepEqual(guideCue(r('g', 'go'), 'me', 0), { mode: 'attack', island: 5 }, "'g' of 'go': no dodge");
  assert.deepEqual(guideCue(r('go', 'go'), 'me', 0), { mode: 'dodge', island: 1 }, "'go': dodge");
  // a one-letter name, once typed
  assert.deepEqual(guideCue(r('a', 'a'), 'me', 0), { mode: 'dodge', island: 1 }, "'a' on 'a': dodge");
});

test('aimsAt: 2 letters or more of the start, or the whole name', () => {
  for (const [b, name, want] of [['', 'a', false], ['a', 'a', true], ['A', 'a', true], ['a', 'an', false], ['an', 'an', true], ['ca', 'cat', true], ['c', 'cat', false], ['cat', 'cat', true], ['cats', 'cat', false], ['at', 'cat', false]] as const)
    assert.equal(aimsAt(b, name), want, `${JSON.stringify(b)} at ${name}`);
});
