import { cn } from 'cn';
import { useEffect, useRef, useState } from 'preact/hooks';
import { useLocation } from 'wouter-preact';
import { PROVIDER_ICON, ProviderButtons } from '../account/AccountMenu.js';
import { type Account, NO_ACCOUNT } from '../account/model.js';
import { SignInHint } from '../account/SignInHint.js';
import { PROVIDER_NAME, type Me, type ProviderId } from '../auth.js';
import { BackToLobby, Frame } from '../components/Frame.js';
import { TapWhy } from '../components/TapWhy.js';
import { VERSION } from '../components/Nav.js';
import { SET_ICO, SET_LABEL, SET_SMALL, SWITCH_OFF, SWITCH_ON, SfxTest, SoundRows, ToggleRow } from '../components/SoundButtons.js';
import { HTML_LANG, LANGUAGE_LABEL, LOCALE_NAMES, LOCALES, staticPageUrl, useT, type Locale } from '../i18n/index.js';
import { platform } from '../platform.js';
import { useServices } from '../services.js';
import { parseCredits, type Inline } from '../ui/creditsDoc.js';
import { useStore } from '../ui/store.js';

const SFX_TEST = new URLSearchParams(location.search).get('sfxtest') === '1';

/**
 * `/settings` (spec v2.18.5 §4; SPEC-settings-page §1.1): 聲音, 遊戲 (next-name preview, the tutorial again), 介面 (language),
 * 帳號 (a full account's name, sign-in methods and log out; a guest's name and sign-in buttons), 危險區 (delete), then
 * version / privacy / credits. Every row is icon, title + hint, one control on the right. Esc goes back.
 */
const ROW = 'flex items-center gap-3 border-b-2 border-rule px-0.5 py-2.5';
const H4 = 'mt-4 mb-2 text-xs font-semibold tracking-[1.5px] text-muted uppercase first:mt-0';
// docs/SPEC-mobile-playable.md §1.7: on a phone each footer link is a thumb's height
const FOOT_LINK = 'text-muted no-underline hover:text-fg hover:underline phone:inline-flex phone:min-h-11 phone:items-center';
/** §1.7: a button on a phone is at least a thumb's height (44 px) */
const PHONE_BTN = 'phone:min-h-11';
/** v2.33: a language button (each language named in itself; the current one lit like a switch that is on). */
const LANG_BTN = 'focus-ring h-8 flex-none cursor-pointer rounded-xs border-2 px-2.5 font-game text-[13px] font-bold phone:h-11';
const LANG_ID: Record<Locale, string> = { 'zh-TW': 'langZh', en: 'langEn' };
const RULE = 'flex-1 border-t-2 border-rule';
const DANGER_BTN = 'btn-plain text-enemy phone:min-h-11';

/** The credits files (served next to the game's assets): the two full records the official site links to, and the short one for players shown in the panel. */
const CREDITS = { art: '/assets/CREDITS-art.md', audio: '/assets/CREDITS-audio.md' } as const;
const CREDITS_SHORT = '/assets/CREDITS.md';

const CREDITS_TH = 'border-b-2 border-rule px-2 py-1.5 align-bottom font-semibold text-muted';
const CREDITS_TD = 'border-b border-rule px-2 py-1.5 align-top';
/** a credits line's marks: `code` as a file name, **bold**, *italic*; everything is text, nothing is a link */
const inline = (parts: Inline[]) =>
  parts.map((p, i) =>
    p.kind === 'code' ? (
      <code key={i} class="rounded-xs bg-[rgb(120_90_40/0.1)] px-1 font-mono text-[0.92em]">
        {p.text}
      </code>
    ) : p.kind === 'bold' ? (
      <b key={i}>{p.text}</b>
    ) : p.kind === 'em' ? (
      <i key={i}>{p.text}</i>
    ) : (
      p.text
    ),
  );

/**
 * docs/SPEC-embed-crazygames.md §1.4: where credits may not be links (`platform.creditsLinks` false), the file's text is
 * shown inside the settings panel, laid out from ui/creditsDoc.ts — all text, so the addresses in it cannot be clicked.
 */
function CreditsText() {
  const t = useT();
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    fetch(CREDITS_SHORT)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((s) => live && setText(s))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, []);
  if (failed || text === null) return <p id="creditsText" class="m-0 text-[13px] text-muted">{failed ? t.common.loadFailed : ''}</p>;
  return (
    <div id="creditsText" class="flex flex-col gap-2.5 text-[13px] leading-relaxed text-fg select-text [overflow-wrap:anywhere]">
      {parseCredits(text).map((b, i) =>
        b.kind === 'heading' ? (
          // the file's own title repeats the panel's
          b.level === 1 ? null : (
            <h5 key={i} class="m-0 mt-2 border-b-2 border-rule pb-1 font-game text-[15px] font-bold">
              {inline(b.text)}
            </h5>
          )
        ) : b.kind === 'para' ? (
          <p key={i} class="m-0">
            {inline(b.text)}
          </p>
        ) : b.kind === 'list' ? (
          <ul key={i} class="m-0 flex list-disc flex-col gap-1 pl-5">
            {b.items.map((it, k) => (
              <li key={k}>{inline(it)}</li>
            ))}
          </ul>
        ) : (
          <table key={i} class="w-full border-collapse text-left text-xs">
            <thead>
              <tr>
                {b.head.map((c, k) => (
                  <th key={k} class={CREDITS_TH}>
                    {inline(c)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r, k) => (
                <tr key={k} class="even:bg-[rgb(120_90_40/0.06)]">
                  {r.map((c, m) => (
                    <td key={m} class={CREDITS_TD}>
                      {inline(c)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        ),
      )}
    </div>
  );
}

/** The account rows' icon: a person's outline. */
const PersonIcon = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
    <circle cx="12" cy="8" r="4" />
    <path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7" />
  </svg>
);

/** SPEC-settings-page §1.4: a full account — the name (docs/SPEC-shop-wizard-redo.md §3: no rename for now), one row per sign-in method, link another, log out. */
function AccountRows({ account, me, providers }: { account: Account; me: Me; providers: ProviderId[] }) {
  const t = useT();
  const ids = me.identities;
  const linked = new Set(ids.map((i) => i.provider));
  const unlinked = providers.filter((p) => !linked.has(p));
  const only = ids.length <= 1;
  return (
    <>
      <div class={ROW}>
        <span class={SET_ICO}>
          <PersonIcon />
        </span>
        <span class={SET_LABEL}>
          {me.user.handle ?? t.common.account}
          <small class={SET_SMALL}>
            {ids.length ? t.settings.signedInWith(ids.map((i) => PROVIDER_NAME[i.provider]).join(t.common.listSep)) : t.settings.signedIn}
          </small>
        </span>
      </div>
      {/* docs/SPEC-embed-crazygames.md §1.4: sign-in methods, link another and log out only where the platform has external login */}
      {platform.externalLogin ? (
        <>
          <div class={ROW}>
            <span class={SET_ICO} />
            <span class={SET_LABEL}>{t.account.linked}</span>
          </div>
          {ids.map((i) => (
            <div key={i.id} class={cn(ROW, 'pl-[34px]')}>
              <span class={cn(SET_ICO, 'font-extrabold')} dangerouslySetInnerHTML={{ __html: PROVIDER_ICON[i.provider] }} />
              <span class={SET_LABEL}>
                {PROVIDER_NAME[i.provider]}
                {/* Google: the masked email; Discord: the username */}
                <small class={cn(SET_SMALL, 'truncate')}>{(i.provider === 'discord' ? i.displayName : i.email) ?? ''}</small>
              </span>
              {/* docs/SPEC-mobile-playable.md §1.7: why it is off (the hover title) is a tap on a phone */}
              <TapWhy why={only ? t.account.keepOne : ''}>
                <button type="button" class={cn('btn-plain flex-none', PHONE_BTN)} disabled={only} title={only ? t.account.keepOne : undefined} onClick={() => void account.unlink(i.id)}>
                  {t.account.unlink}
                </button>
              </TapWhy>
            </div>
          ))}
          {unlinked.length ? (
            <div class={cn(ROW, 'flex-wrap pl-[34px] phone:[&>a]:min-h-11')}>
              <ProviderButtons list={unlinked} label={t.account.linkProvider} />
            </div>
          ) : null}
          <div class={ROW}>
            <span class={SET_ICO} />
            <span class={SET_LABEL}>{t.common.logout}</span>
            <span class="flex flex-none gap-1.5">
              <button id="logoutBtn" type="button" class={cn('btn-plain', PHONE_BTN)} onClick={() => void account.logout(false)}>
                {t.common.logout}
              </button>
              <button type="button" class={cn('btn-plain', PHONE_BTN)} onClick={() => void account.logout(true)}>
                {t.account.logoutAll}
              </button>
            </span>
          </div>
        </>
      ) : null}
    </>
  );
}

/** SPEC-settings-page §1.4 危險區: delete the account; 刪除 opens the typed-DELETE line below it, Esc (or 刪除 again) closes it. */
function DangerZone({ account }: { account: Account }) {
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const t = useT();

  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    // Caught before the page's own Esc, so it closes the line instead of going back to the lobby.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);

  return (
    <>
      <div class="mt-6 mb-2 flex items-center gap-2 text-xs font-semibold tracking-[1.5px] text-enemy uppercase">
        <span class={RULE} />
        {t.settings.danger}
        <span class={RULE} />
      </div>
      <div class={cn(ROW, 'flex-wrap')}>
        <span class={SET_ICO} />
        <span class={SET_LABEL}>
          {t.account.deleteAccount}
          <small class={SET_SMALL}>{t.account.deleteWarn}</small>
        </span>
        <button id="deleteBtn" type="button" class={cn(DANGER_BTN, 'flex-none')} aria-expanded={open} onClick={() => setOpen(!open)}>
          {t.account.delete}
        </button>
        {open ? (
          <div class="flex w-full items-center justify-end gap-2 pl-[34px]">
            <input
              id="deleteConfirm"
              ref={input}
              class="min-w-0 flex-1 rounded-xs border-2 border-edge bg-field px-2.5 py-1.5 font-game text-fg outline-none focus:border-enemy phone:min-h-11 phone:text-base"
              autoComplete="off"
              spellcheck={false}
              placeholder="DELETE"
            />
            <button
              type="button"
              class={cn(DANGER_BTN, 'flex-none')}
              onClick={() => {
                if (input.current?.value !== 'DELETE') {
                  account.flash(t.account.typeDelete, true);
                  return;
                }
                void account.deleteAccount();
              }}
            >
              {t.account.deleteConfirm}
            </button>
          </div>
        ) : null}
      </div>
    </>
  );
}

export function SettingsPage() {
  const { account, prefs, sfx } = useServices();
  const { enabled, providers, me } = useStore(account?.state ?? NO_ACCOUNT);
  const nextName = useStore(prefs.nextName);
  const locale = useStore(prefs.locale);
  const t = useT();
  const [, navigate] = useLocation();
  /** the credits text open in the panel (only where credits are not links) */
  const [credits, setCredits] = useState(false);
  const creditsOpen = useRef(false);
  creditsOpen.current = credits;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      // Esc leaves the credits text first, then the page
      if (creditsOpen.current) setCredits(false);
      else navigate('/', { replace: true });
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const u = me?.user;
  const full = enabled && u?.kind === 'full';

  return (
    <Frame
      id="settings"
      paper
      wide
      // the paper panel's bottom-right corner is leaves (ui_panel.webp, 79px wide): the footer's links end before them
      // (docs/SPEC-mobile-playable.md §1.7: on a phone the sheet's thinner frame leaves less to clear)
      footClass="pr-11 phone:pr-5"
      onBackdrop={() => navigate('/', { replace: true })}
      head={
        <>
          <h2 class="frame-title en:font-heading en:font-medium">{t.settings.title}</h2>
          <BackToLobby id="settingsBack" close />
        </>
      }
      foot={
        // docs/SPEC-mobile-playable.md §1.7: on a phone the version and the links flow as one wrapping row of thumb-high links
        <div class="flex min-h-4 w-full items-center justify-between text-xs phone:flex-wrap phone:justify-start phone:gap-x-3.5 phone:gap-y-0">
          <span id="settingsVersion">{VERSION}</span>
          <span class="flex gap-3.5 phone:contents">
            <a class={FOOT_LINK} href={staticPageUrl('/privacy.html')} target="_blank" rel="noopener">
              {t.common.privacy}
            </a>
            <a class={FOOT_LINK} href={staticPageUrl('/terms.html')} target="_blank" rel="noopener">
              {t.common.terms}
            </a>
            {/* docs/SPEC-embed-crazygames.md §1.4: links to the files, or buttons that show the text in this panel */}
            {platform.creditsLinks ? (
              (['art', 'audio'] as const).map((id) => (
                <a key={id} class={FOOT_LINK} href={CREDITS[id]} target="_blank" rel="noopener">
                  {t.settings[`${id}Credits`]}
                </a>
              ))
            ) : (
              <button id="credits" type="button" class={cn(FOOT_LINK, 'cursor-pointer border-0 bg-transparent p-0 font-[inherit] text-[length:inherit]')} onClick={() => setCredits(true)}>
                {t.settings.credits}
              </button>
            )}
          </span>
        </div>
      }
    >
      {credits ? (
        <div id="creditsPanel" class="flex flex-col gap-3 pb-1.5">
          <div class="flex items-center gap-3">
            <button id="creditsBack" type="button" class={cn('btn-plain flex-none', PHONE_BTN)} onClick={() => setCredits(false)}>
              {t.common.back}
            </button>
            <h4 class={cn(H4, 'm-0')}>{t.settings.credits}</h4>
          </div>
          <CreditsText />
        </div>
      ) : (
      <div id="settingsBody" class="grid grid-cols-2 gap-x-12 pb-1.5 phone:grid-cols-1">
        <div>
          <h4 class={H4}>{t.settings.sound}</h4>
          <SoundRows sfx={sfx} />
          <h4 class={H4}>{t.settings.game}</h4>
          <ToggleRow
            id="nextNameBtn"
            label={t.settings.nextName}
            hint={t.settings.nextNameHint}
            on={nextName}
            onToggle={() => prefs.setNextName(!nextName)}
          />
          <div class={ROW}>
            <span class={SET_ICO} />
            <span class={SET_LABEL}>
              {t.settings.tutorial}
              <small class={SET_SMALL}>{t.settings.tutorialHint}</small>
            </span>
            <button id="tutorialAgain" type="button" class={cn('btn-plain flex-none', PHONE_BTN)} onClick={() => navigate('/tutorial?from=settings')}>
              {t.settings.tutorialAgain}
            </button>
          </div>
          {/* docs/SPEC-gm-report-entry.md §1: write to the GM from here (opens 寫信 on /mail); not where the platform has no
              external login (no 寫信 there, docs/SPEC-embed-crazygames.md §1.4), without accounts, or before there is a
              session (a fresh visitor has none until the first START; /mail would send them back to the lobby) */}
          {enabled && me && platform.externalLogin ? (
            <div class={ROW}>
              <span class={SET_ICO} />
              <span class={SET_LABEL}>
                {t.settings.feedback}
                <small class={SET_SMALL}>{t.settings.feedbackHint}</small>
              </span>
              <button id="feedbackBtn" type="button" class={cn('btn-plain flex-none', PHONE_BTN)} onClick={() => navigate('/mail?compose')}>
                {t.settings.feedbackBtn}
              </button>
            </div>
          ) : null}
          <h4 class={H4}>{t.settings.ui}</h4>
          <div class={ROW}>
            <span class={SET_ICO} />
            <span class={SET_LABEL}>{LANGUAGE_LABEL}</span>
            <span class="flex flex-none gap-1.5" role="group" aria-label={LANGUAGE_LABEL}>
              {LOCALES.map((l) => (
                <button key={l} id={LANG_ID[l]} type="button" lang={HTML_LANG[l]} aria-pressed={locale === l} class={cn(LANG_BTN, locale === l ? SWITCH_ON : SWITCH_OFF)} onClick={() => prefs.setLocale(l)}>
                  {LOCALE_NAMES[l]}
                </button>
              ))}
            </span>
          </div>
        </div>
        <div>
          <h4 class={H4}>{t.common.account}</h4>
          {full && me && account ? (
            <>
              <AccountRows account={account} me={me} providers={providers} />
              <DangerZone account={account} />
            </>
          ) : (
            <>
              <div class={ROW}>
                <span class={SET_ICO}>
                  <PersonIcon />
                </span>
                <span class={SET_LABEL} id="guestNote">
                  {u?.handle ?? t.settings.guestPlay}
                  {/* docs/SPEC-embed-crazygames.md §1.4: the hint and the buttons below are SignInHint */}
                  {enabled ? <SignInHint text={t.settings.guestHint} textTag="small" textClass={SET_SMALL} buttons={false} /> : null}
                </span>
              </div>
              {enabled && providers.length ? <SignInHint buttonsId="settingsSignIn" buttonsClass="flex flex-wrap gap-2 px-0.5 py-2.5 phone:[&>a]:min-h-11" /> : null}
            </>
          )}
        </div>
        {SFX_TEST ? <SfxTest sfx={sfx} /> : null}
      </div>
      )}
    </Frame>
  );
}
