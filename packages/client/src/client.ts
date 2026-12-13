import {
  classifyTarget,
  findIsland,
  isAllCaps,
  type ErrorCode,
  type GameMode,
  type LobbyRoomState,
  type MatchAward,
  type MatchRecord,
  type PlayerAward,
  type SeriesView,
  type RoomSettings,
  type S2C,
  type SandboxC2S,
  type WeaponId,
} from '@typewizard/shared';
import { clientId } from './device.js';
import { phoneMode } from './phone/mode.js';
import { Net, type FullCode } from './net.js';
import { ClientState } from './state.js';
import { TypingInput } from './input.js';
import type { GameScene } from './scene/GameScene.js';
import { loader } from './assets/loader.js';
import { loadPlayersArt } from './assets/matchArt.js';
import type { Sfx } from './audio/sfx.js';
import { wireAudio } from './audio/wire.js';
import { Store } from './ui/store.js';
import { IDLE_FPS, onFrame, pacing } from './ui/frameClock.js';
import { api } from './auth.js';

/** docs/SPEC-asset-tiers.md §1.1: the loader's key for the scene's code (tier 3; the chunk's file name carries a hash). */
export const SCENE_CHUNK = 'js:GameScene';

/** v2.28.5: ms between the match's end and the results page. */
export const END_DELAY_MS = 1500;
/**
 * docs/SPEC-pacing-blend-figures.md §1: the stage's frame rate in a match: every refresh of the screen, whatever its rate
 * (what a browser offers and what web games do; nothing is measured or guessed for it). Animations run on dt.
 */
const STAGE_FPS = Infinity;

/**
 * Where the local player is. `queue`: join sent (or about to be, once the socket is open);
 * `room` (v2.19): in a private room or practice (or entering one), between matches;
 * `match`: welcome received, until the end; `ended`: the results of the last match are up.
 */
/** docs/SPEC-ranked-bo3.md: `series` = between a ranked series' games (its pick, a game's result, or its end by a surrender). */
export type Phase = 'idle' | 'queue' | 'room' | 'match' | 'ended' | 'series';

/** v2.19: why the server refused a room message (v2.33: the code only; pages word it with `t.error[code]`). */
export interface RoomError {
  code: ErrorCode;
  /** Increases with every error (so the same error twice still shows). */
  n: number;
}

const ROOM_ERRORS: ReadonlySet<string> = new Set<ErrorCode>(['room_not_found', 'room_full', 'room_playing_full', 'room_not_host', 'room_words', 'room_cant_start', 'room_rate_limited', 'room_kicked', 'draining']);
/** The room is gone for me (I was never in it, it was deleted, or the host sent me out): nothing to stay in. */
const ROOM_FATAL: ReadonlySet<string> = new Set<ErrorCode>(['room_not_found', 'room_full', 'room_playing_full', 'room_rate_limited', 'room_kicked']);

export interface Session {
  connected: boolean;
  phase: Phase;
  /** docs/SPEC-server-guard.md §1.3: the server refused the connection as full (cleared once let in). */
  full: FullCode | null;
}

// v2.39.2 §4.3: the connection carries this browser's id — the key that takes a public seat back after a disconnect.
const cid = clientId();
const wsUrl = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws${cid ? `?cid=${cid}` : ''}`;

/**
 * The game engine outside React: socket, client-side room mirror, Pixi scene, typing
 * input and audio, wired together as they always were. Pages drive it with join /
 * cancel / surrender / finish and follow `session`; per-frame views subscribe to `onFrame`.
 */
export class GameClient {
  readonly net = new Net(wsUrl);
  readonly state = new ClientState();
  /**
   * The match's stage. docs/SPEC-asset-tiers.md §1.1, §1.7: its code is a chunk of its own, loaded with tier 3 — set once
   * `ready` resolves (the game pages wait for it; nothing else touches it before).
   */
  scene!: GameScene;
  readonly session = new Store<Session>({ connected: false, phase: 'idle', full: null });
  /** docs/SPEC-connection-warning.md: the socket is up but the pings come back late or not at all (the match's 連線不穩). */
  readonly netSlow = new Store(false);
  /**
   * v2.19: the private room I am in, as the server last sent it (null: none). Kept through its
   * matches and results; only leaveRoom / a quick-match join / a fatal room error clear it.
   * (`state.room` is the match's room, so this one lives here.)
   */
  readonly lobbyRoom = new Store<LobbyRoomState | null>(null);
  /** v2.19: the last room error (cleared when a room is entered or left). */
  readonly roomError = new Store<RoomError | null>(null);
  /** docs/SPEC-room-seat.md §3: the surrender dialog is open (the leave button or Back); keys stay out of the game meanwhile. */
  readonly surrenderAsk = new Store(false);
  /** docs/SPEC-ranked-bo3.md: the ranked series I am in, as the server last told it (null: none); `award`: given up between games. */
  readonly series = new Store<{ view: SeriesView; award?: PlayerAward; /** each finished game's record and my pid in it */ games: { record: MatchRecord; me: string }[] } | null>(null);
  /** SPEC-stale-client-ime §1.1: the server runs another version than this page (set once; only a reload clears it). */
  readonly newVersion = new Store<string | null>(null);
  private roomErrorSeq = 0;
  /** The server refused a join: this account has no handle yet (S2C error handle_required). */
  onHandleRequired: (() => void) | null = null;
  /** v2.18: the server refused a join: the weapon is locked for this account (stale lobby state). */
  onWeaponLocked: ((weapon: WeaponId | undefined) => void) | null = null;
  /**
   * Back in the lobby with a line to flash: v2.34.8 this account started a match in another tab; SPEC-match-lifecycle §4
   * the server is restarting (draining: no new match) or dropped my match unrecorded (match_aborted).
   */
  onLobbyError: ((code: 'joined_elsewhere' | 'draining' | 'match_aborted' | 'room_kicked') => void) | null = null;
  /** docs/SPEC-mail-ops.md §1.8: the server says this account's mail changed (S2C `mail`). */
  onMail: (() => void) | null = null;
  /** A match ended; `award` is set when XP was written (v2.16: the Lv badge follows). */
  onMatchEnd: ((award: MatchAward | null) => void) | null = null;
  private input!: TypingInput;

  /** docs/SPEC-tutorial-split.md §1.10: what I have typed so far (the tutorial's send cue reads it). */
  get typed(): string {
    return this.input?.buffer ?? '';
  }
  /** docs/SPEC-mobile-playable.md §1.3: the typing input, for the on-screen keyboard (set by `init()`). */
  get typing(): TypingInput {
    return this.input;
  }
  /** /demo: the keyboard drives the fake match; every submitted word goes here (and no match phase is needed). */
  private demoSubmit: ((word: string) => void) | null = null;
  /**
   * docs/SPEC-demo-sandbox.md: /demo's sandbox room as the server last described it ('off': the server refused, no SANDBOX=1;
   * null: not on /demo). While /demo is open its match is not a `match` session (no lobby redirects, panel locks or resume).
   */
  readonly sandbox = new Store<Extract<S2C, { t: 'sandbox' }> | 'off' | null>(null);
  private sandboxOn = false;
  /** v2.34: /tutorial is on — the lobby music keeps playing under the fake match. */
  tutorial = false;
  /**
   * v2.34.5: the results on screen are the tutorial's (its fake match, no record): where /results' buttons go
   * (`fromSettings`: back to /settings). The lobby music stays; finish() clears it.
   */
  tutorialResult: { fromSettings: boolean } | null = null;
  /** v2.28.5: the results wait END_DELAY_MS after the match's `end` (the last moments — a death, the hat falling — stay on screen). */
  private endTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly frameSubs = new Set<() => void>();

  constructor(
    private readonly sfx: Sfx,
    /** `?auto=1` (screenshots): expose the read-only debug handle. */
    private readonly auto: boolean,
  ) {}

  /** SPEC-stale-client-ime §1.1: `/api/health`'s version vs the build's; a failure is ignored (the next reconnect asks again). */
  private async checkVersion(): Promise<void> {
    if (this.newVersion.get() !== null) return;
    const r = await api.health();
    const v = r.ok ? r.data.version : undefined;
    if (typeof v !== 'string' || !v || v === 'dev' || __APP_VERSION__ === 'dev' || v === __APP_VERSION__) return;
    this.newVersion.set(v);
  }

  private get phase(): Phase {
    return this.session.get().phase;
  }

  private setSession(p: Partial<Session>): void {
    if (p.phase !== undefined && p.phase !== 'match') this.cancelEnd();
    const was = this.phase;
    this.session.set({ ...this.session.get(), ...p });
    // v2.34.4 §3: the battle track is decoded once a match is coming (queued or in a room), not in the lobby.
    if (was === 'idle' && (p.phase === 'queue' || p.phase === 'room')) this.sfx.prepareBattle();
    else if (was !== 'idle' && p.phase === 'idle') this.sfx.dropBattle();
  }

  private cancelEnd(): void {
    if (this.endTimer === null) return;
    clearTimeout(this.endTimer);
    this.endTimer = null;
  }

  private readyResolve!: () => void;
  private stageActive = true;
  /** docs/SPEC-pacing-blend-figures.md §1: the stage draws on ui/frameClock.ts's loop; set while it is subscribed. */
  private stageOff: (() => void) | null = null;
  /**
   * §1: the stage's frame rate — every refresh all through a match, IDLE_FPS with the window in the background or no
   * match on the stage.
   */
  private readonly stageRate = (focused: boolean): number => (focused && this.state.room ? STAGE_FPS : IDLE_FPS);
  private readyReject!: (err: unknown) => void;
  /**
   * v2.34.4: resolves once the scene is built (the game pages wait for it; the shell does not). docs/SPEC-asset-tiers.md
   * §1.1: that is after tier 3 has brought the scene's code and art in, so it may come after the socket is up.
   */
  readonly ready = new Promise<void>((resolve, reject) => {
    this.readyResolve = resolve;
    this.readyReject = reject;
  });
  /** Increases with every `welcome`: a `ready` waiting for the art is sent only for the match it was for. */
  private welcomeSeq = 0;
  /**
   * docs/SPEC-asset-tiers.md §1.4 (changed 2026-11-22): true once the stage is built and tier 3 is in (false: it never will be,
   * main.tsx shows the fatal panel). Nothing that puts this client into a match — the queue join, a practice room, a room's
   * 準備 or the host's Start — is sent before.
   */
  readonly stageOk: Promise<boolean> = Promise.all([this.ready, loader.tier(3)]).then(
    () => true,
    () => false,
  );
  /** A queue join waiting for `stageOk` (Start pressed early; the lobby already shows the search). */
  private pendingJoin: { nick: string; mode: GameMode; weapon: WeaponId; ranked: boolean } | null = null;
  private joinSeq = 0;
  /** The 準備 the player wants (sent once the stage is ready). */
  private roomReadyWant = false;

  /**
   * Wire the socket, the input and the audio; `connect()` opens the socket. The scene is built behind it (`ready`) once its
   * code (tier 3) and `assets` (the art it is drawn with) are in.
   */
  init(stage: HTMLElement, assets: Promise<unknown>): void {
    const { net, state, sfx } = this;

    const inGame = () => this.phase === 'match' || this.demoSubmit !== null || this.sandboxOn;

    // Input is locked until GO, while frozen and while thunder-stunned (keys dropped). v2.9: typing
    // stays open during a teleport channel, and in the stun's last STUN_MARGIN_MS; a submit there
    // waits (TypingInput pending) — for the landing, or for the stun to end.
    const canType = () => {
      if (!inGame() || state.spectating || state.room?.phase !== 'playing' || this.surrenderAsk.get()) return false;
      const me = state.self;
      const now = net.serverNow();
      // v2.31: a thunder stun locks typing like a freeze.
      return !!me && me.alive && now >= me.frozenUntil && now >= state.thunderUntil(me.id);
    };
    // The server ignores `input` / `submit` while I'm (thunder-)stunned. Treat the stun as lasting a
    // little longer than the server's so the resync after it is not dropped by clock skew.
    const STUN_MARGIN_MS = 30;
    const stunned = () => {
      const me = state.self;
      return !!me && net.serverNow() < me.stunnedUntil + STUN_MARGIN_MS;
    };
    // A submit I just sent that will start a teleport counts as channeling right away, so a
    // Space pressed before the server's teleportBegin arrives is queued, not dropped
    // (the server ignores submits while my teleport channels).
    let teleportExpectedUntil = 0;
    const channeling = () => {
      const me = state.self;
      if (!me) return false;
      return me.teleportTo !== null || performance.now() < teleportExpectedUntil;
    };
    const willTeleport = (word: string): boolean => {
      const me = state.self;
      const room = state.room;
      if (!me || !room || isAllCaps(word)) return false;
      const now = net.serverNow();
      const isl = findIsland(room.islands, word, now);
      // v2.11: the intent lock depends on when I started typing this word (TypingInput's clock).
      const self = { ...me, inputStartedAt: input.submittedStartedAt };
      return !!isl && classifyTarget(isl, self, (pid) => !!state.player(pid)?.alive, now) === 'empty';
    };
    const input = new TypingInput(net, canType, () => channeling() || stunned(), () => net.serverNow());
    this.input = input;
    // v2.9: a typo no longer clears the local buffer — letters typed after the bad submit
    // stay. The server dropped its mirror; a miss never stuns (SPEC-caps-lock-hud), so re-send
    // the buffer right away.
    state.on('selfMiss', () => {
      if (inGame() && input.buffer) input.resync();
    });
    let wasStunned = false;
    // My teleport ended (landed or failed): send the word queued during the channel.
    state.on('selfLanded', () => input.flushPending());
    // v2.13: a freeze cancelled my channel — the server cleared its buffer; drop mine and any queued word.
    state.on('selfCancelled', () => input.clear());
    // The scene shows the refusal on my capsule (via the 'feedback' fx); just give the word back.
    // rageNotFull (v2.8) comes with a miss: the word is gone, nothing to restore.
    state.on('feedback', (kind) => {
      if (kind !== 'rageNotFull') input.restore();
    });


    net.onFull = (full) => this.setSession({ full });
    net.onSlow = (slow) => this.netSlow.set(slow);
    net.onStatus = (c) => {
      this.setSession({ connected: c });
      // SPEC-stale-client-ime §1.1: every (re)connect — a deploy restarts the server, so this is where a stale page notices.
      if (c && !this.auto) void this.checkVersion();
      // v2.39.2 §4.5: back after a drop mid-match — ask for my seat (the server answers welcome, or error no_seat).
      if (c && (this.phase === 'match' || this.phase === 'series')) net.send({ t: 'resume' });
      // The server drops queue tickets of closed sockets: the queue page goes back to the lobby.
      if (!c && this.phase === 'queue') {
        state.reset();
        this.setSession({ phase: 'idle' });
      }
      // v2.19: the server dropped me from my private room; the room page joins again on reconnect.
      // docs/SPEC-room-spectate.md §1.3: a spectator's drop is leaving the room too (nothing to resume) — to the lobby.
      if (!c && (this.phase === 'room' || (this.phase === 'match' && state.spectating))) {
        state.reset();
        this.lobbyRoom.set(null);
        this.setSession({ phase: 'idle' });
      }
    };

    net.on((msg) => {
      if (msg.t === 'mail') {
        this.onMail?.();
        return;
      }
      if (msg.t === 'error' && msg.code === 'handle_required') {
        state.reset();
        this.setSession({ phase: 'idle' });
        this.onHandleRequired?.();
        return;
      }
      if (msg.t === 'error' && msg.code === 'weapon_locked') {
        // v2.19: in a room the server just fell back to the wand — stay, only fix the lobby's weapon.
        if (this.phase !== 'room') {
          state.reset();
          this.setSession({ phase: 'idle' });
        }
        this.onWeaponLocked?.(msg.weapon);
        return;
      }
      if (msg.t === 'error' && (msg.code === 'no_seat' || msg.code === 'ranked_locked')) {
        // v2.39.2: my match is gone (over, or the seat was removed): the play page goes back to the lobby.
        state.reset();
        this.setSession({ phase: 'idle' });
        return;
      }
      // SPEC-match-lifecycle §4: draining in a room page goes to the room's error line below.
      if (msg.t === 'error' && (msg.code === 'joined_elsewhere' || msg.code === 'match_aborted' || (msg.code === 'draining' && this.phase !== 'room'))) {
        state.reset();
        // docs/SPEC-room-spectate.md §1.8: my other tab took my place in the private room too — it is not mine any more (the room page leaves on it)
        if (msg.code === 'joined_elsewhere' && this.lobbyRoom.get()) {
          this.lobbyRoom.set(null);
          this.roomError.set({ code: msg.code, n: ++this.roomErrorSeq });
        }
        this.setSession({ phase: 'idle' });
        this.onLobbyError?.(msg.code);
        return;
      }
      if (msg.t === 'sandbox') {
        if (!this.sandboxOn) return;
        net.setClock(msg.pausedTotal, msg.frozenAt);
        this.sandbox.set(msg);
        return;
      }
      if (msg.t === 'error' && msg.code === 'sandbox_off') {
        if (this.sandboxOn) this.sandbox.set('off');
        return;
      }
      if (msg.t === 'roomState') {
        // v2.26.3: enterRoom sets phase 'room' before it sends — a roomState while idle / queued is stale (a room I have left).
        if (this.phase === 'idle' || this.phase === 'queue') return;
        this.lobbyRoom.set(msg.room);
        // docs/SPEC-asset-tiers.md §1.5: a private room's members are known in the waiting room — their art starts now
        void loadPlayersArt(msg.room.members);
        this.roomError.set(null);
        // docs/SPEC-room-spectate.md §1.3: the match I watched closed without an `end` (both players gone in the countdown) — back to the room.
        if (this.phase === 'match' && state.spectating && msg.room.status === 'waiting') {
          state.reset();
          this.setSession({ phase: 'room' });
        }
        return;
      }
      if (msg.t === 'error' && msg.code && ROOM_ERRORS.has(msg.code)) {
        this.roomError.set({ code: msg.code, n: ++this.roomErrorSeq });
        // draining: fatal only on the way in (createRoom / joinRoom); a host's START refused stays in the room.
        if ((ROOM_FATAL.has(msg.code) || (msg.code === 'draining' && !this.lobbyRoom.get())) && (this.phase === 'room' || this.phase === 'idle')) {
          this.lobbyRoom.set(null);
          this.setSession({ phase: 'idle' });
          if (msg.code === 'room_kicked') this.onLobbyError?.(msg.code);
        }
        return;
      }
      state.apply(msg);
      // docs/SPEC-asset-tiers.md §1.5: everyone's outfit, staff and effects, as soon as they are known (tier 4)
      if (msg.t === 'welcome' || msg.t === 'playerJoined' || msg.t === 'snapshot') void loadPlayersArt(state.room?.players ?? []);
      if (msg.t === 'welcome') {
        this.surrenderAsk.set(false);
        this.cancelEnd();
        input.clear();
        if (!this.sandboxOn) this.setSession({ phase: 'match' });
        // A spectator has no seat to ready. docs/SPEC-asset-tiers.md §1.4, §1.5: `ready` waits for this match's players' art
        // (the scene and tier 3 are in already: no join is sent before, `stageOk`); the server starts the countdown without
        // it at READY_TIMEOUT_MS (a client that never gets there holds no one up), and what is still missing then is drawn as
        // the default and swapped in. One frame after, so the scene has built the map.
        if (!state.spectating) {
          const seq = ++this.welcomeSeq;
          void Promise.all([this.ready, loader.tier(3), loadPlayersArt(state.room?.players ?? [])]).then(
            () => {
              if (seq === this.welcomeSeq && this.phase === 'match') requestAnimationFrame(() => net.send({ t: 'ready' }));
            },
            () => {}, // no scene (main.tsx shows the fatal panel)
          );
        }
      } else if (msg.t === 'end') {
        this.surrenderAsk.set(false); // nothing left to give up
        // v2.28.5: the scene keeps playing for END_DELAY_MS before the results (the match is already over on the server).
        const award = msg.award ?? null;
        const series = msg.series ?? null;
        // docs/SPEC-ranked-bo3.md §3: each game's record, for the series' results
        if (series && msg.record && state.selfId) {
          const prev = this.series.get();
          this.series.set({ view: series, games: [...(prev?.games ?? []), { record: msg.record, me: state.selfId }] });
        }
        this.cancelEnd();
        this.endTimer = setTimeout(() => {
          this.endTimer = null;
          if (this.phase !== 'match') return; // left (or disconnected) meanwhile
          // docs/SPEC-ranked-bo3.md §3: a series game that does not end it shows its result on the series page, not the results
          if (series && series.phase !== 'over') {
            this.state.reset();
            this.setSession({ phase: 'series' });
            return;
          }
          this.setSession({ phase: 'ended' });
          this.onMatchEnd?.(award);
        }, END_DELAY_MS);
      } else if (msg.t === 'series') {
        // docs/SPEC-ranked-bo3.md §2: the pick (the first game's comes right after the queue); a game's end gets here by `end`
        this.series.set({ view: msg.state, games: this.series.get()?.games ?? [], ...(msg.award ? { award: msg.award } : {}) });
        if (msg.state.phase === 'over' && msg.award) this.onMatchEnd?.({ seat: msg.award });
        if (msg.state.phase === 'game') return; // its welcome follows
        if (this.phase === 'queue' || this.phase === 'ended' || this.phase === 'idle') this.setSession({ phase: 'series' });
      }
    });

    // Own outcome of a submit arrived: stop predicting the teleport.
    state.on('fx', (e) => {
      if (!('pid' in e) || e.pid !== state.selfId) return;
      if (e.kind === 'launch' || e.kind === 'teleportBegin' || e.kind === 'shield' || e.kind === 'miss' || e.kind === 'feedback') teleportExpectedUntil = 0;
    });
    wireAudio(state, input, sfx, () => net.serverNow(), () => this.tutorial || this.tutorialResult !== null);
    input.on('submit', (word) => {
      if (willTeleport(word)) teleportExpectedUntil = performance.now() + 1000;
      this.demoSubmit?.(word);
    });

    // docs/SPEC-asset-tiers.md §1.1, §1.7: the scene's code (tier 3) and its art, then the stage.
    const build = async (): Promise<void> => {
      const [mod] = await Promise.all([loader.get(SCENE_CHUNK, () => import('./scene/GameScene.js'), { kind: 'module', tier: 3 }), assets]);
      const scene = (this.scene = new mod.GameScene());
      await scene.init(stage);
      scene.app.ticker.add((ticker) => {
        const now = net.serverNow();
        // My thunder stun just ended → send the submit queued in its margin, or re-mirror the
        // letters typed then (the server may have ignored those `input` messages).
        const isStunned = inGame() && stunned();
        if (wasStunned && !isStunned && inGame() && !channeling()) {
          if (input.pending) input.flushPending();
          else if (input.buffer) input.resync();
        }
        wasStunned = isStunned;
        // Safety net for the queued submit: the channel ended without a landing event (death,
        // prediction timed out) → send it now (the server judges it as usual).
        if (input.pending && !channeling() && !stunned()) input.flushPending();
        // docs/SPEC-room-spectate.md §1.3: a spectator sees the watched player's typing (the broadcast mirror) where mine would be.
        const watched = state.spectating ? state.self : undefined;
        if (watched) scene.render(state, now, ticker.deltaMS, watched.input, watched.inputStartedAt);
        else scene.render(state, now, ticker.deltaMS, input.buffer, input.startedAt, input.capsLock, input.ime);
        for (const fn of this.frameSubs) fn();
      });

      // Read-only debug handle for scripts/screenshot.mjs.
      if (this.auto) (window as unknown as { __tw: unknown }).__tw = { state, input, scene, pacing: () => pacing(this.stageRate) };
      this.setStageActive(this.stageActive);
    };
    build().then(this.readyResolve, this.readyReject);
  }

  /**
   * v2.34.4 §2: the shell pages cover the stage — stop drawing it there (remembered until `init()` has run).
   * docs/SPEC-pacing-blend-figures.md §1: Pixi's ticker never runs on its own (GameScene: autoStart off); the stage is a
   * ui/frameClock.ts subscriber that steps it with the refresh's timestamp, and Pixi takes deltaMS from the real time.
   */
  setStageActive(on: boolean): void {
    this.stageActive = on;
    const ticker = (this.scene as GameScene | undefined)?.app.ticker;
    if (!ticker) return; // before the scene is built: applied then
    if (!on) {
      this.stageOff?.();
      this.stageOff = null;
    } else if (!this.stageOff) {
      ticker.lastTime = performance.now(); // the first frame back steps from now, not from when the stage stopped
      this.stageOff = onFrame((now) => ticker.update(now), this.stageRate);
    }
  }

  /** v2.34.6 /tutorial intro: put `text` in my own bubble (the local buffer, which is what it draws). */
  showTyping(text: string): void {
    this.input.buffer = text;
  }

  /** docs/SPEC-demo-sandbox.md: /demo opens (or reopens: Reset, a reconnect) its sandbox room. */
  async startSandbox(msg: Extract<SandboxC2S, { op: 'start' }>): Promise<void> {
    this.sandboxOn = true;
    await this.ready; // a direct visit to /demo: the scene and the input first
    await this.net.whenOpen();
    if (!this.sandboxOn) return; // left /demo meanwhile
    this.input.clear();
    this.sandbox.set(null);
    this.net.send(msg);
  }

  /** A sandbox command (/demo's panel and scenes). */
  sandboxSend(msg: SandboxC2S): void {
    if (this.sandboxOn) this.net.send(msg);
  }

  /** Leaving /demo: the sandbox room closes (`leave`), the clock is the server's own again, nothing of it stays. */
  leaveSandbox(): void {
    if (!this.sandboxOn) return;
    this.sandboxOn = false;
    this.net.send({ t: 'leave' });
    (this.input as TypingInput | undefined)?.clear();
    this.state.reset();
    this.net.resetClock();
    this.sandbox.set(null);
  }

  /** /tutorial: let the keyboard play a fake match (null: back to normal). */
  setDemo(onSubmit: ((word: string) => void) | null): void {
    this.demoSubmit = onSubmit;
    (this.input as TypingInput | undefined)?.clear(); // init() may not have run yet (a direct visit to /demo)
  }

  connect(): void {
    this.net.connect();
  }

  /** Called after every scene frame; returns the unsubscribe function. */
  onFrame(fn: () => void): () => void {
    this.frameSubs.add(fn);
    return () => this.frameSubs.delete(fn);
  }

  /** v2.15: the session cookie changed (new guest, logout): reconnect so the server sees it — never mid-match. */
  async reopen(): Promise<void> {
    if (this.phase !== 'match') await this.net.reopen();
  }

  /** Enter matchmaking (waits for the socket if it is not open yet, e.g. /queue after a reload). */
  /**
   * Enter matchmaking (waits for the socket if it is not open yet, e.g. /queue after a reload). docs/SPEC-asset-tiers.md §1.4
   * (2026-11-22): the lobby shows the search at once, but the join is sent only once the stage is ready (`stageOk`), so a
   * match never starts before this player can see it. Every way into a public match comes here (START, ?go=1, ?auto=1,
   * the results' play again).
   */
  async join(nick: string, mode: GameMode, weapon: WeaponId, ranked = false): Promise<void> {
    if (this.phase === 'match') return; // v2.39.2 §3.2: already matched (the match-found animation): START must not re-queue
    this.lobbyRoom.set(null); // the server takes me out of any private room
    this.series.set(null); // docs/SPEC-ranked-bo3.md: a series of my own comes with its first pick
    this.setSession({ phase: 'queue' });
    const seq = ++this.joinSeq;
    this.pendingJoin = { nick, mode, weapon, ranked };
    const [, ok] = await Promise.all([this.net.whenOpen(), this.stageOk]);
    if (this.phase !== 'queue' || seq !== this.joinSeq || !ok) return; // cancelled (or started again) meanwhile
    const j = this.pendingJoin!;
    this.pendingJoin = null;
    this.state.reset();
    this.state.queue = null; // the wait starts from zero: no left-over ticket info from an earlier try
    this.net.send({ t: 'join', nick: j.nick, mode: j.mode, weapon: j.weapon, clientId: clientId(), phone: phoneMode.get(), ...(j.ranked ? { ranked: true } : {}) });
  }

  /** docs/SPEC-queue-weapon.md: the weapon was changed while queued — the ticket plays it (outside the queue: nothing). */
  queueWeapon(weapon: WeaponId): void {
    if (this.pendingJoin) this.pendingJoin.weapon = weapon; // not sent yet: the join will carry it
    else if (this.phase === 'queue') this.net.send({ t: 'queueWeapon', weapon });
  }

  /** Leave the queue (or drop a join still waiting for the stage: nothing was sent). */
  cancel(): void {
    if (this.phase !== 'queue') return;
    this.joinSeq++;
    if (this.pendingJoin) this.pendingJoin = null;
    else this.net.send({ t: 'cancel' });
    this.state.queue = null; // the wait clock goes back to zero
    this.state.reset();
    this.setSession({ phase: 'idle' });
  }

  /** v2.34.5: the tutorial's fake match ended (its `end` is in `state`): show the results like a match's. */
  endTutorial(fromSettings: boolean): void {
    this.tutorialResult = { fromSettings };
    this.setSession({ phase: 'ended' });
  }

  /**
   * docs/SPEC-room-seat.md §3: give the match up (the surrender dialog's button; also the play page unmounting mid-match).
   * The server settles it as a loss with no XP or coins; a private room's player goes back to the room, anyone else to
   * the lobby. A closed tab or a dropped socket is not this: that seat waits, offline, for its key to come back.
   */
  /** docs/SPEC-ranked-bo3.md §2: this game's weapon in the series. */
  pickWeapon(weapon: WeaponId): void {
    if (this.phase === 'series') this.net.send({ t: 'pickWeapon', weapon });
  }

  /** docs/SPEC-ranked-bo3.md §4: leave the series page — between games that gives the series up (after its end: just back). */
  leaveSeries(): void {
    if (this.phase !== 'series') return;
    if (this.series.get()?.view.phase !== 'over') this.net.send({ t: 'leave' });
    this.series.set(null);
    this.state.reset();
    this.setSession({ phase: 'idle' });
  }

  surrender(): void {
    this.surrenderAsk.set(false);
    if (this.phase !== 'match') return;
    // docs/SPEC-room-spectate.md §1.3: a spectator leaves the room instead (leaveRoom below), the match goes on.
    const watching = this.state.spectating;
    if (!watching) this.net.send({ t: 'leave' });
    this.input.clear();
    this.state.reset();
    const room = this.lobbyRoom.get();
    if (room && !room.practice && !watching) {
      this.setSession({ phase: 'room' });
      return;
    }
    this.setSession({ phase: 'idle' });
    if (room) this.leaveRoom(); // a practice room has nothing to go back to
  }

  /**
   * Done with the results: clear the finished room (lobby sea and music come back). v2.19: in a
   * private room, also step out of the finished match so it closes as soon as everyone has.
   */
  finish(): void {
    if (this.phase !== 'ended') return;
    this.tutorialResult = null;
    const inRoom = this.lobbyRoom.get() !== null;
    if (inRoom) this.net.send({ t: 'leave' });
    this.state.reset();
    this.setSession({ phase: inRoom ? 'room' : 'idle' });
  }

  // ---------------------------------------------------------------- v2.19 private rooms

  /** A new private room (or practice: it starts at once and `welcome` follows). */
  async createRoom(o: { nick: string; weapon: WeaponId; settings?: Partial<RoomSettings>; practice?: boolean }): Promise<void> {
    await this.enterRoom({ t: 'createRoom', nick: o.nick, weapon: o.weapon, clientId: clientId(), phone: phoneMode.get(), settings: o.settings, practice: o.practice });
  }

  /** Join a room by its code (re-sending it for the room I am in only re-sends the state). */
  async joinRoom(code: string, nick: string, weapon: WeaponId): Promise<void> {
    await this.enterRoom({ t: 'joinRoom', code, nick, weapon, clientId: clientId(), phone: phoneMode.get() });
  }

  private async enterRoom(msg: Parameters<Net['send']>[0]): Promise<void> {
    this.roomError.set(null);
    if (this.phase === 'idle' || this.phase === 'queue') this.setSession({ phase: 'room' });
    await this.net.whenOpen();
    // §1.4 (2026-11-22): a practice room starts its match at once — not before the stage is ready
    if ('practice' in msg && msg.practice && !(await this.stageOk)) return;
    this.net.send(msg);
  }

  leaveRoom(): void {
    if (!this.lobbyRoom.get() && this.phase !== 'room') return;
    this.net.send({ t: 'leaveRoom' });
    this.lobbyRoom.set(null);
    this.roomError.set(null);
    if (this.phase === 'room') this.setSession({ phase: 'idle' });
  }

  setRoomSettings(patch: Partial<RoomSettings>): void {
    this.net.send({ t: 'roomSettings', settings: patch });
  }

  addBot(): void {
    this.net.send({ t: 'roomBot', add: true });
  }

  /** v2.22: the host gives one bot its own weapon. */
  setBotWeapon(id: string, weapon: WeaponId): void {
    this.net.send({ t: 'roomBot', id, weapon });
  }

  removeBot(id: string): void {
    this.net.send({ t: 'roomBot', add: false, id });
  }

  setRoomWeapon(weapon: WeaponId): void {
    this.net.send({ t: 'roomWeapon', weapon });
  }

  /** The host's Start. §1.4 (2026-11-22): sent once my stage is ready (the members' 準備 waits the same way). */
  startRoom(): void {
    void this.stageOk.then((ok) => {
      if (ok && this.lobbyRoom.get()) this.net.send({ t: 'startRoom' });
    });
  }

  /** docs/SPEC-room-spectate.md §1.1: take a battle seat (true) or move to the spectators (false). */
  setRoomSeat(seat: boolean): void {
    this.net.send({ t: 'roomSeat', seat });
  }

  /** docs/SPEC-room-spectate.md §1.4: the host sends member `id` out of the room. */
  kickMember(id: string): void {
    this.net.send({ t: 'roomKick', id });
  }

  /** docs/SPEC-room-spectate.md §1.7: back from /wizard — the server reads my outfit again (and my weapon, if it changed). */
  refreshRoomLook(weapon: WeaponId): void {
    const me = this.lobbyRoom.get()?.members.find((m) => m.id === this.lobbyRoom.get()?.youId);
    if (me && me.weapon !== weapon) this.setRoomWeapon(weapon);
    this.net.send({ t: 'roomCosmetics' });
  }

  /** docs/SPEC-room-ready.md: 準備 / 取消準備 (non-host members). */
  setRoomReady(ready: boolean): void {
    this.roomReadyWant = ready;
    // §1.4 (2026-11-22): the room cannot start until every seated member is ready, so 準備 waits for my stage
    if (!ready) return this.net.send({ t: 'roomReady', ready });
    void this.stageOk.then((ok) => {
      if (ok && this.roomReadyWant && this.lobbyRoom.get()) this.net.send({ t: 'roomReady', ready: true });
    });
  }
}
