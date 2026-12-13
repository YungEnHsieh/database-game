import { enableTrialWeapons, type WeaponId } from '@typewizard/shared';

/**
 * docs/SPEC-star-staff.md: STAR_STAFF=1 lets the star staff be picked on this server; docs/SPEC-wind-staff.md: WIND_STAFF=1 the
 * wind staff. Imported first by index.ts, so WEAPON_IDS is complete before any module reads it.
 */
const on: WeaponId[] = [];
if (process.env.STAR_STAFF === '1') on.push('star');
if (process.env.WIND_STAFF === '1') on.push('wind');
if (on.length) enableTrialWeapons(on);
