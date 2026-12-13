/** docs/SPEC-bot-human4.md: the human4 body — a shield / teleport word held until a shot, a look after landing, typing in the channel. Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TICK_MS } from '@typewizard/shared';
import { BOT_PROFILES, patchProfile } from '../../src/Bot.js';
import { botVsPassive } from '../support/duel.js';

/** Runs human4 (body patched for the test) against a passive human who shoots it every `everyMs`; records the bot's keys and submits. */
function run(body: object, everyMs: number, ms = 90_000) {
  const live = BOT_PROFILES.human4.body;
  patchProfile(BOT_PROFILES.human4, { body });
  try {
    const t = botVsPassive(50, 'wand', 'human4');
    const keys: { at: number; len: number; channel: boolean }[] = [];
    const submits: { at: number; island: number | null; lastKey: number | null; channel: boolean }[] = [];
    const shotsAtB: number[] = [];
    const lands: number[] = [];
    let lastKey: number | null = null;
    const input = t.room.handleInput.bind(t.room);
    t.room.handleInput = (pid: string, raw: unknown, cts: number, now?: number) => {
      if (pid === t.B.id && typeof raw === 'string') {
        if (raw.length > 0) keys.push({ at: cts, len: raw.length, channel: t.B.teleportTo !== null });
        lastKey = raw.length > 0 ? cts : null;
      }
      input(pid, raw, cts, now);
    };
    const submit = t.room.handleSubmit.bind(t.room);
    t.room.handleSubmit = (pid: string, raw: unknown, cts: number, now?: number) => {
      if (pid === t.B.id) submits.push({ at: cts, island: t.room.islands.find((i) => i.name === raw)?.id ?? null, lastKey, channel: t.B.teleportTo !== null });
      submit(pid, raw, cts, now);
    };
    let next = t.clock.now + everyMs;
    let channel = false;
    t.step(ms, () => {
      if (channel && t.B.teleportTo === null) lands.push(t.clock.now);
      channel = t.B.teleportTo !== null;
      if (t.clock.now >= next && t.A.teleportTo === null) {
        next = t.clock.now + everyMs;
        const target = t.room.islands[t.B.islandId];
        if (target && t.B.teleportTo === null) {
          t.room.handleSubmit(t.A.id, target.name, t.clock.now, t.clock.now);
          shotsAtB.push(t.clock.now);
        }
      }
    });
    t.room.close();
    return { submits, keys, shotsAtB, lands };
  } finally {
    BOT_PROFILES.human4.body = live;
  }
}

test('human4: a held shield / teleport goes out after an enemy shot (or at most maxMs); never a word sent in the channel', () => {
  const reactMs = { median: 400, p10: 300, p90: 500 };
  const r = run({ hold: { shield: 1, teleport: 1, reactMs, maxMs: [1500, 1500] }, preTypeChance: 0 }, 2500);
  const held = r.submits.filter((s) => s.lastKey !== null && s.at - s.lastKey > 600);
  assert(held.length >= 5, `some words held (${held.length} of ${r.submits.length})`);
  for (const s of held) {
    const shot = r.shotsAtB.filter((x) => x > s.lastKey! - TICK_MS && x <= s.at).at(-1);
    const wait = s.at - s.lastKey!;
    // the hold's end: maxMs (1500) at the latest, from the tick the next key was due (a key's time after the last one); a shot
    // before that sends it reactMs (+ rtt/2) after the shot
    assert(wait <= 1500 + 300, `held ${wait} ms: at most maxMs`);
    if (shot !== undefined && wait < 1500 - TICK_MS) assert(s.at - shot >= 250 && s.at - shot <= 1000, `sent ${s.at - shot} ms after the shot`);
  }
  assert(r.submits.every((s) => !s.channel), 'nothing sent during a channel');
});

test('human4: after landing the first key waits afterLandMs; now and then the next shot is typed in the channel and sent once landed', () => {
  // (nobody shoots it: a shot is answered at once, landed or not)
  const wait = run({ afterLandMs: { median: 600, p10: 600, p90: 600 }, preTypeChance: 0, hold: { shield: 0, teleport: 0, reactMs: { median: 400, p10: 300, p90: 500 }, maxMs: [1000, 1000] } }, 1e9);
  assert(wait.lands.length >= 3, `the bot moved (${wait.lands.length} landings)`);
  for (const at of wait.lands) {
    const first = wait.keys.find((k) => k.at >= at);
    if (first) assert(first.at - at >= 600 - TICK_MS, `first key ${first.at - at} ms after landing (afterLandMs 600)`);
  }
  const pre = run({ preTypeChance: 1, afterLandMs: { median: 100, p10: 100, p90: 100 }, hold: { shield: 0, teleport: 0, reactMs: { median: 400, p10: 300, p90: 500 }, maxMs: [1000, 1000] } }, 2000);
  assert(pre.keys.some((k) => k.channel), 'keys typed during a channel');
  assert(pre.submits.every((s) => !s.channel), 'but sent only after landing');
});
