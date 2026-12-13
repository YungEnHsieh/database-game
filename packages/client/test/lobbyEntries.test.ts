/**
 * docs/SPEC-newcomer-lobby.md §1.4, docs/SPEC-no-newcomer-gates.md §1.1: the lobby's entry table — slots only, no unlocks.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOBBY_ENTRIES, TOP_ICONS_MAX } from '../src/lobbyEntries.js';

test('the table: every entry has a slot and nothing else (no unlock, no stand-in)', () => {
  for (const [id, e] of Object.entries(LOBBY_ENTRIES)) assert.deepEqual(Object.keys(e), ['slot'], id);
  assert.equal(LOBBY_ENTRIES.weapon.slot, LOBBY_ENTRIES.character.slot);
  assert.ok(!('joinCode' in LOBBY_ENTRIES), 'the room-code stand-in is gone: the mode picker joins by code');
});

test('rule 2: at most four icons in the top-right row (the coin count is not one)', () => {
  const icons = Object.entries(LOBBY_ENTRIES).filter(([id, e]) => e.slot === 'topIcons' && id !== 'coins');
  assert.ok(icons.length <= TOP_ICONS_MAX, `${icons.length} icons`);
});
