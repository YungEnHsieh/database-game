/**
 * docs/SPEC-small-window-fit.md §1.1: a screen laid out for a design size shrinks as a whole when its box is smaller. DOM-free
 * (the stage that applies it is ui/FitStage.tsx); test/fit.test.ts.
 */

export interface FitSize {
  w: number;
  h: number;
}

/**
 * The interface's design size, one for every page (so the scale never changes between pages): at or above it nothing
 * is scaled. It is set by the lobby, the tightest page. The spec started from 1320×700; measured there (a guest
 * with a session, so the events panel lists the daily quests), the logo overlapped the circle's ruins and the wizard's
 * hat ran under the events panel. What sets it:
 * - height: the circle's top (its ruins) is H/2 − 298 px from the top and the logo ends at 74 px → H ≥ 2 × (74 + 16 + 298) = 776, rounded up to 780;
 * - width: the wizard reaches W/2 + 418 px and the events panel starts at W − 256 px (it is taller than the wizard's
 *   top) → W ≥ 2 × (418 + 16 + 256) = 1380.
 * Both keep about 16 px of air; at this size the four checks of spec §3.3 hold. When the lobby's layout changes, measure
 * this again; a page that does not fit at this size gets its layout fixed, not a size of its own (spec §1.1).
 */
export const UI_BASE: FitSize = { w: 1380, h: 780 };

/**
 * docs/SPEC-mobile-playable.md §1.2, §1.7: phone mode's design size — 390 px wide, any height (h 0: not limited; a page
 * scrolls itself). A narrower screen (360, 320) shrinks the whole page; a wider one keeps 1 and centres a column of at most
 * PHONE_COLUMN_MAX px (app.tsx).
 */
export const PHONE_UI_BASE: FitSize = { w: 390, h: 0 };
export const PHONE_COLUMN_MAX = 520;

/**
 * k = min(1, w / base.w, h / base.h): how much a screen laid out for `base` shrinks to fit a `w`×`h` box. Never more
 * than 1 (no enlarging). A box not measured yet (0, negative or not a number) counts as large enough (1), so the result
 * is never 0 or negative. A base side of 0 does not limit (PHONE_UI_BASE's height).
 */
export function fitScale(w: number, h: number, base: FitSize): number {
  const sx = Number.isFinite(w) && w > 0 && base.w > 0 ? w / base.w : 1;
  const sy = Number.isFinite(h) && h > 0 && base.h > 0 ? h / base.h : 1;
  return Math.min(1, sx, sy);
}
