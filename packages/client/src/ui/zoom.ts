/**
 * SPEC-guest-name-and-pages §1.3: open a page from the lobby with a View Transition. The pressed card and `Frame`'s
 * panel share the name `page`, so the browser morphs one snapshot into the other on the GPU (styles.css
 * `::view-transition-*`). No API (older Firefox) or reduced motion: just go.
 */
export function openPage(from: HTMLElement, go: () => void): void {
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return go();
  from.style.viewTransitionName = 'page'; // the card unmounts with the lobby, so the name goes with it
  document.startViewTransition(async () => {
    go();
    // Preact renders the route change on a later tick (a timer, not rAF: rendering is held while this runs); a page
    // without `Frame` (/tutorial) stops waiting after a few ticks and the card just fades
    for (let i = 0; i < 10 && !document.querySelector('.panel.frame'); i++) await new Promise((r) => setTimeout(r));
  });
}
