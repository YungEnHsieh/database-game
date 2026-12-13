/** docs/SPEC-wind-staff.md (trial): the wind staff blows a fan of wind whose front hits whoever it passes, harder up close. Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RAGE_MAX, TELEPORT_DELAY_MS, WEAPONS, gustPower, scaledDamage, type Island } from '@typewizard/shared';
import { scriptedDuel } from '../support/duel.js';

const W = WEAPONS.wind;
const G = W.gust!;

/**
 * A duel with the islands laid out by hand: A at (200, 450) blowing towards B at (900, 450) (700 away: the front is there
 * 700 ms after the shot); `cone` (1300, 480) in the fan, 1100 away; `near` (500, 470) in the fan, 300 away; `aside` (900, 850)
 * out of it; any other island parked far out of it. (The front is at a distance d after d / G.speed seconds.)
 */
function laidOut(weaponB: 'wand' | 'wind' = 'wand') {
  const t = scriptedDuel('wind', weaponB);
  const isl = t.room.islands;
  const a = isl[t.A.islandId]!;
  const b = isl[t.B.islandId]!;
  const rest = isl.filter((i) => i !== a && i !== b);
  assert(rest.length >= 3, 'a duel map has room for three more islands');
  const put = (i: Island, x: number, y: number) => {
    i.x = x;
    i.y = y;
  };
  put(a, 200, 450);
  put(b, 900, 450);
  const [cone, near, aside, ...parked] = rest as [Island, Island, Island, ...Island[]];
  put(cone, 1300, 480);
  put(near, 500, 470);
  put(aside, 900, 850);
  parked.forEach((i, k) => put(i, 150 + k * 120, 120));
  const dmgAt = (d: number, ult = false) => scaledDamage(gustPower(W, d, ult), t.A.attack);
  return { ...t, cone, near, aside, dmgAt };
}

test('wind staff: the damage falls with distance, whole up to near, minMul from far on', () => {
  assert.equal(gustPower(W, 0, false), W.power);
  assert.equal(gustPower(W, G.near, false), W.power);
  assert.equal(gustPower(W, G.far, false), W.power * G.minMul);
  assert.equal(gustPower(W, 5000, false), W.power * G.minMul, 'no range limit: the least damage on and on');
  const mid = (G.near + G.far) / 2;
  assert(Math.abs(gustPower(W, mid, false) - W.power * (1 + G.minMul) / 2) < 1e-9, 'linear in between');
  assert.equal(gustPower(W, 0, true), W.ult.power, 'the ultimate: its own power, the same curve');
  assert.equal(gustPower(WEAPONS.wand, 900, false), WEAPONS.wand.power, 'other weapons: no falloff');
});

test('wind staff: the front hits B when it passes them, for the damage of their distance', () => {
  const t = laidOut();
  const hp = t.B.hp;
  const at = t.clock.now;
  t.submit(t.A, t.room.islands[t.B.islandId]!.name);
  const shot = t.ca.all('shot')[0]!.shot;
  assert.deepEqual(shot.gust && { deg: shot.gust.deg, speed: shot.gust.speed }, { deg: G.deg, speed: G.speed });
  const reach = (d: number) => Math.round((d / G.speed) * 1000);
  assert.equal(shot.arriveAt - at, reach(700), 'arriveAt: when the front reaches the typed island');
  t.step(reach(700) - 100);
  assert.equal(t.B.hp, hp, 'not yet: the front is short of B');
  t.land();
  assert.equal(hp - t.B.hp, t.dmgAt(700), 'hit for the damage 700 away');
  const r = t.ca.all('shotResult').at(-1)!;
  assert.equal(r.result, 'hit');
  assert.equal(r.dmg, t.dmgAt(700), 'the result carries the real damage');
});

test('wind staff: a teleport out of the fan before the front arrives dodges it; one into the fan ahead of it does not', () => {
  // out of the fan
  {
    const t = laidOut();
    const hp = t.B.hp;
    t.submit(t.A, t.room.islands[t.B.islandId]!.name);
    t.submit(t.B, t.aside.name);
    t.land();
    assert.equal(t.B.islandId, t.aside.id, 'B landed aside');
    assert.equal(t.B.hp, hp, 'missed');
    assert.equal(t.ca.all('shotResult').at(-1)!.result, 'dodged');
  }
  // into the fan, further out: the front catches B there (1100 away: the least damage)
  {
    const t = laidOut();
    const hp = t.B.hp;
    t.submit(t.A, t.room.islands[t.B.islandId]!.name);
    t.submit(t.B, t.cone.name);
    t.land();
    assert.equal(t.B.islandId, t.cone.id);
    assert.equal(hp - t.B.hp, t.dmgAt(Math.hypot(1100, 30)), 'hit where B went, for that distance');
  }
  // into the fan behind the front: it has passed there already
  {
    const t = laidOut();
    const hp = t.B.hp;
    t.submit(t.A, t.room.islands[t.B.islandId]!.name);
    t.step(Math.ceil((350 / G.speed) * 1000)); // the front is ~350 out: past `near` (300)
    t.submit(t.B, t.near.name);
    t.step(TELEPORT_DELAY_MS + 50); // B lands on `near` before the front reaches B's old island (700)
    assert(t.clock.now - t.ca.all('shot')[0]!.shot.launchAt < (700 / G.speed) * 1000, 'B landed before the front reached 700');
    assert.equal(t.B.islandId, t.near.id);
    t.land();
    assert.equal(t.B.hp, hp, 'the front had passed `near` and B was gone from where it was going');
  }
});

test('wind staff: a shield blocks the gust; the ultimate is 60° wide and stronger', () => {
  {
    const t = laidOut();
    const hp = t.B.hp;
    t.submit(t.B, t.room.islands[t.B.islandId]!.name); // shield
    t.submit(t.A, t.room.islands[t.B.islandId]!.name);
    t.land();
    assert.equal(t.B.hp, hp);
    assert.equal(t.ca.all('shotResult').at(-1)!.result, 'blocked');
  }
  {
    const t = laidOut();
    t.A.rage = RAGE_MAX;
    const hp = t.B.hp;
    t.submit(t.A, t.room.islands[t.B.islandId]!.name.toUpperCase());
    const shot = t.ca.all('shot')[0]!.shot;
    assert.equal(shot.ult, true);
    assert.equal(shot.gust!.deg, G.ultDeg);
    // B steps 25° off the line (inside 60°, outside 20°)
    const off = Math.tan((25 * Math.PI) / 180) * 700;
    t.aside.y = 450 + off;
    t.submit(t.B, t.aside.name);
    t.land();
    assert.equal(t.B.islandId, t.aside.id);
    assert.equal(hp - t.B.hp, t.dmgAt(Math.hypot(700, off), true), 'the wide gale still caught B');
  }
});

test('wind staff: the ultimate pins — no teleport for pinMs (a channel in progress is cancelled); shooting still works', () => {
  const pin = W.ult.pinMs!;
  assert(pin > 0, 'the ultimate pins');
  // hit while standing: B cannot teleport until it runs out
  {
    const t = laidOut();
    t.A.rage = RAGE_MAX;
    t.submit(t.A, t.room.islands[t.B.islandId]!.name.toUpperCase());
    t.land();
    const hitAt = t.clock.now;
    assert(t.B.pinnedUntil! > hitAt && t.B.pinnedUntil! <= hitAt + pin, `pinned for pinMs (${t.B.pinnedUntil! - hitAt} ms left)`);
    const home = t.B.islandId;
    t.submit(t.B, t.aside.name);
    t.step(TELEPORT_DELAY_MS + 100);
    assert.equal(t.B.islandId, home, 'no teleport while pinned');
    assert(t.cb.all('feedback').some((f) => f.kind === 'pinned'), 'told why');
    // B can still shoot back
    const hpA = t.A.hp;
    t.submit(t.B, t.room.islands[t.A.islandId]!.name);
    t.land();
    assert(t.A.hp < hpA, 'B still shoots while pinned');
    t.step(pin);
    t.submit(t.B, t.aside.name);
    t.step(TELEPORT_DELAY_MS + 100);
    assert.equal(t.B.islandId, t.aside.id, 'teleports again once the pin is over');
  }
  // hit mid-channel (into the fan): the channel is cancelled, B stays
  {
    const t = laidOut();
    t.A.rage = RAGE_MAX;
    t.submit(t.A, t.room.islands[t.B.islandId]!.name.toUpperCase());
    t.step(Math.round((700 / G.speed) * 1000) - TELEPORT_DELAY_MS / 2); // B starts a teleport the front catches mid-channel
    const home = t.B.islandId;
    t.submit(t.B, t.cone.name);
    t.land();
    t.step(TELEPORT_DELAY_MS);
    assert.equal(t.B.islandId, home, 'the channel was cancelled');
    assert(t.B.pinnedUntil! > 0, 'and B is pinned');
  }
});
