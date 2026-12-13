// SPEC-client-errors §1.1: first, so the error hooks are on before any other module runs.
import { reportError } from './errorReport.js';
// docs/SPEC-star-staff.md: next, so WEAPON_IDS holds the trial weapons (STAR_STAFF=1) before anything reads it.
import './trialWeapons.js';
import { initPlatform } from './platform.js';
import { visitEnter, visitLand, visitReady } from './visit.js';
import './styles.css';
import { render } from 'preact';
import { App } from './app.js';
import { Account } from './account/model.js';
import { api } from './auth.js';
import { GameClient } from './client.js';
import { i18n, parseLocale } from './i18n/index.js';
import { Prefs } from './prefs.js';
import { Sfx } from './audio/sfx.js';
import { wireUiClicks } from './audio/uiSfx.js';
import { artFxReady, loadArt, loadFonts } from './assets/load.js';
import { loader, mayPreloadIdle } from './assets/loader.js';
import { runLoadBar } from './ui/loadBar.js';
import { ensureWizardArt, loadDefaultStaffs, loadWizardRig, wizardArtFiles } from './scene/wizardRig.js';
import { NO_OUTFIT, outfitOf, type Outfit } from './scene/outfits/index.js';
import { SCENE_CHUNK } from './client.js';
import type { WeaponId } from '@typewizard/shared';
import { Splash } from './ui/splash.js';
import { applyCssVars } from './theme.js';
import { runGate } from './dungeon/runGate.js';

/** docs/SPEC-seo-zh.md §4: the Chinese home page (with or without the trailing slash) — the lobby, in Chinese. */
const ZH_HOME_PATH = /^\/zh-tw\/?$/;

async function main(): Promise<void> {
  // docs/SPEC-embed-crazygames.md §1.1: embedded on CrazyGames or the official site — before visitLand, so `land` carries x-tw-embed.
  initPlatform();
  // docs/SPEC-ref-tracking.md §1.2: read ?ref= and clean the address bar before anything else looks at the URL; the send waits on nothing.
  visitLand();
  applyCssVars();
  const params = new URLSearchParams(location.search);
  const auto = params.get('auto') === '1';
  const sfx = new Sfx();
  wireUiClicks(sfx);
  // v2.33: ?lang=zh-TW / ?lang=en overrides the language for this page only (never stored).
  // docs/SPEC-seo-zh.md §4: the Chinese home page /zh-tw/ is a `?lang=zh-TW` (a real ?lang= on its URL still wins).
  const urlLang = params.get('lang');
  const prefs = new Prefs(parseLocale(urlLang) ?? (ZH_HOME_PATH.test(location.pathname) ? 'zh-TW' : urlLang));
  // ?auto=1&weapon=..&nick=..&mode=..: fill in the lobby (it presses Play once connected).
  if (auto) prefs.prefill(params.get('nick'), params.get('mode'), params.get('weapon'));
  // v2.15 accounts: providers + session before the WebSocket connects (so it carries the
  // cookie). ?auto=1 skips all of it (no /api calls, no guest) — screenshots stay as they were.
  // docs/SPEC-asset-tiers.md §1.1: read at once — the lobby's files (tier 2) include the outfit and staff it shows.
  const account = auto ? null : new Account();
  const accountInit = account?.init();

  // docs/SPEC-asset-tiers.md §1.1, §1.8. Tier 2 (the lobby): the wizard's body, the lobby's pictures (preloadRest), and
  // the player's own outfit and staff — from /api/me; no session (or no answer in OWN_WAIT_MS): the default loadout, the
  // difference follows on its own (the lobby's figure loads what it wears, scene/wizardRig.ts ensureWizardArt).
  const own = ownLook(account, () => prefs.lobby.get().weapon);
  loader.hold(
    2,
    own.then(({ weapon, outfit }) => {
      loader.expect(2, wizardArtFiles(weapon, outfit));
      return ensureWizardArt(weapon, outfit);
    }),
  );
  const rig = loadWizardRig();
  loader.preloadRest(2);
  // Tier 3 (every match): the scene's code (client.ts), its stills and sky (loadArt; the lobby's island picture is tier 2),
  // the shared effects, every weapon's default staff. Each waits for tier 2 in the loader. Pixi text needs Nunito in before
  // it is drawn (v2.22.2; a slow font gives up after 2.5 s → fallbacks).
  loader.expect(3, [SCENE_CHUNK]);
  const art = Promise.all([loadArt(), rig, Promise.race([loadFonts(), new Promise((r) => setTimeout(r, 2500))])]);
  // Within tier 3 the scene's own files go first (its code, then loadArt's stills and sky), so a match found right after
  // the prompt has its stage as early as possible; the default staffs and the effects follow (SHARED_FX: loadArt claims them).
  void loadArt().then(
    () => {
      void loadDefaultStaffs();
      loader.preloadRest(3);
    },
    () => {},
  );
  // §1.3: the bar shows tier 2's progress and goes when it is complete.
  const barGone = runLoadBar(loader.progress(2), loader.tier(2));
  // Click-to-start overlay (in the static HTML so it is up from the first paint). Only when the
  // page loads on the lobby (/), never for ?auto=1; elsewhere index.html keeps only its bar (.bare).
  // Audio still unlocks on the first click anywhere (Sfx). Its prompt waits for the bar (§1.3).
  // docs/SPEC-seo-zh.md §4: /zh-tw/ is the lobby too.
  const lobbySplash = !auto && (location.pathname === '/' || ZH_HOME_PATH.test(location.pathname));
  if (lobbySplash) new Splash(sfx, () => prefs.splashDone.set(true), prefs.locale, barGone, visitEnter); // docs/SPEC-visit-funnel.md §1.1: `enter` on the first gesture
  else prefs.splashDone.set(true);
  // Download the lobby music (no AudioContext needed yet) so it is in by the time the splash click unlocks audio;
  // docs/SPEC-asset-tiers.md §1.1: tier 6, after tier 3, and not at all on a data-saving or 2G connection (§1.8).
  void loader.tier(3).then(() => {
    if (mayPreloadIdle()) sfx.preloadMusic();
  });

  const client = new GameClient(sfx, auto);
  // The socket, input and audio now; the scene once its code and art are in (`client.ready`, tier 3).
  client.init(document.getElementById('stage')!, art);
  client.ready.then(
    () => {
      // v2.32.11: the /settings switch for the next-name tags; takes effect at once, mid-match too.
      client.scene.setNextNameVisible(prefs.nextName.get());
      prefs.nextName.subscribe((on) => client.scene.setNextNameVisible(on));
    },
    (err: unknown) => {
      console.error(err);
      reportError(err);
      showFatal(err);
    },
  );
  if (account) {
    account.onSessionChanged = () => client.reopen();
    account.onHandleSet = (h) => prefs.rememberNick(h);
    // docs/SPEC-account-settings.md §1.3: lang / nextName (docs/SPEC-avatar-per-account.md: and the avatar) follow the account — the first time a user shows up on this page
    // (session read, guest created) the account's values win and the ones it lacks are uploaded; later changes are sent as made.
    let seen: number | null = null;
    account.state.subscribe(({ me }) => {
      if ((me?.user.id ?? null) === seen) return;
      seen = me?.user.id ?? null;
      if (!me?.settings) return;
      const up = prefs.adoptAccount(me.settings, me.user.id);
      if (Object.keys(up).length > 0) void api.settings(up);
    });
    prefs.onAccountSetting = (s) => {
      if (account.me) void api.settings(s);
    };
  }
  client.onHandleRequired = () => account?.handleRequired();
  // v2.18: the lobby offered a weapon this account has not unlocked (e.g. logged out in another tab).
  client.onWeaponLocked = () => {
    prefs.resetWeapon();
    account?.flash(i18n.t.weapon.locked, true);
    void account?.refresh();
  };
  client.onLobbyError = (code) => account?.flash(i18n.t.error[code], true);
  // docs/SPEC-mail-ops.md §1.8: a GM reply / new system mail — the mail counts (and an open /mail) follow.
  client.onMail = () => account?.mailChanged();
  // v2.16: XP changed → the lobby's Lv badge follows.
  client.onMatchEnd = (award) => {
    if (award) void account?.reload();
  };
  const devStub = wireRunGate(client, account);

  // v2.23.8: screenshots (?auto=1) wait for the stage and every effect sheet.
  if (auto) await client.ready.then(artFxReady);
  // §1.3: a page other than the lobby is drawn once tier 2 is in (until then: the bar).
  if (!lobbySplash) {
    await barGone;
    document.getElementById('splash')?.setAttribute('hidden', '');
  }

  // dev `?fake=1`: the stubbed /api/me is in before a page reads it (a chapter page would go back to the lobby without it)
  if (devStub) await devStub.catch((err: unknown) => console.error(err));
  render(<App services={{ client, account, prefs, sfx }} />, document.getElementById('app')!);
  // The socket after the session is read (it carries the session cookie); the stage is not waited for (§1.4).
  // docs/SPEC-visit-funnel.md §1.1: playable — `ready` with its ms once the session is read and the lobby's files are in
  // (the bar gone); a failed start-up sends none, neither does ?auto=1.
  if (!auto) void Promise.all([accountInit, barGone]).then(visitReady, () => {});
  await accountInit;
  client.connect();
}

/**
 * docs/SPEC-pve-entrance.md (appendix 誰做什麼 → 客戶端 1): the player's dungeon run takes every socket message from the start
 * (a run taken back arrives right after connecting, on any page). Dev / VITE_DEMO builds: `?fake=1` puts the fake player room
 * and a stubbed `/api/me` dungeon in its place (dungeon/devStub.ts, not in a production build).
 */
function wireRunGate(client: GameClient, account: Account | null): Promise<void> | null {
  runGate.use({
    send: (m) => client.net.send(m),
    now: () => client.net.serverNow(),
    up: () => client.net.connected,
    ready: () => Promise.all([client.net.whenOpen(), client.stageOk]).then(([, ok]) => ok),
  });
  client.net.on((m) => runGate.receive(m, client.net.serverNow()));
  runGate.setConnected(client.session.get().connected);
  client.session.subscribe((s) => runGate.setConnected(s.connected));
  // the server took this tab into its run instead of a queue (a START in another mode while it lives)
  runGate.onWelcome = () => {
    if (client.session.get().phase === 'queue') client.cancel();
  };
  // the run is over for this tab (its end, given up, gone): XP, coins and the dungeon's progress follow
  runGate.onSettled = () => void account?.reload();
  if ((import.meta.env.DEV || import.meta.env.VITE_DEMO === '1') && new URLSearchParams(location.search).get('fake') === '1') {
    return import('./dungeon/devStub.js').then((m) => m.installDevStub(runGate, account));
  }
  return null;
}

/** docs/SPEC-asset-tiers.md §1.1: how long tier 2 waits for /api/me to know the player's outfit before using the default. */
const OWN_WAIT_MS = 2000;

/** The weapon and outfit the lobby will show: /api/me's equipped items, or the default after OWN_WAIT_MS. */
function ownLook(account: Account | null, weapon: () => WeaponId): Promise<{ weapon: WeaponId; outfit: Outfit }> {
  if (!account) return Promise.resolve({ weapon: weapon(), outfit: NO_OUTFIT });
  const me = account.ready.then(() => outfitOf(account.me?.inventory?.equipped));
  const late = new Promise<Outfit>((r) => setTimeout(() => r(NO_OUTFIT), OWN_WAIT_MS));
  return Promise.race([me, late]).then((outfit) => ({ weapon: weapon(), outfit }));
}

/**
 * SPEC-launch-frontend §1.1: start-up failed (no WebGL, Pixi init, …) — a translated panel with a reload button instead
 * of a raw error. Built with DOM calls; the error goes in as text (the player can screenshot it for a report).
 */
function showFatal(err: unknown): void {
  const t = i18n.t.fatal;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] => {
    const e = document.createElement(tag);
    e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const wrap = el('div', 'fixed inset-0 z-50 flex items-center justify-center bg-[#061120] p-4');
  wrap.setAttribute('role', 'alert');
  const card = el('div', 'w-[min(520px,100%)] border-2 border-edge bg-panel-solid px-[26px] pt-6 pb-[22px] text-center text-fg shadow-[8px_8px_0_rgb(2_7_15/0.7)]');
  const btn = el('button', 'btn-gold2', t.reload);
  btn.type = 'button';
  btn.addEventListener('click', () => location.reload());
  card.append(
    el('h2', 'mt-0 mb-3.5 font-title text-[28px] font-bold text-shadow-[3px_3px_0_#02070f]', t.title),
    el('p', 'mt-0 mb-5 text-[17px] leading-[1.45]', t.body),
    btn,
    el('p', 'mt-5 mb-0 font-mono text-xs break-all text-muted', String(err).slice(0, 300)),
  );
  wrap.append(card);
  document.body.replaceChildren(wrap);
  btn.focus();
}

main().catch((err) => {
  console.error(err);
  reportError(err);
  showFatal(err);
});
