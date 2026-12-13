/**
 * One requestAnimationFrame loop for the whole page: the Pixi stage (client.ts) and every DOM animation outside it (the
 * lobby's magic circle, the floating island, the wizard pictures), instead of one loop each.
 *
 * - Each subscriber says how often it wants to run (`rate`, frames per second, asked every frame): `Infinity` for every
 *   frame, `IDLE_FPS` for slow decoration, 0 to sleep. docs/SPEC-pacing-blend-figures.md §1: it runs once per N screen
 *   refreshes, N = round(the screen's refresh rate ÷ rate) (ui/framePacer.ts), so the spacing between its frames is one
 *   value; subscribers with the same N run on the same refreshes, so pieces that move together (the island under the
 *   wizard) never drift a frame apart. Refreshes are counted from the rAF timestamps: when the browser is late, the
 *   refreshes it skipped still count (a heavy page runs on every callback rather than every other one).
 * - `focused` is false while the window is in the background (another window has focus, or the tab is hidden): idle
 *   decoration can return 0 then and cost nothing. The loop itself stops when nobody is subscribed. The same state is
 *   put on <html data-background> so CSS animations can pause too (styles.css, the lobby backdrop).
 * - The refresh rate is the floor of the loop's own rAF intervals (load only makes them longer), measured again whenever
 *   the tab comes back to the front or the window is resized or moved (it may be on another screen now).
 */
import { FramePacer, type Rate } from './framePacer.js';

/** Slow, ambient motion (floating, bobbing, turning rings): smooth enough, a fraction of a 120/144 Hz screen's frames. */
export const IDLE_FPS = 30;

const pacer = new FramePacer();
let raf = 0;
// Starts from visibility only: a page opened without focus (a headless screenshot) still counts as in front until a
// real blur.
let focused = typeof document === 'undefined' ? true : !document.hidden;
let screenX = 0;
let screenY = 0;

function tick(now: number): void {
  raf = 0;
  // no event says the window moved (perhaps to another screen): look at its position
  if (window.screenX !== screenX || window.screenY !== screenY) {
    screenX = window.screenX;
    screenY = window.screenY;
    pacer.meter.reset();
  }
  pacer.tick(now, focused);
  if (pacer.size) raf = requestAnimationFrame(tick);
  else pacer.meter.pause();
}

function refocus(): void {
  focused = document.hasFocus() && !document.hidden;
  // styles.css pauses the lobby backdrop's CSS animations (clouds, sky) under this flag
  document.documentElement.toggleAttribute('data-background', !focused);
}

if (typeof window !== 'undefined') {
  screenX = window.screenX;
  screenY = window.screenY;
  addEventListener('focus', refocus);
  addEventListener('blur', refocus);
  addEventListener('resize', () => pacer.meter.reset());
  document.addEventListener('visibilitychange', () => {
    refocus();
    if (!document.hidden) pacer.meter.reset();
  });
}

/** Run `fn(now)` on the shared loop at `rate`; returns the unsubscribe. `now` is the rAF timestamp (ms). */
export function onFrame(fn: (now: number) => void, rate: Rate = (f) => (f ? IDLE_FPS : 0)): () => void {
  const off = pacer.add(fn, rate);
  if (!raf) raf = requestAnimationFrame(tick);
  return () => {
    off();
    if (!pacer.size && raf) {
      cancelAnimationFrame(raf);
      raf = 0;
      pacer.meter.pause();
    }
  };
}

/** What `rate` gets right now (scripts/perf.mjs): the measured refresh rate and the divisor N. */
export function pacing(rate: Rate): { hz: number; n: number } {
  return { hz: pacer.meter.hz, n: pacer.divisor(rate(focused)) };
}
