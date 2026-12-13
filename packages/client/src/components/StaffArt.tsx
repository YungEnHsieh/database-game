import type { WeaponId } from '@typewizard/shared';
import { spriteUrl } from '../assets/load.js';
import { STAFF_CANVAS, STAFF_FILES, STAFF_SKIN_CORES, STAFF_SKIN_FILES } from '../scene/staffArt.js';

/**
 * docs/SPEC-wizard-locker.md §6.1: one weapon's whole staff, upright, `height` css px tall (the canvas's own w : h).
 * docs/SPEC-starry-staff.md: `skin` (a weapon skin id with a painted staff) shows that staff instead.
 */
export function StaffArt({ weapon, height, skin }: { weapon: WeaponId; height: number; skin?: string }) {
  const file = skin && Object.hasOwn(STAFF_SKIN_FILES, skin) ? STAFF_SKIN_FILES[skin]! : STAFF_FILES[weapon];
  // docs/SPEC-starry-staff.md §7: a skin staff's core lies over it (same canvas)
  const core = skin && Object.hasOwn(STAFF_SKIN_CORES, skin) ? STAFF_SKIN_CORES[skin]!.file : null;
  // docs/SPEC-amethyst-staff.md: an orb floats behind the staff
  const behind = !!(skin && STAFF_SKIN_CORES[skin]?.orb);
  const size = { height, width: (height * STAFF_CANVAS.w) / STAFF_CANVAS.h };
  if (!core) return <img src={spriteUrl(file)} alt="" draggable={false} class="block flex-none" style={size} />;
  return (
    <span class="relative block flex-none" style={size}>
      {behind && <img src={spriteUrl(core)} alt="" draggable={false} class="absolute inset-0 block size-full" />}
      <img src={spriteUrl(file)} alt="" draggable={false} class="absolute inset-0 block size-full" />
      {!behind && <img src={spriteUrl(core)} alt="" draggable={false} class="absolute inset-0 block size-full" />}
    </span>
  );
}

/** docs/SPEC-starry-staff.md: whether weapon skin `id` has its staff painted. */
export const hasSkinStaff = (id: string): boolean => Object.hasOwn(STAFF_SKIN_FILES, id);
