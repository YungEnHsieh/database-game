import { enableTrialWeapons, type WeaponId } from '@typewizard/shared';

/**
 * docs/SPEC-star-staff.md: STAR_STAFF=1 at build / dev time lets the star staff be picked; docs/SPEC-wind-staff.md: WIND_STAFF=1
 * the wind staff. Imported first by main.tsx, so WEAPON_IDS is complete before any module reads it.
 */
const on: WeaponId[] = [];
if (__STAR_STAFF__) on.push('star');
if (__WIND_STAFF__) on.push('wind');
if (on.length) enableTrialWeapons(on);
