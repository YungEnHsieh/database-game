/**
 * docs/SPEC-ref-tracking.md §1.2–§1.3 (docs/SPEC-visit-funnel.md §1.1: + ready / enter, `ms`, `b`): the body of POST /api/visit (client visit.ts → server db/visits.ts) and the rules both
 * sides check. Short keys like /api/client-error; no user id, no name, no full referrer.
 */

/** docs/SPEC-visit-funnel.md §1.1: page opened, playable (account + Pixi ready), first splash gesture, start pressed. */
export type VisitKind = 'land' | 'ready' | 'enter' | 'start';
/** docs/SPEC-visit-funnel.md §1.1–§1.2: `ms` is an integer in [0, VISIT_MS_MAX] or absent. */
export const VISIT_MS_MAX = 3_600_000;

export interface VisitPayload {
  e: VisitKind;
  /** tw.clientId (16 hex); absent when localStorage is unavailable. */
  c?: string;
  /** 1 = the id was created by this page load (a new browser). */
  n: 0 | 1;
  /** §1.1 ref code (land only). */
  r?: string;
  /** The referrer's host name (land only). */
  h?: string;
  /** maskPath(location.pathname). */
  p: string;
  /** 1 = a touch-primary device. */
  t: 0 | 1;
  /** The client's version. */
  v: string;
  /** docs/SPEC-visit-funnel.md §1.1: ms since this page load began (Math.round(performance.now())); absent when not an integer in range. */
  ms?: number;
  /** docs/SPEC-visit-funnel.md §1.1: 1 = the tab was hidden at some point between `land` and this event (ready only). */
  b?: 0 | 1;
}

/** §1.1: a ref code (after lowercasing on the client; the server checks it as sent). */
export const REF_CODE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
/** §1.3: a referrer host as stored. */
export const REF_HOST = /^[a-z0-9.-]{1,60}$/;
