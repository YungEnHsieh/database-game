import { useEffect } from 'preact/hooks';
import { useServices } from '../services.js';
import type { Sfx } from './sfx.js';

/** What counts as a pressable control for the global click sound. */
const CLICKABLE = 'button, a[href], [role="button"], [role="tab"], summary, select, label, input[type="checkbox"], input[type="radio"]';

/**
 * Every click on a control plays 'click', unless its handler already played a sound of its own
 * (Sfx.playCount moved during the click) or the control sits inside `data-sfx="none"`. Call once at startup.
 */
export function wireUiClicks(sfx: Sfx): void {
  let before = -1;
  // Capture on window runs before the element's own handler; bubble on window runs after it.
  window.addEventListener('click', () => (before = sfx.playCount), true);
  window.addEventListener('click', (e) => {
    const el = e.target instanceof Element ? e.target.closest(CLICKABLE) : null;
    if (!el || el.closest('[data-sfx="none"]') || el.getAttribute('aria-hidden') === 'true') return;
    if (sfx.playCount !== before) return;
    sfx.play('click');
  });
}

/** 'panelOpen' when a panel mounts (closing has no sound). */
export function usePanelSfx(): void {
  const { sfx } = useServices();
  useEffect(() => {
    sfx.play('panelOpen');
  }, []);
}
