import { enableTrialWeapons } from '@typewizard/shared';

/**
 * docs/SPEC-star-staff.md: the report shows whatever the databases hold, the trial weapons' balance runs included — so they
 * are always on here. Imported first by report.ts, so WEAPON_IDS is complete before any module reads it.
 */
enableTrialWeapons();
