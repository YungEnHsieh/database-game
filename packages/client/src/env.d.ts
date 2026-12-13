/** Root package.json `version`, injected by vite.config.ts (v2.18.5). */
declare const __APP_VERSION__: string;
/** docs/SPEC-star-staff.md: built / served with STAR_STAFF=1. */
declare const __STAR_STAFF__: boolean;
/** docs/SPEC-wind-staff.md: built / served with WIND_STAFF=1. */
declare const __WIND_STAFF__: boolean;
/** docs/SPEC-asset-tiers.md §1.8: the public/ files of tiers 2 and 3 (paths relative to dist/), from assets/tiers.ts by vite.config.ts. */
declare const __ASSET_TIERS__: Partial<Record<import('./assets/tiers.js').Tier, readonly string[]>>;
