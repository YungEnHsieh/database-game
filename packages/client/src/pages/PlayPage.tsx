import { useEffect, useRef } from 'preact/hooks';
import { useLocation } from 'wouter-preact';
import { Frame } from '../components/Frame.js';
import { Hud } from '../components/Hud.js';
import { MatchIntro } from '../components/MatchIntro.js';
import { GuideCoach } from '../components/GuideCoach.js';
import { useT } from '../i18n/index.js';
import { veil } from '../ui/CloudVeil.js';
import { useFrame, useServices } from '../services.js';
import { useStore } from '../ui/store.js';
import { usePhone } from '../phone/mode.js';
import { PhoneMatch } from '../phone/PhoneMatch.js';

/** History entry pushed on top of /play so Back opens the surrender dialog instead of leaving (docs/SPEC-room-seat.md §3). */
const GUARD = 'twPlayGuard';

/**
 * `/play`: the match HUD over the scene; v2.29: the match intro (配對成功) until the countdown starts. SPEC-room-seat: the
 * leave button and Back open the surrender dialog; surrendering goes back to the private room or the lobby, the end moves
 * on to /results; without a match (reload) → /.
 */
/**
 * /play's match intro (MatchIntro), while the match page shows. App draws it apart from the page: it goes over the cloud
 * veil, so it sits on a stage of its own (docs/SPEC-small-window-fit.md §1.4).
 */
export function PlayIntro() {
  const { client } = useServices();
  const { phase } = useStore(client.session);
  return phase === 'match' ? <MatchIntro /> : null;
}

export function PlayPage() {
  const { client } = useServices();
  const { phase } = useStore(client.session);
  const ask = useStore(client.surrenderAsk);
  const phone = usePhone();
  const [, navigate] = useLocation();
  const exiting = useRef(false);

  useEffect(() => () => client.surrender(), []);
  // docs/SPEC-game-guide.md §1.6, §1.10: a game-guide match (the server says which in the room) has its one cue; no other
  // match has hints on the scene
  const guide = useFrame(() => !!client.state.room?.guide);
  // v2.32.10 §1.1: arrived under the cloud veil — the match intro shows on top of the clouds; they part when the server
  // starts the countdown (v2.35.1: the moment the intro docks at the top), so the timing follows the server's MATCH_INTRO_MS.
  useEffect(() => {
    let id = 0;
    const check = () => {
      const room = client.state.room;
      const started = !room || room.phase !== 'countdown' || (room.countdownStartedAt !== undefined && client.net.serverNow() >= room.countdownStartedAt);
      if (started) veil.reveal();
      else id = requestAnimationFrame(check);
    };
    id = requestAnimationFrame(check);
    return () => cancelAnimationFrame(id);
  }, []);

  // Back during the match: the guard entry is popped — put it back and ask instead of leaving.
  useEffect(() => {
    if (client.session.get().phase !== 'match') return;
    history.pushState({ [GUARD]: true }, '');
    const onPop = () => {
      if (exiting.current || client.session.get().phase !== 'match') return;
      history.pushState({ [GUARD]: true }, '');
      client.surrenderAsk.set(true);
    };
    addEventListener('popstate', onPop);
    return () => removeEventListener('popstate', onPop);
  }, []);

  // Off /play when the match is over for me: drop the guard entry first, so Back from there skips /play.
  useEffect(() => {
    if (phase === 'match') return;
    const room = client.lobbyRoom.get();
    const to = phase === 'ended' ? '/results' : phase === 'series' ? '/series' : phase === 'room' && room ? `/room/${room.code}` : '/';
    if ((history.state as Record<string, unknown> | null)?.[GUARD]) {
      exiting.current = true;
      addEventListener('popstate', () => navigate(to, { replace: true }), { once: true });
      history.back();
    } else navigate(to, { replace: true });
  }, [phase]);

  if (phase !== 'match') return null;
  // docs/SPEC-mobile-playable.md §1.4: a phone's match screen (top bar, keyboard, its own surrender card), in window px
  const coach = guide ? <GuideCoach phone={phone} /> : null;
  if (phone)
    return (
      <>
        <PhoneMatch />
        {coach}
      </>
    );
  return (
    <>
      <Hud leave />
      {coach}
      {ask ? <SurrenderDialog watching={client.state.spectating} onStay={() => client.surrenderAsk.set(false)} onSurrender={() => client.surrender()} /> : null}
    </>
  );
}

/**
 * The surrender question in the settings-size dialog frame; the match goes on behind it. docs/SPEC-room-spectate.md §1.3: a
 * spectator is asked about leaving the room instead. docs/SPEC-mobile-playable.md §1.4: the phone's match shows it too
 * (phone/PhoneMatch.tsx), its two buttons one above the other.
 */
export function SurrenderDialog({
  watching,
  onStay,
  onSurrender,
  text,
}: {
  watching: boolean;
  onStay: () => void;
  onSurrender: () => void;
  /** docs/SPEC-pve-entrance.md §1.5: another way of giving up (a dungeon run's 離開) in the same dialog — its four lines. */
  text?: { title: string; body: string; stay: string; confirm: string };
}) {
  const t = useT();
  const m = t.match;
  const [title, body, stay, confirm] = text
    ? [text.title, text.body, text.stay, text.confirm]
    : watching
      ? [m.leaveWatchTitle, m.leaveWatchBody, m.leaveWatchStay, m.leaveWatchConfirm]
      : [m.surrenderTitle, m.surrenderBody, m.surrenderStay, m.surrenderConfirm];
  useEffect(() => {
    // Nothing is focused, so Space / Enter typed out of habit press nothing; Esc = keep playing; stopped here so the typing input (on window) does not take it as "clear my word".
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onStay();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return (
    <Frame
      id="surrender"
      paper
      onBackdrop={onStay}
      pageClass="z-30 bg-[rgb(3_9_18/0.55)]"
      head={
        <h2 class="frame-title">
          {watching ? null : <span aria-hidden="true">⚑ </span>}
          {title}
        </h2>
      }
      foot={
        <div class="flex items-center justify-center gap-5 phone:flex-col phone:gap-3">
          <button id="surrenderStay" type="button" class="btn-paint btn-paint-start min-w-[220px] px-10 text-[24px] phone:w-full phone:min-w-0" onClick={onStay}>
            {stay}
          </button>
          {/* the mouse only (never focused) */}
          <button id="surrenderConfirm" type="button" tabIndex={-1} class="btn-paint btn-paint-room text-[#9b2335] phone:w-full" onMouseDown={(e) => e.preventDefault()} onClick={onSurrender}>
            {confirm}
          </button>
        </div>
      }
    >
      <p class="m-0 py-3 text-center text-[17px] leading-relaxed">{body}</p>
    </Frame>
  );
}
