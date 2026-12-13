import {
  COUNTDOWN_GO_MS,
  RAGE_MAX,
  WORLD_W,
  isAllCaps,
  rootAwake,
  scorchHurts,
} from '@typewizard/shared';
import type { ClientState } from '../state.js';
import type { TypingInput } from '../input.js';
import { flightKind, hitSfx, ultShootSfx, type Sfx } from './sfx.js';

/** SPEC-sfx-round2 §4.1: a word is a chant — each letter's key sound is one step higher up this scale (semitones), the last step held. */
const CHANT = [0, 2, 4, 7, 9, 12];

export const SPEAKER_ON =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor" stroke="none"/><path d="M16 9a4 4 0 0 1 0 6"/><path d="M18.5 6.5a7.5 7.5 0 0 1 0 11"/></svg>';
export const SPEAKER_OFF =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor" stroke="none"/><path d="M16.5 9.5l5 5M21.5 9.5l-5 5"/></svg>';
export const MUSIC_ON =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3" fill="currentColor"/><circle cx="17" cy="16" r="3" fill="currentColor"/></svg>';
export const MUSIC_OFF =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3" fill="currentColor"/><circle cx="17" cy="16" r="3" fill="currentColor"/><path d="M3 3l18 18"/></svg>';

/**
 * Hook the sounds to the game: one-shot effect events from ClientState, typing
 * events from TypingInput, and a small per-frame poll for continuous states
 * (countdown digits, burn, shield cooldown, rage, enemy CAPS).
 * `now` should be the server clock (defaults to the local clock).
 */
export function wireAudio(
  state: ClientState,
  input: TypingInput,
  sfx: Sfx,
  now: () => number = () => Date.now(),
  /** v2.34: /tutorial — its sounds play, but the lobby music stays. */
  lobbyMusic: () => boolean = () => false,
): void {
  const play = (name: Parameters<Sfx['play']>[0], opts?: Parameters<Sfx['play']>[1]): void => {
    sfx.play(name, opts);
  };
  const isMe = (pid: string | null | undefined) => !!pid && pid === state.selfId;
  /** v2.26: stereo position of an island (±0.6 at the world's edges). */
  const panOf = (islandId: number): number => {
    const isl = state.island(islandId);
    return isl ? (isl.x / WORLD_W - 0.5) * 2 * 0.6 : 0;
  };

  // ---- typing
  let letters = 0;
  input.on('keystroke', (k) => {
    letters = k === 'Escape' ? 0 : Math.max(0, letters + (k === 'Backspace' ? -1 : 1));
    play('key', { pitch: 2 ** (CHANT[Math.min(Math.max(letters, 1), CHANT.length) - 1]! / 12) });
  });
  // No sound of its own (SPEC-sfx-round2 §4.2: every action it leads to already has one).
  input.on('submit', () => (letters = 0));

  // ---- refused submit
  // rageNotFull (v2.8) arrives right before its miss: play deny instead of the miss sound.
  let rageDenyAt = -1e9;
  state.on('feedback', (kind) => {
    if (kind === 'rageNotFull') rageDenyAt = performance.now();
    play('deny');
  });

  // ---- projectiles
  // v2.26 §6.1: launch (pan = shooter's island), a flight loop panning to the target, cut by the result.
  state.on('shot', (shot) => {
    // Volumes: SAMPLE_GAIN, and OTHERS_GAIN when it is not mine (docs/SPEC-demo-sound-mixer.md §1.5) — no numbers here.
    const mine = isMe(shot.pid);
    const panFrom = panOf(shot.from);
    const panTo = panOf(shot.to);
    play(shot.ult ? ultShootSfx(shot.weapon) : 'shoot.staff', { mine, pan: panFrom });
    // The thunder staff's normal bolt lands 100 ms after the cast: only its hit sounds (docs/SPEC-rage-keep.md).
    if (shot.weapon !== 'thunder' || shot.ult) sfx.startFlight(shot.id, flightKind(shot.weapon, shot.ult), { panFrom, panTo, durMs: shot.arriveAt - now(), own: mine });
  });
  state.on('shotEnd', (e) => sfx.stopFlight(e.shotId));

  // ---- one-shot effects
  let burnSoundAt = -1e9;
  state.on('fx', (e) => {
    switch (e.kind) {
      case 'hit': {
        const mine = isMe(e.victimId);
        // Frost stacks climb in pitch: 1st 1.0, 2nd 1.15, 3rd (freezes, stacks back to 0) 1.3.
        let pitch = 1;
        if (!e.ult && e.frostStacks !== undefined) pitch = e.frostStacks === 0 ? 1.3 : e.frostStacks === 2 ? 1.15 : 1;
        // SPEC-sfx-round2 §4.3: a hit sounds the same on me and on my opponent. Every staff has its own, and its ultimate's.
        play(hitSfx(e.weapon, e.ult), { pitch, pan: panOf(e.islandId) });
        // v2.13: the third stack's shatter; v2.14: the thaw shatter (a little lower).
        if (e.shatter) play('shatter', { mine, pitch: e.thawed ? 0.85 : 1 });
        break;
      }
      case 'blocked':
        play('block', { mine: isMe(e.victimId), pan: panOf(e.islandId) });
        break;
      case 'dodged':
        // A vine seed that lands on nobody still lands: its own hit, not the splash.
        play(e.weapon === 'vine' ? hitSfx('vine', e.ult) : 'splash', { pan: panOf(e.islandId) });
        // docs/SPEC-first-match-teaches.md §1.7, docs/SPEC-game-guide.md §1.6: a game-guide match — a bolt aimed at me missed because I moved: a bright chime
        if (state.room?.guide && isMe(e.aimedAt)) play('shieldReady');
        break;
      case 'shield':
        play('shield', { mine: isMe(e.pid) });
        break;
      case 'teleportBegin':
        play('teleportOut', { mine: isMe(e.pid) });
        break;
      case 'teleport':
        play('teleportIn', { mine: isMe(e.pid) });
        break;
      case 'teleportFail':
        play('teleportFail', { mine: isMe(e.pid), pan: panOf(e.islandId) });
        break;
      case 'teleportCancel':
        // v2.13: a freeze broke the channel (the freeze sound plays with its own event). The shatter's own volume
        // (docs/SPEC-demo-sound-mixer.md §1.5: a different volume would be a sound name of its own).
        play('shatter', { mine: isMe(e.pid), pitch: 1.25 });
        break;
      case 'miss':
        if (isMe(e.pid) && performance.now() - rageDenyAt > 250) play('miss');
        break;
      case 'freeze':
        play('freeze', { mine: e.pids.includes(state.selfId ?? '') });
        break;
      case 'scorch':
        // One fire, one sound, as long as the fire (SPEC-sfx-round2 §7.4); an ultimate's ring lights many islands — not one each.
        if (performance.now() - burnSoundAt > 400) play('burn');
        burnSoundAt = performance.now();
        break;
      case 'ult':
        // An ultimate cast on my own island has no bolt (no `shot`): the staff's ultimate cast sounds here.
        if (e.selfPid) play(ultShootSfx(e.weapon), { mine: isMe(e.selfPid), pan: panOf(e.islandId) });
        break;
      case 'vine':
        play(e.cleared ? 'vineBurn' : 'vineGrow', { pan: panOf(e.islandId) });
        break;
      case 'death':
        if (isMe(e.pid)) play('death');
        else play('kill', { mine: isMe(e.killerId) });
        break;
      default:
        break;
    }
  });

  // ---- phases
  let cdStartFromMsg = 0;
  state.on('phase', (msg) => {
    cdStartFromMsg = msg.countdownStartedAt ?? 0;
  });
  state.on('end', (ranking) => {
    // docs/SPEC-result-music.md: the result is music, from this moment through the results page.
    if (lobbyMusic()) return;
    sfx.setMusic(ranking[0]?.pid === state.selfId ? 'win' : 'lose');
    resultMusic = true;
  });

  // ---- per-frame poll
  let room: unknown = null;
  let inMatch: boolean | null = null;
  /** The win / lose track is on: the next countdown (a room's next match) puts the battle music back. */
  let resultMusic = false;
  let phase = '';
  let lastDigit = 0;
  let rageFull = false;
  let shieldCd = false;
  /** I am standing in fire. */
  let burning = false;
  /** Who has their vines awake (edge -> vineWake). */
  const awake = new Map<string, boolean>();
  const caps = new Map<string, boolean>();

  const tick = () => {
    requestAnimationFrame(tick);
    const r = state.room;
    if (r !== room && (!r || !room || state.selfId === null)) {
      // New match (or left): reset edge detectors.
      lastDigit = 0;
      rageFull = false;
      shieldCd = false;
      burning = false;
      caps.clear();
      awake.clear();
      if (!r) cdStartFromMsg = 0;
    }
    room = r;
    // Background music: lobby loop outside a match, battle loop inside (edge-triggered,
    // so the ?sfxtest=1 "play music" override sticks until the next screen change).
    const battle = !!r && !lobbyMusic();
    if (resultMusic && (!r || r.phase === 'countdown')) {
      resultMusic = false;
      inMatch = null;
    }
    if (battle !== inMatch) {
      inMatch = battle;
      sfx.setMusic(inMatch ? 'battle' : 'lobby');
    }
    if (!r) {
      phase = '';
      return;
    }
    const t = now();

    // Countdown 3-2-1, GO with the GO splash.
    if (r.phase === 'countdown') {
      const start = r.countdownStartedAt || cdStartFromMsg;
      if (start > 0) {
        const e = t - start;
        const goAt = Math.max(0, r.phaseEndsAt - start - COUNTDOWN_GO_MS);
        const digit = e >= 0 && e < goAt ? Math.ceil((goAt - e) / 1000) : 0;
        if (digit > 0 && digit <= 3 && digit !== lastDigit) play('countdown', { pitch: digit === 1 ? 1.12 : 1 });
        // v2.26: GO sounds the moment the HUD shows GO (the last COUNTDOWN_GO_MS of the countdown), not when 'playing' arrives after it.
        if (e >= goAt && lastDigit > 0) play('go');
        lastDigit = digit;
      }
    }
    if (r.phase !== phase) {
      if (r.phase === 'playing') sfx.openMusic();
      phase = r.phase;
    }

    const me = state.self;
    const playing = r.phase === 'playing';
    if (me && playing && me.alive) {
      // Rage full → ultReady (edge).
      const full = me.rage >= RAGE_MAX;
      if (full && !rageFull) play('ultReady');
      rageFull = full;

      // Shield cooldown finished → shieldReady.
      const cd = t < me.shieldCdUntil;
      if (shieldCd && !cd) play('shieldReady');
      shieldCd = cd;


      // Walking into a fire that is already burning: its sound, unless that fire's own just played (the 'scorch' event).
      const isl = state.island(me.islandId);
      const inFire = !!isl && scorchHurts(isl, t, me.id);
      if (inFire && !burning && performance.now() - burnSoundAt > 1200) {
        play('burn');
        burnSoundAt = performance.now();
      }
      burning = inFire;
    } else {
      rageFull = !!me && me.rage >= RAGE_MAX;
      shieldCd = false;
      burning = false;
    }

    // Enemy CAPS (ultimate incoming) — once per caps streak.
    for (const p of r.players) {
      if (p.id === state.selfId) continue;
      const c = playing && p.alive && p.input.length > 0 && isAllCaps(p.input);
      if (c && !caps.get(p.id)) play('ultWarn');
      caps.set(p.id, c);
    }
    // A vine wizard's vines wake.
    for (const p of r.players) {
      const a = playing && p.alive && rootAwake(p, t);
      if (a && awake.get(p.id) === false) play('vineWake', { mine: p.id === state.selfId });
      awake.set(p.id, a);
    }
  };
  requestAnimationFrame(tick);
}
