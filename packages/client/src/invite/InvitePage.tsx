/**
 * docs/SPEC-invite-page.md §1.3: the invite page — Sealed → Opening → Opened. Opening is CSS transitions keyed off
 * `data-state` (invite.css); this component only moves the state and keeps focus sensible. The language lives beside the
 * state, so switching it never replays the opening.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Locale } from '@typewizard/shared';
import { INVITE_LOCALE_NAMES, type InviteDict } from '../i18n/invite.zh-TW.js';
import { Envelope } from './Envelope.js';
import { INVITE_ART, OPEN_MS } from './config.js';
import { Letter } from './Letter.js';
import { ShareSection } from './ShareDialog.js';
import { HTML_LANG, LANG_KEY, LOCALES, inviteDict } from './locale.js';

export type InviteState = 'sealed' | 'opening' | 'opened';

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

function LanguageSwitcher({ t, locale, onPick }: { t: InviteDict; locale: Locale; onPick: (l: Locale) => void }) {
  return (
    <div class="inv-lang" role="group" aria-label={t.langLabel}>
      {LOCALES.map((l) => (
        <button key={l} type="button" class="inv-lang-btn" lang={HTML_LANG[l]} aria-pressed={l === locale} onClick={() => onPick(l)}>
          {INVITE_LOCALE_NAMES[l]}
        </button>
      ))}
    </div>
  );
}

export function InvitePage({ initialLocale }: { initialLocale: Locale }) {
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const [state, setState] = useState<InviteState>('sealed');
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const envelopeRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const t = inviteDict(locale);

  useEffect(() => {
    document.documentElement.lang = HTML_LANG[locale];
    document.title = t.pageTitle;
  }, [locale, t]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const pickLocale = (l: Locale) => {
    setLocale(l);
    try {
      localStorage.setItem(LANG_KEY, l); // the game's own pick (prefs.ts), so the lobby opens in it too
    } catch {
      /* storage off: this page only */
    }
  };

  const read = (focus: boolean) => {
    clearTimeout(timer.current);
    setState('opened');
    window.scrollTo(0, 0);
    if (focus) requestAnimationFrame(() => headingRef.current?.focus({ preventScroll: true }));
  };
  const open = () => {
    if (state !== 'sealed') return; // Opening ignores further presses
    if (reducedMotion()) return read(true);
    setState('opening');
    timer.current = setTimeout(() => read(true), OPEN_MS);
  };
  const reseal = () => {
    clearTimeout(timer.current);
    setState('sealed');
    window.scrollTo(0, 0);
    requestAnimationFrame(() => envelopeRef.current?.focus({ preventScroll: true }));
  };

  return (
    <div class="inv-page" data-state={state}>
      <div
        class="inv-bg"
        data-art={INVITE_ART.background.length ? '' : undefined}
        style={INVITE_ART.background.length ? { backgroundImage: INVITE_ART.background.map((u) => `url("${u}")`).join(', ') } : undefined}
        aria-hidden="true"
      />
      <div class="inv-top">
        <LanguageSwitcher t={t} locale={locale} onPick={pickLocale} />
      </div>
      {state !== 'opened' ? (
        <main class="inv-stage">
          {INVITE_ART.logo ? <img class="inv-stage-logo" src={INVITE_ART.logo} alt="TypeWizard" /> : <p class="inv-logo-text">TypeWizard</p>}
          <p class="inv-hint">{t.sealed.hint}</p>
          <Envelope t={t} onOpen={open} busy={state === 'opening'} buttonRef={envelopeRef} />
          <p class="inv-tap" aria-hidden="true">{t.sealed.tap}</p>
        </main>
      ) : (
        <main class="inv-read">
          <Letter t={t} locale={locale} headingRef={headingRef} />
          <ShareSection t={t} onReseal={reseal} />
        </main>
      )}
    </div>
  );
}
