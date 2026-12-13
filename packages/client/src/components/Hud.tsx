import { cn } from 'cn';
import { COUNTDOWN_GO_MS } from '@typewizard/shared';
import type { ClientState } from '../state.js';
import { useServices, useFrame } from '../services.js';
import { useT } from '../i18n/index.js';
import { EYE_SVG } from './Room.js';
import { useStore } from '../ui/store.js';

/** The big centred 3-2-1 / GO and GO's expanding ring. */
interface SplashView {
  text: string;
  go: boolean;
  scale: number;
  opacity: number;
  ring: { scale: number; opacity: number } | null;
}

interface HudView {
  timer: string;
  low: boolean;
  status: string;
  splash: SplashView | null;
  /** docs/SPEC-room-spectate.md §1.3: watching (the 觀戰中 tag). */
  watching: boolean;
}

/** What the HUD shows at server time `now` (pure: room state in, plain data out). */
export function hudView(state: ClientState, now: number): HudView {
  const room = state.room;
  if (!room) return { timer: '–:––', low: false, status: '', splash: null, watching: false };
  const me = state.self;
  const remaining = Math.max(0, room.phaseEndsAt - now);
  let timer = '–:––';
  let low = false;
  let status = '';
  let splash: { text: string; k: number } | null = null;
  if (room.phase === 'countdown') {
    status = 'Get ready — type an island name above your wizard, then Space';
    // v2.29: until the countdown starts (everyone loaded and the 3 s intro, or the ready timeout)
    // the match intro (MatchIntro) is up instead of a splash.
    if (!room.countdownStartedAt) splash = null;
    else if (remaining <= COUNTDOWN_GO_MS) {
      // GO is the tail of the countdown; typing unlocks only when 'playing' starts.
      splash = { text: 'GO', k: remaining / COUNTDOWN_GO_MS };
    } else {
      const secs = (remaining - COUNTDOWN_GO_MS) / 1000;
      const n = Math.ceil(secs);
      splash = { text: String(n), k: secs - (n - 1) };
    }
  } else if (room.phase === 'playing') {
    const s = Math.ceil(remaining / 1000);
    timer = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    low = s <= 30;
    if (me && !me.alive) {
      status = me.respawnAt ? `Respawning in ${Math.ceil(Math.max(0, me.respawnAt - now) / 1000)}…` : 'Eliminated';
    } else if (me && now < state.thunderUntil(me.id)) status = `Stunned! ${((state.thunderUntil(me.id) - now) / 1000).toFixed(1)} s`;
    else if (me && now < me.frozenUntil) status = 'Frozen!';
    else if (me && me.teleportTo !== null) status = 'Teleporting…';
  }

  return { timer, low, status, splash: splash ? splashView(splash) : null, watching: state.spectating };
}

/** 3-2-1: 1.6× → 1× and fading; GO in my colour with an expanding ring. */
function splashView(s: { text: string; k: number }): SplashView {
  const t = 1 - Math.max(0, Math.min(1, s.k)); // 0 → 1 within the second
  const go = s.text === 'GO';
  return {
    text: s.text,
    go,
    scale: Number((1.6 - 0.6 * Math.min(1, t * 1.6)).toFixed(3)),
    opacity: Number(Math.max(0, 1 - t * t).toFixed(3)),
    ring: go ? { scale: Number((0.6 + t * 2.4).toFixed(3)), opacity: Number((1 - t).toFixed(3)) } : null,
  };
}

/**
 * In-game DOM HUD: timer, status and 3-2-1 / GO (SPEC-caps-lock-hud: the help text is gone; SPEC-room-seat: the kill
 * feed is gone, the leave button sits top left on /play; docs/SPEC-match-no-scoreboard.md: the scoreboard is gone, the
 * islands' own bars show the HP). My typing capsule and status bars
 * live in the scene (SelfInput / SelfBars).
 */
/** `clock` false: no timer (docs/SPEC-tutorial-split.md §1.13: the tutorial has no time limit to show). */
export function Hud({ leave = false, clock = true }: { leave?: boolean; clock?: boolean }) {
  const { client } = useServices();
  const h = useFrame(() => hudView(client.state, client.net.serverNow()));
  const sp = h.splash;
  const t = useT();
  // SPEC-launch-frontend §1.4: the socket dropped mid-match — say so instead of a frozen screen (English, like every in-match text).
  const { connected } = useStore(client.session);
  const slow = useStore(client.netSlow);
  return (
    <div id="hud" class="pointer-events-none absolute inset-0 z-5">
      {/* docs/SPEC-match-no-scoreboard.md: the clock top right (where the scoreboard was; the phone's bar has it there too),
          the status line stays top centre */}
      {clock ? (
        <div id="timer" class={cn('stone absolute top-2 right-3 min-w-28 px-6 py-1.5 text-center text-[26px] font-bold', h.low && 'text-[#c0283f]')}>
          {h.timer}
        </div>
      ) : null}
      <div id="top" class="absolute top-3 left-1/2 -translate-x-1/2 text-center">
        {/* docs/SPEC-connection-warning.md §2: connected but the pings are late — 連線不穩, styled as Reconnecting… */}
        <div id="status" class={cn('min-h-4 text-sm font-bold text-muted text-shadow-[2px_2px_0_#02070f]', (!connected || slow) && 'animate-pulse text-base text-[#ffb347]')}>
          {!connected ? 'Reconnecting…' : slow ? t.match.unstable : h.status}
        </div>
      </div>
      <div class="absolute top-3.5 left-4 flex items-center gap-3">
        {leave ? (
          // Never focused (Space / Enter while typing must not press it): the mouse opens the surrender dialog.
          <button
            id="leave"
            type="button"
            tabIndex={-1}
            class="btn-paint btn-paint-room pointer-events-auto gap-2 font-game leading-none"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => client.surrenderAsk.set(true)}
          >
            <span aria-hidden="true">⚑</span>
            {t.match.leave}
          </button>
        ) : null}
        {/* docs/SPEC-room-spectate.md §1.3: watching, not playing — beside the leave button, off the battlefield */}
        {h.watching ? (
          <div id="spectating" class="stone flex items-center gap-2 px-5 py-2 font-game text-[18px] leading-none font-bold">
            <span class="flex text-[#8a5a12]" aria-hidden="true" dangerouslySetInnerHTML={{ __html: EYE_SVG }} />
            {t.match.spectating}
          </div>
        ) : null}
      </div>
      <div id="goRing" class="pointer-events-none absolute top-[46%] left-1/2 z-[7] -mt-[100px] -ml-[100px] size-[200px] border-[6px] border-self" hidden={!sp?.ring} style={sp?.ring ? `transform:scale(${sp.ring.scale});opacity:${sp.ring.opacity}` : undefined} />
      <div
        id="countdown"
        hidden={!sp}
        class={cn('pointer-events-none absolute top-[46%] left-1/2 z-[8] text-[220px] leading-none font-bold text-fg text-shadow-[8px_8px_0_rgb(2_7_15/0.85)]', sp?.go && 'text-self text-shadow-[8px_8px_0_#0d4a2e]')}
        style={sp ? `transform:translate(-50%, -50%) scale(${sp.scale});opacity:${sp.opacity}` : undefined}
      >
        {sp?.text ?? ''}
      </div>
    </div>
  );
}
