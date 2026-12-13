/** docs/SPEC-bot-looks.md: a fill bot's name and looks by its level. Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COLOR_SLOTS, GUEST_HANDLE_PREFIX, SHOP_BY_ID, WEAPON_IDS, WIZARD_COLORS, fitsSlot, validateHandle, type WeaponSkinData } from '@typewizard/shared';
import { randomBotName } from '../../src/bot/names.js';
import { randomBotLooks } from '../../src/bot/looks.js';

test('bot names: valid handles or guest names, never a nick in the room; guests more often at a low level', () => {
  const seen = new Set<string>();
  let guestsLow = 0;
  let guestsHigh = 0;
  for (let i = 0; i < 4000; i++) {
    const level = i % 2 ? 2 : 25;
    const n = randomBotName(['ava', 'Mochi'], level);
    seen.add(n.toLowerCase());
    assert(n.toLowerCase() !== 'ava' && n.toLowerCase() !== 'mochi', `not a nick in the room (${n})`);
    if (n.startsWith(GUEST_HANDLE_PREFIX)) {
      assert(/^Guest_[0-9A-F]{6}$/.test(n), `a guest name as the server makes them (${n})`);
      if (level < 5) guestsLow++;
      else guestsHigh++;
    } else assert.equal(validateHandle(n), null, `a valid handle (${n})`);
  }
  assert(seen.size > 300, `many different names (${seen.size})`);
  assert(guestsLow > 450 && guestsLow < 750 && guestsHigh < 100, `guests by level: Lv 2 ${guestsLow} / 2000, Lv 25 ${guestsHigh} / 2000`);
});

test('bot looks: nothing below Lv 5 but colours; dressed more often higher up; only listed items of its level, each in its slot', () => {
  for (let i = 0; i < 300; i++) {
    const c = randomBotLooks(1 + (i % 4));
    assert(c.hat === null && c.body === null && c.teleport === null && c.shield === null && Object.keys(c.weaponSkins).length === 0 && c.frame === null, `Lv < 5: plain (${JSON.stringify(c)})`);
  }
  const dressed = (level: number) => {
    let n = 0;
    for (let i = 0; i < 1000; i++) {
      const c = randomBotLooks(level);
      if (c.hat || c.body) n++;
      for (const slot of ['hat', 'body', 'teleport', 'shield'] as const) {
        const id = c[slot];
        if (id === null) continue;
        const item = SHOP_BY_ID[id]!;
        assert(fitsSlot(slot, id) && !item.unlisted && item.price !== null && item.level <= level, `Lv ${level}: ${slot} ${id} listed, of its level`);
      }
      for (const w of WEAPON_IDS) {
        const id = c.weaponSkins[w];
        if (id) assert(fitsSlot('weaponSkin', id) && (SHOP_BY_ID[id]!.data as WeaponSkinData).weapon === w && SHOP_BY_ID[id]!.level <= level, `Lv ${level}: ${w} skin ${id}`);
      }
      for (const slot of COLOR_SLOTS) if (c[slot] !== null) assert(c[slot]! in WIZARD_COLORS[slot], `Lv ${level}: ${slot} ${c[slot]}`);
      assert.equal(c.frame, null, 'no frame');
    }
    return n / 1000;
  };
  const mid = dressed(12);
  const high = dressed(30);
  assert(mid > 0.5 && mid < 0.7 && high > 0.83, `dressed: Lv 12 ${mid}, Lv 30 ${high}`);
  // the colours cost nothing: about six in ten bots at any level
  for (const level of [1, 30]) {
    let n = 0;
    for (let i = 0; i < 2000; i++) {
      const c = randomBotLooks(level);
      if (c.tone !== null || c.eyes !== null) n++;
    }
    assert(n / 2000 > 0.55 && n / 2000 < 0.65, `Lv ${level}: recoloured ${n / 2000}`);
  }
});
