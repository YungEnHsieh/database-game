/** CAPS on my own island is a self-cast. Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RAGE_MAX, summarize, type MatchMeta } from '@typewizard/shared';
import { Room } from '../../src/Room.js';
import { scriptedDuel } from '../support/duel.js';

/** v2.37: every weapon's CAPS on its own island is a self-cast (fire / wand here; vine in weapons/vine.test.ts). */
test('fire and wand self-cast', () => {
  const metaOf = (room: Room, now: number) => (room as unknown as { matchMeta(now: number): MatchMeta }).matchMeta(now);

  // 5. Fire self-cast: every island burns, mine included, from my island out; I never burn; B (on a burning island) does;
  //    vines on a burning island are cleared after 1 s (B's seed on my own island; layersCleared credited to me).
  {
    const t = scriptedDuel('fire', 'vine');
    const own = t.room.islands[t.A.islandId]!;
    t.submit(t.B, own.name);
    t.land();
    assert(own.vines[0]?.by === t.B.id && own.vines[0].layers === 1, 'fixture: B seeded my island');
    // v2.39: B's vines wake by standing still — B shields so they sleep (only the burn matters here).
    t.submit(t.B, t.room.islands[t.B.islandId]!.name);
    assert(t.B.rooted === null, 'fixture: B asleep');
    t.A.rage = RAGE_MAX;
    const name = own.name;
    t.submit(t.A, name.toUpperCase());
    const sc = t.ca.all('scorch').at(-1)!;
    assert(t.A.rage === 0 && own.name !== name && t.room.shots.length === 0, 'fire self-cast: rage spent, own island renamed, no shot');
    assert(sc.originIslandId === own.id && sc.items.length === t.room.islands.length && sc.items.find((it) => it.islandId === own.id)?.from === t.clock.now, 'fire self-cast: every island, mine first');
    const hpA = t.A.hp;
    const hpB = t.B.hp;
    t.step(2500);
    assert(t.A.hp === hpA && t.B.hp < hpB, `fire self-cast: A unhurt, B burns (−${hpB - t.B.hp})`);
    assert(own.vines.length === 0, 'fire self-cast: vines cleared under my feet');
    const ra = summarize(t.room.events, metaOf(t.room, t.clock.now)).players.find((p) => p.pid === t.A.id)!;
    assert(ra.layersCleared === 1, `summarize: layersCleared 1 credited to the burner (${ra.layersCleared})`);
  }

  // 6. Wand self-cast: rage spent, nothing else.
  {
    const t = scriptedDuel('wand', 'wand');
    t.A.rage = RAGE_MAX;
    const hpB = t.B.hp;
    t.submit(t.A, t.room.islands[t.A.islandId]!.name.toUpperCase());
    t.step(1000);
    assert(t.A.rage < 1 && t.B.hp === hpB && t.room.shots.length === 0 && !t.room.events.some((e) => e.type === 'scorch'), 'wand self-cast: empty');
  }
  console.log('v2.37 ok — fire / wand self-cast');
});
