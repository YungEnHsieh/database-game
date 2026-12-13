/**
 * docs/SPEC-newcomer-path.md §1.3–§1.4: the reward queue's pure helpers (which level-up reward, the next goal, a completed
 * outfit set) and the share text; docs/SPEC-quest-reward.md §2: the `quests` page after a match. DOM-free.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COIN_TAG_COINS, type CoinTag } from '@typewizard/shared';
import { QUEST_DAY_COINS, QUEST_ROWS, completedSet, levelReward, matchRewards, nextGoal, pushReward, rewards, setPieces, shiftReward } from '../src/rewards.js';
import { shareLink, shareMessage } from '../src/share.js';

test('levelReward: none without a level; the fire staff only when its gate is crossed', () => {
  assert.equal(levelReward(3, 3), null);
  assert.deepEqual(levelReward(1, 2), { theme: 'level', from: 1, to: 2 });
  assert.deepEqual(levelReward(2, 3), { theme: 'level', from: 2, to: 3, weapon: 'fire' });
  assert.deepEqual(levelReward(1, 4), { theme: 'level', from: 1, to: 4, weapon: 'fire' }, 'several levels in one match: one reward');
  assert.deepEqual(levelReward(3, 4), { theme: 'level', from: 3, to: 4 });
});

test('nextGoal: the fire staff first, then the lowest shop weapon above the level that is not owned', () => {
  assert.deepEqual(nextGoal(2, []), { kind: 'gate', weapon: 'fire', level: 3 });
  assert.deepEqual(nextGoal(5, []), { kind: 'shop', weapon: 'vine', level: 10 }, 'frost and thunder buyable from Lv 5 (docs/SPEC-staff-price-588.md); next the vine staff');
  assert.deepEqual(nextGoal(9, ['weapon_frost']), { kind: 'shop', weapon: 'vine', level: 10 });
  assert.equal(nextGoal(10, []), null, 'Lv 10: every shop weapon buyable');
  assert.equal(nextGoal(20, []), null, 'every shop weapon buyable now');
});

test('completedSet: only the purchase that makes hat + body owned together', () => {
  assert.deepEqual(setPieces('white'), { hat: 'hat_white', body: 'body_white' });
  assert.equal(completedSet('hat_white', [], ['hat_white']), null);
  assert.equal(completedSet('body_white', ['hat_white'], ['hat_white', 'body_white']), 'white');
  assert.equal(completedSet('weapon_frost', [], ['weapon_frost']), null);
  assert.equal(completedSet('hat_white', ['hat_white', 'body_white'], ['hat_white', 'body_white']), null);
});

test('queue: push in order, shift drops the first', () => {
  rewards.set([]);
  pushReward({ theme: 'quests' });
  pushReward({ theme: 'set', set: 'red' });
  assert.equal(rewards.get().length, 2);
  shiftReward();
  assert.deepEqual(rewards.get(), [{ theme: 'set', set: 'red' }]);
  shiftReward();
  assert.deepEqual(rewards.get(), []);
});

const tags = (...t: CoinTag[]) => t.map((tag) => ({ tag, coins: COIN_TAG_COINS[tag] }));

test('matchRewards: questAll among the coin tags queues one `quests`; without it none', () => {
  assert.deepEqual(matchRewards(3, 3, tags('questHits', 'questAll')), [{ theme: 'quests' }]);
  assert.deepEqual(matchRewards(3, 3, tags('daily', 'questMatches', 'questHits')), [], 'every quest but not the completion bonus');
  assert.deepEqual(matchRewards(3, 3, []), []);
  assert.deepEqual(matchRewards(3, 3, undefined), [], 'an older server without coins');
});

test('matchRewards: a level-up and all quests in one match → level first, then quests', () => {
  assert.deepEqual(matchRewards(3, 4, tags('flawless', 'daily', 'questAll')), [{ theme: 'level', from: 3, to: 4 }, { theme: 'quests' }]);
  assert.deepEqual(matchRewards(2, 3, tags('questAll')), [{ theme: 'level', from: 2, to: 3, weapon: 'fire' }, { theme: 'quests' }]);
  assert.deepEqual(matchRewards(3, 4, tags('daily')), [{ theme: 'level', from: 3, to: 4 }]);
  rewards.set([]);
  matchRewards(3, 4, tags('questAll')).forEach(pushReward);
  assert.deepEqual(rewards.get().map((r) => r.theme), ['level', 'quests'], 'the queue shows them in that order');
  rewards.set([]);
});

test('quests page: the three quests in the lobby order, the day total = the four COIN_TAG_COINS', () => {
  assert.deepEqual(QUEST_ROWS.map((r) => r.tag), ['daily', 'questMatches', 'questHits']);
  assert.equal(QUEST_DAY_COINS, COIN_TAG_COINS.daily + COIN_TAG_COINS.questMatches + COIN_TAG_COINS.questHits + COIN_TAG_COINS.questAll);
});

test('share: fixed site, ref code, sentence then link', () => {
  assert.equal(shareLink('share-wpm'), 'https://typewizard.games/?ref=share-wpm');
  assert.equal(shareMessage('I typed 42 WPM.', 'share-wpm'), 'I typed 42 WPM. https://typewizard.games/?ref=share-wpm');
});
