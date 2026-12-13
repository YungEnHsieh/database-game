/**
 * docs/SPEC-mobile-playable.md §1.2: phone mode — the one place that says whether this tab plays as a phone. It follows the
 * touch-primary media query (device.ts `TOUCH`) live, not the width; `?phone=1` / `?phone=0` force it either way for this
 * tab (kept in sessionStorage, so the tab's other pages keep it). It sets `<html data-phone>`, which the `phone:` and
 * `nophone:` Tailwind variants go by (styles.css), and the viewport tag.
 */
import { TOUCH } from '../device.js';
import { Store, useStore } from '../ui/store.js';

/** §1.2: `?phone=1` / `?phone=0` for this tab: the address bar's value when there is one (remembered), else the remembered one. */
function forcedMode(): '1' | '0' | null {
  let v = new URLSearchParams(location.search).get('phone');
  try {
    if (v === '1' || v === '0') sessionStorage.setItem('tw.phone', v);
    else v = sessionStorage.getItem('tw.phone');
  } catch {}
  return v === '1' || v === '0' ? v : null;
}

const forced = forcedMode();
const touch = matchMedia(TOUCH);
const decide = (): boolean => forced === '1' || (forced !== '0' && touch.matches);

/** True in phone mode. */
export const phoneMode = new Store<boolean>(decide());
// a keyboard docked or undocked
touch.addEventListener('change', () => phoneMode.set(decide()));

/**
 * §1.9: the keyboard notice was answered in this tab (sessionStorage `tw.desktopOk`). docs/SPEC-ranked-season.md §5: the lobby's
 * season dialog waits for it, so the two never stack.
 */
export const keyboardNoticeOk = new Store<boolean>(
  (() => {
    try {
      return sessionStorage.getItem('tw.desktopOk') === '1';
    } catch {
      return false;
    }
  })(),
);

/**
 * §1.4: the cap of the labels' counter-scale in phone mode (the desktop's is 1.7). At 390 px wide the world is drawn at
 * 390 / 1600 ≈ 0.244, so an island name (28 units) shows at 28 × 0.244 × 2.3 ≈ 15.7 px.
 */
export const PHONE_LABEL_MAX = 2.3;

/** Re-render on a switch. */
export function usePhone(): boolean {
  return useStore(phoneMode);
}

const DESKTOP_VIEWPORT = 'width=device-width, initial-scale=1.0';
/** viewport-fit=cover: env(safe-area-inset-*) are only non-zero with it (iOS). */
// interactive-widget: Android Chrome shrinks the page when the system keyboard opens (mail reply, room code, word lists), so a
// bottom row stays above it; Safari ignores the key (it has always resized the visual viewport only).
const PHONE_VIEWPORT = 'width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content';
/** In a match: no pinch zoom (Android honours it; iOS ignores user-scalable, the match layer's touch-action covers it). */
const MATCH_VIEWPORT = 'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover';

let inMatch = false;
/** The viewport tag was changed (a desktop that never was a phone keeps index.html's tag untouched). */
let touched = false;
function apply(): void {
  const on = phoneMode.get();
  // `phone:` / `nophone:` (styles.css) and the body's 720 px minimum go by this attribute
  document.documentElement.toggleAttribute('data-phone', on);
  if (!on && !touched) return;
  touched = true;
  document.querySelector('meta[name="viewport"]')?.setAttribute('content', !on ? DESKTOP_VIEWPORT : inMatch ? MATCH_VIEWPORT : PHONE_VIEWPORT);
}
apply();
phoneMode.subscribe(apply);

/** The phone match screen is up (PhoneMatch): lock the viewport's zoom. */
export function setPhoneMatch(on: boolean): void {
  inMatch = on;
  apply();
}
