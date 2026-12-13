import { useEffect, useRef, useState } from 'preact/hooks';
import { Redirect, useLocation } from 'wouter-preact';
import { veil } from '../ui/CloudVeil.js';
import { normalizeRoomCode, type ErrorCode, type WeaponId } from '@typewizard/shared';
import { useLoadout } from '../account/loadout.js';
import { BackToLobby, Frame } from '../components/Frame.js';
import { RoomCode, RoomSettingsCard, RoomSlots } from '../components/Room.js';
import { startBlockText, useT } from '../i18n/index.js';
import { useServices } from '../services.js';
import { useStore } from '../ui/store.js';

/** Leaving the room (←, 離開房間, Esc, a click beside the panel) goes back to the lobby's 自訂 layer (建立房間 / 加入房間), like
 *  加入房間's back (LobbyPage reads ?custom=1). */
const BACK = '/?custom=1';

/** Room errors that leave nothing to show but a card (the room is not mine to be in); worded by `t.error[code]`. */
const FATAL: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['room_not_found', 'room_full', 'room_playing_full', 'room_rate_limited']);
/** docs/SPEC-room-spectate.md §1.7 / §1.9: the pages a member may visit (outfit, shop) without leaving the room. */
const DETOUR = /^\/(?:wizard|shop)$/;

/**
 * docs/SPEC-room-spectate.md §1.7 / §1.9, for the detour pages (/wizard, /shop): where their way back goes — the private room
 * I am still in, else the lobby — and, as they close, out of the room unless going back to it, to the other detour page or into
 * the match (the room page's own rule).
 */
export function useRoomHome(): string {
  const { client } = useServices();
  const room = client.lobbyRoom.get();
  const home = room && !room.practice ? `/room/${room.code}` : (detourHome ?? '/');
  useEffect(
    () => () => {
      if (room && location.pathname !== home && !DETOUR.test(location.pathname) && client.session.get().phase !== 'match') client.leaveRoom();
      if (!DETOUR.test(location.pathname)) detourHome = null; // off the detour pages: the next visit starts from the lobby again
    },
    [],
  );
  return home;
}

/**
 * docs/SPEC-pve-entrance.md §1.4: another pre-fight page that sends the player to the detour pages (a stage's 備戰室 → 換裝)
 * sets where their way back goes; a private room still wins. Kept while going between the detour pages, dropped on leaving them.
 */
let detourHome: string | null = null;
export function detourFrom(path: string): void {
  detourHome = path;
}

/**
 * `/room/CODE` (spec v2.19 §1.2): the code, the players, the host's settings and START. Entering
 * joins (a guest session first, like START; the room I just created is already mine); leaving
 * the page — anywhere but into the match — leaves the room. A dropped socket rejoins on reconnect.
 */
export function RoomPage({ params }: { params: { code?: string } }) {
  const raw = params.code ?? '';
  const code = raw.toUpperCase();
  const { client, account, prefs } = useServices();
  const { phase, connected } = useStore(client.session);
  const room = useStore(client.lobbyRoom);
  const err = useStore(client.roomError);
  const l = useLoadout();
  const [, navigate] = useLocation();
  const [refused, setRefused] = useState(false);
  const entered = useRef(false);
  // v2.32.10 §1.2 (short version): the match started → roll the clouds in, then go to /play under them.
  const [veiled, setVeiled] = useState(false);
  useEffect(() => {
    if (phase === 'match' && !veiled) void veil.cover().then(() => setVeiled(true));
  }, [phase]);
  const wasConnected = useRef(connected);
  const practice = useStore(prefs.practice);
  const t = useT();

  const enter = async () => {
    entered.current = true;
    if (account && !(await account.beforePlay())) {
      setRefused(true);
      return;
    }
    void client.joinRoom(code, l.name, l.weapon);
  };

  useEffect(() => {
    if (raw !== code || !normalizeRoomCode(code)) return;
    const cur = client.lobbyRoom.get();
    if (!cur || cur.code !== code) void enter();
    else {
      entered.current = true;
      client.refreshRoomLook(l.weapon); // docs/SPEC-room-spectate.md §1.7: back (from /wizard): my outfit and weapon as they are now
    }
    return () => {
      // Into the match (phase 'match'): stay. To change outfit or shop (§1.9): stay, but not ready any more. Anywhere else: out of the room.
      if (client.session.get().phase === 'match') return;
      if (!DETOUR.test(location.pathname)) return client.leaveRoom();
      const r = client.lobbyRoom.get();
      if (r?.members.find((m) => m.id === r.youId)?.ready) client.setRoomReady(false);
    };
  }, [raw]);

  // The socket came back (net reconnects by itself): the server forgot me — join again.
  useEffect(() => {
    const back = connected && !wasConnected.current;
    wasConnected.current = connected;
    if (back && entered.current && !client.lobbyRoom.get() && !(err && FATAL.has(err.code))) void enter();
  }, [connected]);

  // docs/SPEC-room-spectate.md §1.4 / §1.8: the host sent me out, or my other tab took my place — to the lobby (which flashes why).
  useEffect(() => {
    if (err?.code === 'room_kicked' || err?.code === 'joined_elsewhere') navigate('/', { replace: true });
  }, [err]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || (e.target as HTMLElement | null)?.tagName === 'TEXTAREA') return;
      navigate(BACK, { replace: true });
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  if (raw !== code) return <Redirect to={`/room/${code}`} replace />;
  if (phase === 'match' && veiled) return <Redirect to="/play" replace />;
  if (refused) return <Redirect to="/" replace />;

  const mine = room && room.code === code ? room : null;
  const fatal = !mine && (!normalizeRoomCode(code) ? t.error.room_not_found : err && (FATAL.has(err.code) || err.code === 'draining') ? t.error[err.code] : null);
  const host = mine?.members.find((m) => m.host) ?? null;
  const isHost = !!mine && host?.id === mine.youId;
  const self = mine?.members.find((m) => m.id === mine.youId);
  const ready = !!self?.ready;
  const pickWeapon = (w: WeaponId) => {
    l.setWeapon(w);
    client.setRoomWeapon(w);
  };

  // START stays in the frame's footer, always in view however long the player list is.
  const foot = mine ? (
    <div class="flex flex-col items-center gap-1">
      {err && !FATAL.has(err.code) ? <p class="m-0 text-[13px] text-enemy">{t.error[err.code]}</p> : null}
      {mine.status === 'playing' ? (
        <p class="m-0 min-h-[18px] text-[13px] text-muted">{t.room.playingShort}</p>
      ) : isHost ? (
        <>
          <button id="startRoom" type="button" class="btn-paint btn-paint-start" disabled={!mine.canStart} onClick={() => client.startRoom()}>
            {t.common.start}
          </button>
          <p class="m-0 min-h-[18px] text-[13px] text-muted">{mine.canStart || !mine.startBlock || mine.startBlock.code === 'not_ready' ? ' ' : startBlockText(t, mine.startBlock)}</p>
        </>
      ) : self?.spectator ? (
        // docs/SPEC-room-spectate.md §1.6: a spectator has nothing to ready
        <p id="spectatingNote" class="m-0 flex min-h-[64px] items-center text-[15px] text-muted phone:text-center">
          {t.room.spectatingNote}
        </p>
      ) : (
        <>
          {/* docs/SPEC-room-ready.md: the host can start once everyone else is ready */}
          <button id="readyRoom" type="button" class={ready ? 'btn-paint btn-paint-nav min-w-[200px] text-[22px]' : 'btn-paint btn-paint-start'} aria-pressed={ready} onClick={() => client.setRoomReady(!ready)}>
            {ready ? t.room.unready : t.room.ready}
          </button>
          <p class="m-0 min-h-[18px]" />
        </>
      )}
      <button id="leaveRoom" type="button" class="btn-text phone:min-h-11" onClick={() => navigate(BACK, { replace: true })}>
        {t.room.leave}
      </button>
    </div>
  ) : undefined;

  return (
    <Frame
      id="room"
      onBackdrop={() => navigate(BACK, { replace: true })}
      paper
      wide
      bodyClass="pb-1.5"
      footClass="pt-2.5"
      foot={foot}
      head={
        // docs/SPEC-mobile-playable.md §1.7: on a phone the code and 邀請 go under the title (the header's one row is too
        // narrow); `contents` leaves the desktop's header row as it was
        <div class="contents phone:flex phone:min-w-0 phone:flex-1 phone:flex-wrap phone:items-center phone:gap-x-2 phone:gap-y-1">
          <BackToLobby id="roomBack" to={BACK} />
          <h2 class="frame-title">{t.room.title}</h2>
          {mine ? <RoomCode code={mine.code} /> : null}
        </div>
      }
    >
      {fatal ? (
        <div id="roomError" class="flex min-h-[60%] flex-col items-center justify-center gap-4 text-[18px] text-muted [&_b]:text-[26px] [&_b]:text-fg">
          <b>{fatal}</b>
          <button type="button" class="btn-plain" onClick={() => navigate('/', { replace: true })}>
            {t.common.toLobby}
          </button>
        </div>
      ) : !mine ? (
        <div class="flex min-h-[60%] flex-col items-center justify-center gap-4 text-[18px] text-muted">{connected ? t.room.entering : t.common.connecting}</div>
      ) : (
        <div id="roomBody" class="flex flex-col gap-3.5">
          <div class="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-start gap-4 phone:grid-cols-1 phone:gap-3">
            <RoomSlots
              room={mine}
              locks={l.locks}
              onWeapon={pickWeapon}
              onBotWeapon={(id, w) => client.setBotWeapon(id, w)}
              onAddBot={() => client.addBot()}
              onRemoveBot={(id) => client.removeBot(id)}
              onSeat={(seat) => client.setRoomSeat(seat)}
              onKick={(id) => client.kickMember(id)}
              onDress={() => navigate('/wizard')}
            />
            <RoomSettingsCard
              room={mine}
              hostNick={host?.nick ?? '?'}
              initialText={practice.text}
              onChange={(patch) => client.setRoomSettings(patch)}
              onText={(t) => prefs.setPractice({ text: t })}
              onPick={(pick) => prefs.setPractice({ list: pick.kind === 'custom' ? { kind: 'custom' } : pick })}
            />
          </div>
        </div>
      )}
    </Frame>
  );
}
