import { loader } from '../assets/loader.js';
import { useStore } from '../ui/store.js';

/**
 * docs/SPEC-asset-tiers.md §1.3, §1.4: a game page (a match, the tutorial) opened before its files are in — the start-up bar's
 * twin over tier 3 (`done / total` files, growing only; no text, no number), at the bottom so the match intro stays clear.
 */
export function StageLoadBar() {
  const { done, total } = useStore(loader.progress(3));
  const share = total > 0 ? Math.min(1, done / total) : 0;
  return (
    <div class="pointer-events-none absolute inset-x-0 bottom-16 flex justify-center" aria-hidden="true">
      <div class="relative h-1.5 w-[min(360px,60vw)] overflow-hidden rounded-[3px] bg-fg/15">
        <i class="absolute inset-y-0 left-0 rounded-[3px] bg-gold shadow-[0_0_8px_rgb(245_206_104/0.6)] transition-[width] duration-150 ease-linear" style={{ width: `${(share * 100).toFixed(2)}%` }} />
      </div>
    </div>
  );
}
