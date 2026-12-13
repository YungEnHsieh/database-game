import type { Progress } from '../assets/loader.js';
import type { Store } from './store.js';

/** The fill's width transition and the bar's fade (ms); keep in sync with `#splashBar` in index.html. */
const FILL_MS = 150;
const FADE_MS = 300;

/**
 * docs/SPEC-asset-tiers.md §1.3: the start-up progress bar (`#splashBar` in index.html; no text, no number). Until this
 * runs it sweeps back and forth (tier 1: the browser does not report a script's download); from here it shows `done /
 * total` of tier 2's files, growing only. When `complete` resolves it fills, fades out and is hidden; the returned
 * promise resolves then (the start prompt, or the page, comes next).
 */
export function runLoadBar(progress: Store<Progress>, complete: Promise<void>): Promise<void> {
  const bar = document.getElementById('splashBar');
  const fill = bar?.firstElementChild as HTMLElement | null | undefined;
  if (!bar || !fill) return complete;
  let shown = 0;
  const paint = ({ done, total }: Progress) => {
    shown = Math.max(shown, total > 0 ? Math.min(1, done / total) : 1);
    fill.style.width = `${(shown * 100).toFixed(2)}%`;
  };
  // from the sweep straight to the real share (no 150 ms slide from the sweep's band, or the reduced-motion full bar)
  fill.style.transition = 'none';
  bar.dataset.mode = 'fill';
  paint(progress.get());
  void fill.offsetWidth;
  fill.style.transition = '';
  const off = progress.subscribe(paint);
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  return complete.then(async () => {
    off();
    paint({ done: 1, total: 1 });
    await wait(FILL_MS + 50);
    bar.classList.add('out');
    await wait(FADE_MS);
    bar.hidden = true;
  });
}
