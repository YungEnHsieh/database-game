/** Damage scale ×10 (docs/SPEC-scale-x10.md §5). Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PLAYER_MAX_HP, TICK_MS, WEAPONS, VINE_DPS_PER_LAYER, type PlayerState, ATTACK_BASE, scaledDamage } from '@typewizard/shared';
import { settleTick } from '../../src/combat.js';
import { botDuel } from '../support/duel.js';

/** docs/SPEC-scale-x10.md §5: scaledDamage, Lv1 shots deal exactly their power, the vine accumulator at 8 per layer. */
test('damage scale ×10', () => {
  assert(ATTACK_BASE === 100 && PLAYER_MAX_HP === 1500, 'ATTACK_BASE 100 / PLAYER_MAX_HP 1500');
  assert(scaledDamage(140, 100) === 140 && scaledDamage(140, 103) === 144 && scaledDamage(60, 101) === 61, 'scaledDamage rounds power × attack ÷ 100');
  // A Lv1 duel per weapon pair: every hit's own damage (minus the thaw shatter) is the weapon's power, except a killing blow capped by HP.
  for (const [wa, wb] of [['wand', 'fire'], ['frost', 'thunder'], ['vine', 'wand']] as const) {
    const { room, events } = botDuel(41, {}, [70, wa, 70, wb]);
    assert(room.players().every((p) => p.attack === ATTACK_BASE) && room.meta!.players.every((p) => p.attack === ATTACK_BASE), `${wa}/${wb}: attack 100 in state and meta`);
    const shots = new Map(events.flatMap((e) => (e.type === 'shot' ? [[e.shot, e] as const] : [])));
    let hits = 0;
    for (const e of events) {
      if (e.type !== 'shotResult' || e.result !== 'hit') continue;
      const sh = shots.get(e.shot)!;
      const w = WEAPONS[sh.weapon];
      const power = sh.ult || sh.seed ? (w.ult.power ?? w.power) : w.power;
      const own = e.dmg - (e.shatter ?? 0);
      const kill = events.some((d) => d.type === 'death' && d.t === e.t && d.pid === e.victim);
      assert(own === power || (kill && own < power), `${sh.weapon}${sh.ult ? ' ult' : ''}: hit ${own} ≠ power ${power}`);
      hits++;
    }
    assert(hits > 5, `${wa}/${wb}: only ${hits} hits`);
  }
  // Vine DoT: 1 layer for 1 s in 20 ticks = exactly VINE_DPS_PER_LAYER (6, docs/SPEC-vine-buff.md), no float drift; attack 103 → 6.18/s → 6 in 1 s.
  for (const [atk, want] of [[100, 6], [103, 6]] as const) {
    const s = { id: 'v', alive: true, rage: 0, frostStacks: 0, frozenBy: null, frozenUntil: 0 } as unknown as PlayerState;
    const island = { vines: [{ by: 'o', layers: 1 }], scorches: [] } as unknown as Parameters<typeof settleTick>[1];
    const acc = { scorch: 0, vine: new Map<string, number>() };
    let dealt = 0;
    for (let i = 0; i < 1000 / TICK_MS; i++) dealt += settleTick(s, island, acc, TICK_MS, i * TICK_MS, () => true, () => atk).vine.reduce((n, v) => n + v.dmg, 0);
    assert(VINE_DPS_PER_LAYER === 6 && dealt === want, `vine 1 layer 1 s at attack ${atk}: ${dealt} (want ${want})`);
  }
  console.log('scale-x10 ok — scaledDamage, Lv1 hits = power, vine 6 per layer per second');
});
