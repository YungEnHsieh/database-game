import { SPEAKER_OFF, SPEAKER_ON } from '../audio/wire.js';
import type { Sfx } from '../audio/sfx.js';
import { i18n, type Locale } from '../i18n/index.js';
import type { Store } from './store.js';

/** The splash's two nodes live in index.html (first paint before any script); a missing one is a build error, not a null. */
function $<T extends Element = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as unknown as T;
}

/** Fade-out length (ms); keep in sync with `#splash.out` in index.html. */
const FADE_MS = 300;

/**
 * Click-to-start overlay shown once per page load (v2.5 §3). Browsers keep
 * audio locked until the first gesture, so the splash invites that gesture:
 * the first pointerdown / keydown unlocks audio, starts the lobby music,
 * fades the splash out and hands focus to the nickname field. The key itself
 * is swallowed so it doesn't land in the nickname input.
 */
export class Splash {
  private readonly root = $<HTMLDivElement>('splash');
  private done = false;

  constructor(
    private readonly sfx: Sfx,
    private readonly onDone: () => void,
    /** SPEC-launch-frontend §1.5: the texts follow the language (it may change while the splash is up: the account's setting). */
    locale: Store<Locale>,
    /** docs/SPEC-asset-tiers.md §1.3: the prompt (and the key that starts) waits for this — the lobby's files in, the bar gone. */
    ready: Promise<void>,
    /** docs/SPEC-visit-funnel.md §1.1: called once at the first gesture, before the fade (main.tsx passes visitEnter). */
    private readonly onEnter: () => void = () => {},
  ) {
    const prompt = $<HTMLDivElement>('splashPrompt');
    const hint = $<HTMLDivElement>('splashSound');
    const paint = () => {
      const t = i18n.t.splash;
      prompt.textContent = t.prompt;
      const label = document.createElement('span');
      label.textContent = sfx.isMuted ? t.soundOff : t.soundOn;
      hint.innerHTML = sfx.isMuted ? SPEAKER_OFF : SPEAKER_ON;
      hint.append(label);
    };
    paint();
    sfx.onMuteChange(paint);
    locale.subscribe(paint);
    // Shown only now: the first-paint HTML has no text in any language; and only once the lobby is complete, so the
    // key that starts always opens a whole lobby (a click before does nothing).
    void ready.then(() => {
      prompt.hidden = false;
      window.addEventListener('pointerdown', this.start, true);
      window.addEventListener('keydown', this.start, true);
    });
  }

  private readonly start = (e: Event): void => {
    if (this.done) return;
    this.done = true;
    e.preventDefault();
    e.stopPropagation();
    window.removeEventListener('pointerdown', this.start, true);
    window.removeEventListener('keydown', this.start, true);
    try {
      this.onEnter();
    } catch {
      /* reporting never blocks the splash */
    }
    void this.sfx.resume();
    this.sfx.setMusic('lobby');
    this.root.classList.add('out');
    window.setTimeout(() => {
      this.root.hidden = true;
      this.onDone();
    }, FADE_MS);
  };
}
