import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { lazy, Suspense } from 'preact/compat';
import { Redirect, Route, Switch, useLocation } from 'wouter-preact';
import { CloudVeil } from './ui/CloudVeil.js';
import { LobbyBackdrop } from './ui/LobbyBackdrop.js';
import { AuthNotice } from './account/AuthNotice.js';
import { HandleCard } from './account/HandleCard.js';
import { useT } from './i18n/index.js';
import { LobbyPage, MatchFoundReturn } from './pages/LobbyPage.js';
import { MailPage } from './pages/MailPage.js';
import { MailThreadPage } from './pages/MailThreadPage.js';
import { PlayIntro, PlayPage } from './pages/PlayPage.js';
import { ProfilePage } from './pages/ProfilePage.js';
import { ResultsPage } from './pages/ResultsPage.js';
import { SeriesPage } from './pages/SeriesPage.js';
import { RoomPage } from './pages/RoomPage.js';
import { SettingsPage } from './pages/SettingsPage.js';
import { ServicesContext, type Services } from './services.js';
import type { GameClient } from './client.js';
import { useStore } from './ui/store.js';
import { RewardOverlay } from './components/RewardOverlay.js';
import { FitStage, UI_STAGE_ID } from './ui/FitStage.js';
import { PHONE_COLUMN_MAX, PHONE_UI_BASE, UI_BASE } from './ui/fit.js';
import { loader } from './assets/loader.js';
import { StageLoadBar } from './components/StageLoadBar.js';
import { keyboardNoticeOk, usePhone } from './phone/mode.js';
import { runGate } from './dungeon/runGate.js';

/**
 * SPEC-launch-frontend §1.3: pages left out of the first download (each its own chunk; demo/ goes with Demo / Tutorial).
 * Shop, wizard and tutorial are fetched once the lobby is idle (`prefetchPages`); gm and demo only when visited.
 */
const loadShop = () => import('./pages/ShopPage.js');
const loadWizard = () => import('./pages/WizardPage.js');
const loadTutorial = () => import('./pages/TutorialPage.js');
const ShopPage = lazy(() => loadShop().then((m) => ({ default: m.ShopPage })));
const WizardPage = lazy(() => loadWizard().then((m) => ({ default: m.WizardPage })));
const TutorialPage = lazy(() => loadTutorial().then((m) => ({ default: m.TutorialPage })));
const GmPage = lazy(() => import('./pages/GmPage.js').then((m) => ({ default: m.GmPage })));
const DemoPage = lazy(() => import('./pages/DemoPage.js').then((m) => ({ default: m.DemoPage })));
const DungeonPage = lazy(() => import('./pages/DungeonPage.js').then((m) => ({ default: m.DungeonPage })));
/** docs/SPEC-pve-entrance.md §1.9: the player's dungeon pages, fetched when visited (tier 5); the run's scene is a chunk of its own. */
const loadChapter = () => import('./pages/ChapterPage.js');
const ChapterIndexPage = lazy(() => loadChapter().then((m) => ({ default: m.ChapterIndexPage })));
const ChapterMapPage = lazy(() => loadChapter().then((m) => ({ default: m.ChapterMapPage })));
const StagePrepPage = lazy(() => loadChapter().then((m) => ({ default: m.StagePrepPage })));
const RunPage = lazy(() => import('./pages/RunPage.js').then((m) => ({ default: m.RunPage })));
/**
 * docs/SPEC-pve-run-polish.md §4: a chapter's map (`/chapter/<chapter>`) and the grimoire lying over it (`/grimoire`) are
 * one route, so opening and closing the book never unmounts the map (ChapterMapPage tells them apart by `chapter`).
 */
const MAP_OR_BOOK = /^\/(?:chapter\/(?<chapter>[^/]+)|grimoire)\/?$/;
/**
 * docs/SPEC-pve-entry-smooth.md §2: likewise a stage's 備戰室 (`/chapter/<chapter>/<number>`) and the wizard's locker lying
 * over it (`…/wizard`; StagePrepPage tells them apart by `locker`), so opening and closing the locker never unmounts the 備戰室.
 */
const PREP_OR_LOCKER = /^\/chapter\/(?<chapter>[^/]+)\/(?<no>[^/]+)(?:\/(?<locker>wizard))?\/?$/;

function prefetchPages(): void {
  const go = () => void Promise.all([loadShop(), loadWizard(), loadTutorial()]).catch(() => {});
  // docs/SPEC-asset-tiers.md §1.1: tier 5's prefetch waits for tier 3, then for an idle moment
  void loader.tier(3).then(() => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(go, { timeout: 5000 });
    else setTimeout(go, 2000);
  });
}

/**
 * The pages that share the lobby background (the bots' fight behind a dim layer); the game pages (queue, play, results, demo,
 * docs/SPEC-pve-entrance.md: the run) do not. The chapter map and its stages' 備戰室 are lobby pages (§1.4), and so is
 * the grimoire (docs/SPEC-pve-grimoire.md §4). docs/SPEC-seo-zh.md §4: /zh-tw/ (the Chinese home page) is the lobby.
 */
const SHELL_PATH = /^\/(?:me|shop|wizard|settings|mail|gm|chapter|grimoire|zh-tw\/?)?$|^\/(?:room|mail|chapter)\//;

/**
 * Every non-game page lives in this one shell, so going between the lobby, shop, profile, wizard, settings and rooms
 * never unmounts the background. Only the page inside swaps. The picture (LobbyBackdrop, rendered by App: it is not on
 * the scaled stage) sits over the game stage and under the pages (z-10).
 */
function Shell() {
  return (
    <>
      {/* docs/SPEC-queue-weapon.md: matched while on a panel page → back to the lobby for the intro */}
      <MatchFoundReturn />
      <Suspense fallback={null}>
        <Switch>
          <Route path="/" component={LobbyPage} />
          {/* docs/SPEC-seo-zh.md §4: the Chinese home page (main.tsx sets the language); wouter matches /zh-tw and /zh-tw/ */}
          <Route path="/zh-tw" component={LobbyPage} />
          <Route path="/me" component={ProfilePage} />
          <Route path="/shop" component={ShopPage} />
          <Route path="/wizard" component={WizardPage} />
          <Route path="/settings" component={SettingsPage} />
          <Route path="/room/:code" component={RoomPage} />
          <Route path="/mail" component={MailPage} />
          <Route path="/mail/:id" component={MailThreadPage} />
          <Route path="/gm" component={GmPage} />
          <Route path="/chapter" component={ChapterIndexPage} />
          <Route path={MAP_OR_BOOK} component={ChapterMapPage} />
          <Route path={PREP_OR_LOCKER} component={StagePrepPage} />
        </Switch>
      </Suspense>
    </>
  );
}

/**
 * docs/SPEC-mobile-playable.md §1.9 (was v2.34.1's "keyboard required"): in phone mode (`?phone=1` too) the first visit of
 * each tab gets a "best with a keyboard" notice (`t.desktopOnly`) over the page (which stays mounted under it); one press
 * of its button goes in, remembered for this tab in sessionStorage. Not a block, no countdown; Esc does not close it.
 */
function KeyboardNotice() {
  const t = useT();
  const phone = usePhone();
  const ok = useStore(keyboardNoticeOk);
  const btn = useRef<HTMLButtonElement>(null);
  const show = phone && !ok;
  useEffect(() => {
    if (show) btn.current?.focus();
  }, [show]);
  if (!show) return null;
  return (
    <div id="desktopOnly" class="pointer-events-auto fixed inset-0 z-50 bg-[rgb(3_9_18/0.74)]" role="dialog" aria-modal="true" aria-labelledby="desktopOnlyTitle">
      {/* centred in the window's box in stage px (docs/SPEC-small-window-fit.md: the window's size divided by the stage's scale) */}
      <div class="flex h-[calc(100dvh/var(--fit-k))] w-[calc(100vw/var(--fit-k))] items-center justify-center p-4">
        <div class="max-h-full w-[min(520px,100%)] overflow-auto border-2 border-edge bg-panel-solid px-[26px] pt-6 pb-[22px] text-center shadow-[8px_8px_0_rgb(2_7_15/0.7)]">
          <h2 id="desktopOnlyTitle" class="mt-0 mb-3.5 font-title text-[28px] leading-tight font-bold text-shadow-[3px_3px_0_#02070f]">{t.desktopOnly.title}</h2>
          <p class="mt-0 mb-2 text-[17px] leading-[1.45]">{t.desktopOnly.body}</p>
          <p class="mt-0 mb-5 font-mono text-[15px] break-all text-frost">{location.origin}</p>
          <button
            ref={btn}
            id="desktopOk"
            type="button"
            class="btn-gold2"
            onClick={() => {
              try {
                sessionStorage.setItem('tw.desktopOk', '1');
              } catch {}
              keyboardNoticeOk.set(true);
            }}
          >
            {t.desktopOnly.ok}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * docs/SPEC-mobile-playable.md §1.2: a phone held sideways (phone mode, wider than tall and under 500 px tall) — a sign over
 * the whole page asking to turn it upright; the page stays mounted under it (a match goes on). Pure CSS: it shows and
 * hides with the media query, no listener.
 */
function RotateNotice() {
  const t = useT();
  if (!usePhone()) return null;
  return (
    <div
      id="rotateNotice"
      role="alert"
      class="fixed inset-0 z-[300] hidden flex-col items-center justify-center gap-4 bg-sea-deep p-6 text-center font-game text-fg [@media(orientation:landscape)_and_(max-height:499px)]:flex"
    >
      <svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" class="text-gold" aria-hidden="true">
        <rect x="7" y="2" width="10" height="20" rx="2" />
        <path d="M11 18h2" />
      </svg>
      <p class="m-0 font-title text-[26px] leading-tight font-bold text-shadow-[3px_3px_0_#02070f]">{t.phone.rotate}</p>
    </div>
  );
}

/**
 * docs/SPEC-mobile-playable.md §1.7: in phone mode the pages sit in one column, centred, at most PHONE_COLUMN_MAX px wide
 * (on the phone stage, which shrinks it as a whole under 390 px); each page fills it (`absolute inset-0`) and scrolls itself.
 * On the desktop the element is `display: contents` — no box, the pages are laid out on the stage exactly as before — and it
 * is the same element either way, so switching never remounts a page (leaving /play would surrender).
 */
function PageColumn({ phone, children }: { phone: boolean; children: ComponentChildren }) {
  return (
    <div id="pageColumn" class={phone ? 'relative mx-auto h-full w-full' : 'contents'} style={phone ? { maxWidth: `${PHONE_COLUMN_MAX}px` } : undefined}>
      {children}
    </div>
  );
}

/** SPEC-stale-client-ime §1.1: the pages where the update notice waits (a match, the tutorial, the demo; docs/SPEC-pve-entrance.md §1.5: a dungeon run). */
const NO_UPDATE_NOTICE = /^\/(?:play|tutorial|demo|run)(?:\/|$)/;

/**
 * SPEC-stale-client-ime §1.1: the server now runs another version than this page — a notice at the bottom with a reload
 * button (never an automatic reload: a room being set up or a letter being written would be lost). Not during a match.
 */
function UpdateNotice({ client, path }: { client: GameClient; path: string }) {
  const t = useT();
  const v = useStore(client.newVersion);
  if (!v || NO_UPDATE_NOTICE.test(path)) return null;
  return (
    <div
      id="updateNotice"
      role="status"
      class="fixed bottom-6 left-1/2 z-30 flex -translate-x-1/2 items-center gap-4 rounded-xs border border-edge bg-[rgb(8_30_52/0.95)] px-4 py-2.5 text-sm shadow-[4px_4px_0_rgb(2_7_15/0.7)] phone:bottom-[max(16px,env(safe-area-inset-bottom))] phone:w-[calc(100%-32px)] phone:max-w-[488px] phone:flex-wrap phone:justify-center phone:gap-x-4 phone:gap-y-2 phone:text-center"
    >
      <span>{t.update.body}</span>
      <button type="button" class="btn-gold2" onClick={() => location.reload()}>
        {t.update.reload}
      </button>
    </div>
  );
}

/**
 * docs/SPEC-pve-entrance.md (appendix 誰做什麼 → 客戶端 1): a player run's welcome — on any page, right after connecting
 * too — goes to /run (once per welcome: a run taken back, a new one entered).
 */
function RunRoute() {
  const { seq, status } = useStore(runGate.view);
  const [loc, navigate] = useLocation();
  useEffect(() => {
    if (seq > 0 && (status === 'live' || status === 'leaving') && loc !== '/run') navigate('/run');
  }, [seq]);
  return null;
}

const TIER3 = loader.tier(3);

/** v2.34.4 §1: whether the Pixi stage is built (`client.ready`); the game pages wait for it, the shell does not. */
function useReady(ready: Promise<void>): boolean {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    ready.then(
      () => setOk(true),
      () => {}, // main.tsx shows the fatal panel
    );
  }, [ready]);
  return ok;
}

/**
 * Routes (spec v2.17 §2): / lobby (matchmaking runs on its START button, v2.20) → /play → /results, /me, /shop (v2.18), /wizard and
 * /settings (v2.18.5), /tutorial (v2.34), /room/CODE (v2.19; /practice retired in v2.24 — unknown paths go to /). Each page does
 * its own entering and leaving (join, cancel, leave, clear the match). The Pixi stage and
 * the splash live outside, in index.html. The non-game pages sit in one `Shell` (v2.19.4).
 */
export function App({ services }: { services: Services }) {
  const { account, client } = services;
  const [location] = useLocation();
  // docs/SPEC-mobile-playable.md §1.2, §1.7: phone mode lays every stage out for PHONE_UI_BASE (390 px wide, any height)
  const phone = usePhone();
  const base = phone ? PHONE_UI_BASE : UI_BASE;
  const sceneReady = useReady(client.ready);
  // docs/SPEC-asset-tiers.md §1.4: the tutorial starts its first step once tier 3 is in (a match cannot start before:
  // client.ts sends the queue join, a room's 準備 / Start only once the stage and tier 3 are ready)
  const tier3 = useReady(TIER3);
  const ready = sceneReady && (tier3 || !location.startsWith('/tutorial'));
  const shell = SHELL_PATH.test(location);
  // v2.34.4 §2: the shell's picture covers the Pixi stage; its ticker only runs on the game pages.
  useEffect(() => client.setStageActive(!shell), [client, shell]);
  // SPEC-launch-frontend §1.3: the split-off pages most likely next, fetched while nothing else is.
  useEffect(prefetchPages, []);
  return (
    <ServicesContext.Provider value={services}>
      {/* v2.32.11: the sky (bobbing), drifting clouds and the ruined plaza in front (ui/LobbyBackdrop.tsx) */}
      {/* the dungeon's pages (the map, a 備戰室, docs/SPEC-pve-grimoire.md: the book) over the open sky */}
      {shell ? <LobbyBackdrop open={location.startsWith('/chapter') || location === '/grimoire'} /> : null}
      {/* docs/SPEC-small-window-fit.md §1.4: every page and what covers it is laid out for UI_BASE on this one stage, which a
          smaller window scales down as a whole. It is never remounted (the pages swap inside it), so the scale holds
          across pages. Scaled, it is one layer at z 2: over the lobby backdrop (z 1), under the splash (z 20). */}
      <FitStage base={base} id={UI_STAGE_ID} layer="z-[2]">
        <PageColumn phone={phone}>
          {shell ? (
            <Shell />
          ) : !ready ? (
            // docs/SPEC-asset-tiers.md §1.3, §1.4: the scene's code and art (tier 3) still coming — the bar, no text
            <StageLoadBar />
          ) : (
            <Suspense fallback={null}>
              <Switch>
                <Route path="/play" component={PlayPage} />
                <Route path="/results" component={ResultsPage} />
                <Route path="/series" component={SeriesPage} />
                <Route path="/run" component={RunPage} />
                {/* /demo is drawn off the stage, below */}
                <Route path="/demo">{null}</Route>
                <Route path="/dungeon">{null}</Route>
                <Route path="/tutorial" component={TutorialPage} />
                <Route>
                  <Redirect to="/" replace />
                </Route>
              </Switch>
            </Suspense>
          )}
        </PageColumn>
        {account ? (
          <>
            <HandleCard account={account} />
            <AuthNotice account={account} />
          </>
        ) : null}
        <UpdateNotice client={client} path={location} />
        <RunRoute />
        {/* docs/SPEC-newcomer-path.md §1.3: the reward page, over every page on this stage (the results, the shop) */}
        <RewardOverlay />
      </FitStage>
      {/* /demo (a tool, not a player's page) is not scaled: its panel column must match the game's, which the canvas
          host keeps in window px (DemoPage STAGE_RIGHT) */}
      {location === '/demo' && ready ? (
        <Suspense fallback={null}>
          <DemoPage />
        </Suspense>
      ) : null}
      {location === '/dungeon' && ready ? (
        <Suspense fallback={null}>
          <DungeonPage />
        </Suspense>
      ) : null}
      <CloudVeil />
      {/* v2.32.10 the match intro is drawn over the cloud veil (z 110 > 100), so it is on a stage of its own (same scale) */}
      {/* docs/SPEC-asset-tiers.md §1.4: the intro shows while the stage's files still load */}
      {location === '/play' ? (
        <FitStage base={base} layer="z-[110]" pass>
          <PlayIntro />
        </FitStage>
      ) : null}
      {/* over the splash (z 50 > 20) like before, so on a stage of its own too */}
      <FitStage base={base} layer="z-50" pass>
        <KeyboardNotice />
      </FitStage>
      <RotateNotice />
    </ServicesContext.Provider>
  );
}
