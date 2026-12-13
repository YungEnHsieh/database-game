import { cn } from 'cn';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Redirect, useLocation } from 'wouter-preact';
import { STAGES, dungeonWeapon } from '@typewizard/shared';
import { useLoadout } from '../account/loadout.js';
import { GrimoireBlock } from '../components/Grimoire.js';
import { XpBar } from '../components/XpBar.js';
import { SoftCurrencyIcon } from '../currency.js';
import { mapPathOf, runClock, stagePath } from '../dungeon/chapterLayout.js';
import { GateLink } from '../dungeon/gateLink.js';
import { waveBanner, wpmText } from '../dungeon/model.js';
import { inscribed, resultsHoldMs } from '../dungeon/purify.js';
import { runCard } from '../dungeon/runCard.js';
import { runGate } from '../dungeon/runGate.js';
import { DungeonSession } from '../dungeon/session.js';
import { useT } from '../i18n/index.js';
import { pushReward, runRewards } from '../rewards.js';
import { spriteUrl } from '../assets/load.js';
import { NO_ACCOUNT } from '../account/model.js';
import type { DungeonScene } from '../scene/dungeon/DungeonScene.js';
import { useServices } from '../services.js';
import { useStore } from '../ui/store.js';
import { SurrenderDialog } from './PlayPage.js';

/** The wave banner stays this long (ms), its last FADE_MS fading (as /dungeon). */
const BANNER_MS = 2200;
const FADE_MS = 500;
/** A level-up's reward page comes this long after the XP bar has run (as /results). */
const REWARD_AFTER_MS = 500;
/** The result card's keys (Enter again, Esc the map) wake this long after it shows (as /results). */
const HOTKEY_DELAY_MS = 500;
/** History entry pushed on top of /run, so Back asks before giving the run up (as /play's). */
const GUARD = 'twRunGuard';

/**
 * docs/SPEC-pve-entrance.md §1.5: `/run`, the player's dungeon run — the dungeon's scene and model as /dungeon has them, with
 * none of its panel or cheats. The run is runGate's (it may have been caught on another page, or right after connecting);
 * this page attaches to it (the whole run so far is replayed, so a run taken back rebuilds its clock and boss bar from the
 * welcome). 離開 (top left) and Back ask first; confirmed, `abandon`, and the page waits for its end before the map. The
 * result card under the run's four numbers shows the XP bar, the coins and the first-clear mark from `dgEnd.award` only;
 * 再打一次 enters the same stage with the staff held now, 回地圖 goes back to the map.
 *
 * The scene draws on a layer of its own under the page's stage (made here, next to the match's #stage); the HUD, the
 * dialog and the card are on the page's stage.
 */
export function RunPage() {
  const { client, sfx, account } = useServices();
  // docs/SPEC-pve-flawless.md §4: the stages this account has cleared flawless (the card's "not yet" hint)
  const flawlessHad = useStore(account?.state ?? NO_ACCOUNT).me?.dungeon?.flawless ?? null;
  const t = useT();
  const view = useStore(runGate.view);
  const { phase } = useStore(client.session);
  const [, navigate] = useLocation();
  const l = useLoadout();
  const [ask, setAsk] = useState(false);
  const [session, setSession] = useState<DungeonSession | null>(null);
  const linkRef = useRef<GateLink | null>(null);
  const [, redraw] = useState(0);
  const exiting = useRef(false);

  // the scene and the session, once for the page (a new run — 再打一次 — comes as a new welcome into the same session)
  useEffect(() => {
    if (runGate.state.status === 'none') runGate.probe(); // a reload or a typed address: is there a run of mine?
    const host = document.createElement('div');
    host.id = 'runStage';
    host.className = 'absolute inset-0 z-[1] overflow-hidden bg-[#1a2e1d]';
    document.getElementById('stage')?.after(host);
    const made: { link?: GateLink } = {};
    const s = new DungeonSession((deliver) => (made.link = new GateLink(runGate, deliver)));
    const link = made.link!;
    linkRef.current = link;
    link.attach(); // after the session is built: it takes messages only once it is the active one
    setSession(s);
    let scene: DungeonScene | null = null;
    let alive = true;
    void import('../scene/dungeon/DungeonScene.js').then(async ({ DungeonScene }) => {
      if (!alive) return;
      // the run's own stage (docs/SPEC-pve-stage2.md, appendix: who does what 5); not known yet, the first stage's — the
      // scene redraws its ground for the run's stage at the welcome either way
      const sc = new DungeonScene(s.model.stage ?? runGate.state.stage ?? 'woods-1');
      await sc.init(host);
      if (!alive) return sc.destroy();
      scene = sc;
      sc.start((dt) => {
        s.frame();
        sc.render(s.model, { buffer: s.input.buffer, capsLock: s.input.capsLock, ime: s.input.ime, targets: s.targets() }, s.link.now(), dt);
      });
    });
    // the lines and the card follow the model
    const tick = setInterval(() => redraw((n) => n + 1), 150);
    // a read-only handle for headless checks
    (window as unknown as { __run?: unknown }).__run = { session: s };
    return () => {
      alive = false;
      clearInterval(tick);
      s.dispose();
      (scene as DungeonScene | null)?.destroy();
      host.remove();
      delete (window as unknown as { __run?: unknown }).__run;
      // art.ts's pixel scale is shared with the match's stage: let it measure itself again
      window.dispatchEvent(new Event('resize'));
      // off the page with a run over (or none): it is not this tab's any more
      if (runGate.state.status === 'ended' || runGate.state.status === 'probing') runGate.close();
    };
  }, []);

  // no typing while the leave dialog is open
  useEffect(() => {
    if (linkRef.current) linkRef.current.paused = ask;
  }, [ask]);

  /** Off /run: the guard entry first, so Back from there skips /run (as /play). */
  const leaveTo = (to: string) => {
    if (exiting.current) return;
    exiting.current = true;
    if ((history.state as Record<string, unknown> | null)?.[GUARD]) {
      addEventListener('popstate', () => navigate(to, { replace: true }), { once: true });
      history.back();
    } else navigate(to, { replace: true });
  };

  // Back: while the run lives, put the guard back and ask; once it is over, the map
  useEffect(() => {
    history.pushState({ [GUARD]: true }, '');
    const onPop = () => {
      if (exiting.current) return;
      const s = runGate.state.status;
      if (s === 'live' || s === 'leaving' || s === 'probing' || s === 'entering') {
        history.pushState({ [GUARD]: true }, '');
        if (s === 'live') setAsk(true);
        return;
      }
      exiting.current = true;
      const back = mapPathOf(runGate.state.stage);
      runGate.close();
      navigate(back, { replace: true });
    };
    addEventListener('popstate', onPop);
    return () => removeEventListener('popstate', onPop);
  }, []);

  // where the page goes when the run is gone for it
  useEffect(() => {
    const g = runGate.state; // not `view`: the probe sent as the page mounted is already under way
    if (g.status !== 'none') return;
    if (g.refusal && g.stage) return leaveTo(stagePath(g.stage)); // 再打一次 refused: its 備戰室 says why
    leaveTo(g.exit === 'lobby' ? '/' : mapPathOf(g.stage));
  }, [view.status, view.exit, view.refusal]);
  useEffect(() => {
    if (view.status !== 'live') setAsk(false);
  }, [view.status]);

  // the result card's keys
  const card = cardShown(session, view.status);
  const again = () => {
    if (view.stage) void runGate.enter(view.stage, dungeonWeapon(l.weapon));
  };
  const toMap = () => runGate.close();
  const keys = useRef({ again, toMap });
  keys.current = { again, toMap };
  useEffect(() => {
    if (!card) return;
    const awake = performance.now() + HOTKEY_DELAY_MS;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || performance.now() < awake || document.querySelector('#rewardOverlay')) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        keys.current.again();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        keys.current.toMap();
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [card]);

  // a level-up, then (docs/SPEC-pve-flawless.md §4) a frame the run granted: the reward pages once the XP bar has run (as /results), once per run
  const rewardFor = useRef(0);
  const rewardTimer = useRef(0);
  useEffect(() => () => clearTimeout(rewardTimer.current), []);
  const xpDone = () => {
    const a = view.end?.award;
    if (!a || rewardFor.current === view.seq) return;
    rewardFor.current = view.seq;
    const rs = runRewards(a.levelBefore, a.levelAfter, a.frame);
    if (rs.length) rewardTimer.current = window.setTimeout(() => rs.forEach(pushReward), REWARD_AFTER_MS);
  };

  // the server took this tab back to a public match instead (an `enter` with one under way)
  if (phase === 'match') return <Redirect to="/play" replace />;
  const m = session?.model ?? null;
  const st = m?.stage ? STAGES[m.stage] : null;
  const now = session ? session.link.now() : 0;
  const mphase = m?.phase ?? null;
  const intro = m?.stage ? t.dungeon.stage[m.stage] : null;
  const bannerAge = m && st && m.wave >= 0 && mphase === 'playing' ? now - m.waveAt : Infinity;
  // docs/SPEC-pve-stage2.md (appendix, decision 14): the boss wave's banner is the boss's name (`StageDef.boss`);
  // docs/SPEC-pve-stage3.md §2: a stage with no boss announces every wave by its number
  const wb = m && st ? waveBanner(st, m.wave) : null;
  const banner = bannerAge < BANNER_MS && wb ? (wb.boss ? t.dungeon.monster[wb.boss] : t.dungeon.wave(wb.n)) : null;
  // the run's clock stops when the last wave is cleared (rebuilt from the welcome when taken back)
  const clockMs = m && m.playingSince ? (m.inscriptionSince || now) - m.playingSince : 0;
  const end = view.status === 'ended' ? view.end : null;
  const running = view.status === 'live' || view.status === 'leaving';
  // 再打一次 pressed: the card stays (its key says 進關中…) until the new run's welcome
  const shownEnd = card && end ? end : view.status === 'entering' && m?.end ? m.end : null;
  const up = runGate.up();

  return (
    <div id="run" class="pointer-events-none absolute inset-0 z-10 font-game text-fg">
      {/* top left: 離開 and the wave / time line */}
      {m && running ? (
        <div class="absolute top-3.5 left-4 flex items-center gap-3">
          <button
            id="runLeave"
            type="button"
            tabIndex={-1}
            class="btn-paint btn-paint-room pointer-events-auto gap-2 font-game leading-none"
            disabled={view.status === 'leaving'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setAsk(true)}
          >
            <span aria-hidden="true">⚑</span>
            {view.status === 'leaving' ? t.chapter.leaving : t.chapter.leave}
          </button>
          {(mphase === 'playing' || mphase === 'inscription') && st ? (
            <div id="runWave" class="rounded-md border-2 border-edge bg-[rgb(8_20_38/0.8)] px-3 py-1 text-[15px]">
              {t.chapter.waveOf(m.wave + 1, st.waves.length)}
              <span class="text-muted"> · </span>
              <span id="runClock" class="tabular-nums">{runClock(clockMs)}</span>
            </div>
          ) : null}
          {!up ? <div class="animate-pulse text-base font-bold text-[#ffb347] text-shadow-[2px_2px_0_#02070f]">{t.chapter.reconnecting}</div> : null}
        </div>
      ) : null}
      {mphase === 'countdown' && m && intro ? (
        <>
          <div id="runIntro" class="absolute inset-x-0 top-[6%] flex flex-col items-center gap-1 px-6 text-center text-shadow-[2px_2px_0_#02070f]">
            <span class="text-[15px] text-muted">{intro.chapter}</span>
            <span class="font-title text-[40px] font-bold text-gold">{intro.name}</span>
            <span class="text-[17px]">{intro.line1}</span>
            <span class="text-[17px]">{intro.line2}</span>
          </div>
          <div class="absolute inset-0 flex items-center justify-center font-title text-[96px] font-bold text-gold text-shadow-[4px_4px_0_#02070f]">{Math.max(1, Math.ceil((m.phaseEndsAt - now) / 1000))}</div>
        </>
      ) : null}
      {banner && st ? (
        <div
          id="runBanner"
          class={cn('absolute inset-x-0 top-[22%] flex justify-center font-title font-bold text-shadow-[4px_4px_0_#02070f]', wb?.boss ? 'text-[56px] text-enemy' : 'text-[48px] text-gold')}
          style={{ opacity: Math.max(0, Math.min(1, (BANNER_MS - bannerAge) / FADE_MS)) }}
        >
          {banner}
        </div>
      ) : null}
      {shownEnd ? (
        <ResultCard
          end={shownEnd}
          hadFlawless={!!view.stage && !!flawlessHad?.includes(view.stage)}
          entering={view.status === 'entering'}
          onAgain={again}
          onMap={toMap}
          onXpDone={xpDone}
          onLevelUp={() => sfx.play('levelUp')}
        />
      ) : null}
      {ask ? (
        <div class="pointer-events-auto">
          <SurrenderDialog
            watching={false}
            text={{ title: t.chapter.leaveTitle, body: t.chapter.leaveBody, stay: t.chapter.leaveStay, confirm: t.chapter.leaveConfirm }}
            onStay={() => setAsk(false)}
            onSurrender={() => {
              setAsk(false);
              runGate.abandon();
            }}
          />
        </div>
      ) : null}
    </div>
  );
}

/**
 * The card is up: the run is over and its moment has passed — cleared with the inscription typed, the purification plays
 * first (docs/SPEC-pve-run-polish.md §3: `resultsHoldMs`, never more than 3 s); failed, a beat (as /dungeon).
 */
function cardShown(s: DungeonSession | null, status: string): boolean {
  const m = s?.model;
  if (status !== 'ended' || !m?.end) return false;
  return s!.link.now() - m.endAt >= resultsHoldMs(m.end.result, inscribed(m.inscription));
}

type DgEnd = NonNullable<DungeonSession['model']['end']>;

/**
 * §1.5: the result card — 通關 / 失敗 (or, aborted, 這場不計), the run's four numbers, then what `award` carries (never worked
 * out here): the XP bar (a level-up shows on it, its reward page after), the coins, the first-clear mark; under them
 * (docs/SPEC-pve-grimoire.md §4) the grimoire's block when the award has one. No award (nothing was written): the numbers only. Two keys, after a failure too: 再打一次, 回地圖.
 */
function ResultCard({
  end,
  hadFlawless,
  entering,
  onAgain,
  onMap,
  onXpDone,
  onLevelUp,
}: {
  end: DgEnd;
  hadFlawless: boolean;
  entering: boolean;
  onAgain: () => void;
  onMap: () => void;
  onXpDone: () => void;
  onLevelUp: () => void;
}) {
  const t = useT();
  // once per end: the XP bar runs again whenever its award object changes (the hint reads the account as it was when the card came up)
  const c = useMemo(() => runCard(end, hadFlawless), [end]);
  const aborted = c.title === 'aborted';
  const nums = c.numbers;
  return (
    <div class="pointer-events-auto absolute inset-0 flex items-center justify-center bg-[rgb(3_9_18/0.45)] p-4">
      <div
        id="runEnd"
        data-result={end.result}
        data-flawless={c.flawless ? '1' : undefined}
        class={cn(
          'flex w-[26rem] max-w-full flex-col items-center gap-3 border-2 bg-panel-solid px-6 py-5 shadow-[8px_8px_0_rgb(2_7_15/0.7)]',
          c.flawless ? 'border-[#e5c981] shadow-[8px_8px_0_rgb(2_7_15/0.7),0_0_28px_rgb(255_209_102/0.35)]' : 'border-edge',
        )}
      >
        {/* docs/SPEC-pve-flawless.md §4: above everything, bigger and gold — the seal stamps down beside the headline */}
        {c.flawless ? (
          <div id="runFlawless" class="-mb-1 flex items-center gap-3">
            <img src={spriteUrl('flawless_seal.webp')} alt="" draggable={false} class="size-[64px] -rotate-6 drop-shadow-[0_3px_0_rgb(2_7_15/0.6)] motion-safe:animate-[grim-stamp_520ms_ease-out_150ms_both]" />
            <span class="font-title text-[42px] leading-none font-bold text-[#ffd45a] text-shadow-[3px_3px_0_#3a2400]">{t.dungeon.flawless}</span>
          </div>
        ) : null}
        <h2 id="runEndTitle" class={cn('m-0 font-title text-[34px] font-bold text-shadow-[3px_3px_0_#02070f]', c.title === 'cleared' ? 'text-self' : aborted ? 'text-muted' : 'text-enemy')}>
          {c.title === 'cleared' ? t.dungeon.cleared : aborted ? t.chapter.aborted : t.dungeon.failed}
        </h2>
        {aborted ? <p class="m-0 text-center text-[15px] text-muted">{t.error.match_aborted}</p> : null}
        {nums ? (
          <div class="grid w-full grid-cols-2 gap-x-4 gap-y-0.5 text-[15px]">
            <span class="text-muted">{t.dungeon.time}</span>
            <span id="runEndTime">{runClock(nums.ms)}</span>
            <span class="text-muted">{t.dungeon.accuracy}</span>
            <span id="runEndAccuracy">{nums.accuracy === null ? '—' : `${(nums.accuracy * 100).toFixed(1)}%`}</span>
            <span class="text-muted">{t.dungeon.wpm}</span>
            <span id="runEndWpm">{wpmText(nums.wpm)}</span>
            <span class="text-muted">{t.dungeon.dmgTaken}</span>
            <span id="runEndDmg">{nums.dmgTaken}</span>
          </div>
        ) : null}
        {c.hurt !== null ? (
          <p id="runHurtHint" class="-mt-1 mb-0 text-center text-[13px] text-muted">
            {t.dungeon.hurtHint(c.hurt)}
          </p>
        ) : null}
        {c.xp ? (
          <div id="runAward" class="flex w-full flex-col gap-2 border-t-2 border-rule pt-3">
            <XpBar award={c.xp} durationMs={end.ms} onLevelUp={onLevelUp} onDone={onXpDone} />
            <div class="flex items-center justify-center gap-3">
              <span id="runCoins" class="flex items-center gap-1.5 text-[22px] font-bold text-amber tabular-nums" title={t.currency.soft}>
                <SoftCurrencyIcon size={24} />
                {`+${c.coins ?? 0}`}
              </span>
              {c.firstClear ? (
                <span id="runFirstClear" class="rounded-full border border-gold-deep bg-[rgb(233_185_73/0.18)] px-2.5 py-px text-[13px] font-bold text-amber">
                  ★ {t.chapter.firstClearMark}
                </span>
              ) : null}
            </div>
            {/* docs/SPEC-pve-flawless.md §4: the stage's first flawless clear's coins, a line of their own (already in the total above) */}
            {c.flawlessCoins !== null ? (
              <div id="runFlawlessCoins" class="flex items-center justify-center gap-2 text-[15px] font-bold text-[#ffd45a]">
                <img src={spriteUrl('flawless_seal.webp')} alt="" draggable={false} class="size-5" />
                {t.dungeon.flawlessCoins}
                <span class="flex items-center gap-1 tabular-nums">
                  {`+${c.flawlessCoins}`}
                  <SoftCurrencyIcon size={18} />
                </span>
              </div>
            ) : null}
            {c.grimoire ? <GrimoireBlock g={c.grimoire} t={t} /> : null}
          </div>
        ) : c.grimoire ? (
          <div class="w-full border-t-2 border-rule pt-3">
            <GrimoireBlock g={c.grimoire} t={t} />
          </div>
        ) : null}
        <div class="mt-1 flex gap-3">
          <button id="runAgain" type="button" class="btn-paint btn-paint-start text-[20px]" disabled={entering} onClick={onAgain}>
            {entering ? t.chapter.entering : t.chapter.again}
          </button>
          <button id="runToMap" type="button" class="btn-paint btn-paint-room min-w-[130px]" onClick={onMap}>
            {t.chapter.toMap}
          </button>
        </div>
      </div>
    </div>
  );
}
