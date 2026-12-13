import type { WeaponId } from '@typewizard/shared';
import { spriteUrl } from '../assets/load.js';
import { WEAPON_ICON_FILE, WEAPON_ICON_ORDER, WEAPON_ICON_PAINTED } from '../ui/weaponIconArt.js';
import { WEAPON_COLOR, hex } from '../theme.js';

/**
 * v2.28.6: a weapon's painted icon (sprites/weapon_icons.png: wand orb, flame, snowflake,
 * v2.32.2 lightning bolt and leaves), `size` CSS px square, drawn
 * smooth. `live` (the picked weapon) adds a soft glow in the weapon's colour.
 */
export function WeaponIcon({ weapon, size, live = false }: { weapon: WeaponId; size: number; live?: boolean }) {
  // docs/SPEC-star-staff.md (trial): no painted star icon yet — the lightning bolt's cell, glowing in the star's colour
  // docs/SPEC-wind-staff.md (trial): nor a wind one — the wand orb's cell, glowing in the wind's colour
  const i = WEAPON_ICON_ORDER.indexOf(weapon === 'star' ? 'thunder' : weapon === 'wind' ? 'wand' : weapon);
  const n = WEAPON_ICON_PAINTED;
  const glow = live ? `filter:drop-shadow(0 0 ${Math.max(2, Math.round(size / 10))}px ${hex(WEAPON_COLOR[weapon])});` : '';
  return (
    <span
      class="inline-block flex-none bg-no-repeat"
      aria-hidden="true"
      style={`width:${size}px;height:${size}px;background-image:url('${spriteUrl(WEAPON_ICON_FILE)}');background-size:${n * size}px ${size}px;background-position:${-i * size}px 0;${glow}`}
    />
  );
}
