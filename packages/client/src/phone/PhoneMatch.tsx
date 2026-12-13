import { cn } from 'cn';
import type { ComponentChildren } from 'preact';
import { createPortal } from 'preact/compat';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { hudView } from '../components/Hud.js';
import { EYE_SVG } from '../components/Room.js';
import { useT } from '../i18n/index.js';
import { SurrenderDialog } from '../pages/PlayPage.js';
import { useFrame, useServices } from '../services.js';
import type { ClientState } from '../state.js';
import { useStore } from '../ui/store.js';
import { PhoneKeyboard } from './PhoneKeyboard.js';
import { PHONE_LABEL_MAX, setPhoneMatch } from './mode.js';

/** The desktop HUD's view (Hud `hudView`) and whether the match is on. */
function phoneHud(state: ClientState, now: number) {
  return { ...hudView(state, now), playing: state.room?.phase === 'playing' };
}

/**
 * docs/SPEC-mobile-playable.md §1.4: the match in phone mode, in window px (not on the scaled page stage), from the top:
 * the top bar (leave and the clock, in one row; docs/SPEC-match-no-scoreboard.md: no scoreboard), the stage (the scene keeps
 * the islands between the bar and the keyboard: `setPhoneStage`) with the status line, 觀戰中 and 3-2-1 / GO over it, and
 * the on-screen keyboard (not for a spectator). The surrender question is the desktop's dialog. Nothing on it scrolls,
 * zooms or selects; it is the visible height (dvh: Safari's address bar).
 * §1.6: /tutorial shows the same screen — without the leave button (the desktop's tutorial HUD has none) and with its
 * step bar (`head`) under the top bar; the stage starts below it, so the bar never covers an island.
 */
/** `clock` false: no timer (docs/SPEC-tutorial-split.md §1.13: the tutorial). */
export function PhoneMatch({ leave = true, head, clock = true }: { leave?: boolean; head?: ComponentChildren; clock?: boolean }) {
  const { client } = useServices();
  const t = useT();
  const ask = useStore(client.surrenderAsk);
  const { connected } = useStore(client.session);
  const slow = useStore(client.netSlow);
  const h = useFrame(() => phoneHud(client.state, client.net.serverNow()));
  const root = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const below = useRef<HTMLDivElement>(null);
  const kb = useRef<HTMLDivElement | null>(null);
  const watching = h.watching;

  useLayoutEffect(() => {
    const el = root.current!;
    setPhoneMatch(true);
    // The canvas px the bar and the keyboard cover (measured against the canvas: the page and the canvas may not be the
    // same height while Safari's address bar slides).
    const read = () => {
      const c = client.scene.app.canvas.getBoundingClientRect();
      const tb = (below.current ?? top.current)?.getBoundingClientRect();
      const kr = kb.current?.getBoundingClientRect();
      client.scene.setPhoneStage({
        top: Math.max(0, Math.round((tb?.bottom ?? c.top) - c.top)),
        bottom: Math.max(0, Math.round(c.bottom - (kr?.top ?? el.getBoundingClientRect().bottom))),
        labelMax: PHONE_LABEL_MAX,
      });
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    if (top.current) ro.observe(top.current);
    if (below.current) ro.observe(below.current);
    if (kb.current) ro.observe(kb.current);
    addEventListener('resize', read);
    // No scrolling, pull-to-refresh or pinch from anywhere on the match (iOS: also its own gesture events).
    const stop = (e: Event) => e.preventDefault();
    el.addEventListener('touchmove', stop, { passive: false });
    document.addEventListener('gesturestart', stop);
    return () => {
      ro.disconnect();
      removeEventListener('resize', read);
      el.removeEventListener('touchmove', stop);
      document.removeEventListener('gesturestart', stop);
      client.scene.setPhoneStage(null);
      setPhoneMatch(false);
    };
  }, [watching]);

  const sp = h.splash;
  return createPortal(
    <div
      ref={root}
      id="phoneMatch"
      class="fixed inset-x-0 top-0 z-[5] flex h-dvh touch-none flex-col font-game text-fg select-none [-webkit-tap-highlight-color:transparent] [-webkit-touch-callout:none]"
    >
      <div
        ref={top}
        id="top"
        class="flex flex-none items-center gap-1.5 bg-[linear-gradient(rgb(3_9_18/0.7),rgb(3_9_18/0.35)_75%,transparent)] px-1.5 pt-[max(6px,env(safe-area-inset-top))] pb-1.5"
      >
        {/* the desktop's leave button (the stone secondary button, docs/SPEC-button-art.md); never focused */}
        {leave ? (
          <button
            id="leave"
            type="button"
            tabIndex={-1}
            class="btn-paint btn-paint-room flex-none gap-1.5 font-game leading-none"
            onClick={() => client.surrenderAsk.set(true)}
          >
            <span aria-hidden="true">⚑</span>
            {t.match.leave}
          </button>
        ) : null}
        <div class="flex-1" />
        {clock ? (
          <div id="timer" class={cn('stone flex-none px-3 py-2 text-[19px] leading-none font-bold tabular-nums', h.low && 'text-[#c0283f]')}>
            {h.timer}
          </div>
        ) : null}
      </div>
      {head ? (
        <div ref={below} class="flex-none px-1.5 pb-1">
          {head}
        </div>
      ) : null}
      {/* the stage shows through here (the scene keeps the islands clear of the bar and the keyboard) */}
      <div class="relative flex-1 overflow-hidden">
        <div class="absolute inset-x-0 top-1 flex flex-col items-center gap-1 px-2">
          {/* docs/SPEC-room-spectate.md §1.3: watching, not playing */}
          {watching ? (
            <div id="spectating" class="stone flex items-center gap-1.5 px-4 py-1 text-[14px] leading-none font-bold">
              <span class="flex text-[#8a5a12]" aria-hidden="true" dangerouslySetInnerHTML={{ __html: EYE_SVG }} />
              {t.match.spectating}
            </div>
          ) : null}
          {/* the desktop's status line (English, like every in-match text); the countdown's long how-to stays off a phone */}
          <div
            id="status"
            class={cn(
              'min-h-4 rounded-xs px-2 text-center text-[13px] leading-5 font-bold text-muted text-shadow-[1px_1px_0_#02070f]',
              connected && !slow && h.playing && h.status && 'bg-[rgb(3_9_18/0.45)]',
              (!connected || slow) && 'animate-pulse bg-[rgb(3_9_18/0.6)] px-3 py-0.5 text-[15px] text-[#ffb347]',
            )}
          >
            {/* docs/SPEC-connection-warning.md §2: 連線不穩 between Reconnecting… and the status */}
            {!connected ? 'Reconnecting…' : slow ? t.match.unstable : h.playing ? h.status : ''}
          </div>
        </div>
        <div id="goRing" class="absolute top-1/2 left-1/2 -mt-[60px] -ml-[60px] size-[120px] border-4 border-self" hidden={!sp?.ring} style={sp?.ring ? `transform:scale(${sp.ring.scale});opacity:${sp.ring.opacity}` : undefined} />
        <div
          id="countdown"
          hidden={!sp}
          class={cn('absolute top-1/2 left-1/2 text-[120px] leading-none font-bold text-fg text-shadow-[5px_5px_0_rgb(2_7_15/0.85)]', sp?.go && 'text-self text-shadow-[5px_5px_0_#0d4a2e]')}
          style={sp ? `transform:translate(-50%, -50%) scale(${sp.scale});opacity:${sp.opacity}` : undefined}
        >
          {sp?.text ?? ''}
        </div>
      </div>
      {watching ? <div class="h-[env(safe-area-inset-bottom)] flex-none" /> : <PhoneKeyboard rootRef={kb} />}
      {ask ? <SurrenderDialog watching={client.state.spectating} onStay={() => client.surrenderAsk.set(false)} onSurrender={() => client.surrender()} /> : null}
    </div>,
    document.body,
  );
}
