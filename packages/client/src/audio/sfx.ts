import type { WeaponId } from '@typewizard/shared';
import { MusicPlayer, type MusicTrack } from './music.js';
import { loadBuffer, loadUrl } from './samples.js';

/** Every sound. Weapon-specific sounds are `shoot.<weapon>` / `hit.<weapon>`. */
export const SFX_NAMES = [
  'key',
  'miss',
  'deny',
  // One swing for every staff (SPEC-sfx-round2 §7.2); a weapon that is not a staff gets its own `shoot.<kind>`.
  'shoot.staff',
  // SPEC-sfx-round2 §2.2: every staff's ultimate has its own launch and flight.
  'ultShoot.wand',
  'ultShoot.fire',
  'ultShoot.frost',
  'ultShoot.thunder',
  'ultShoot.vine',
  'hit.wand',
  'hit.fire',
  'hit.frost',
  'hit.thunder',
  'hit.vine',
  // An ultimate landing: every staff's own (docs/SPEC-demo-sound-mixer.md §1.11; four start as their `hit.*` file, louder).
  'hit.ult.wand',
  'hit.ult.fire',
  'hit.ult.frost',
  'hit.ult.thunder',
  'hit.ult.vine',
  // A vine wizard's vines wake (they stood VINE_WAKE_MS on one island).
  'vineWake',
  'block',
  'splash',
  'teleportOut',
  'teleportIn',
  // An island's vines grow a layer / a fire burns them all away.
  'vineGrow',
  'vineBurn',
  // A teleport that lands on a taken island and is thrown back.
  'teleportFail',
  'shield',
  'shieldReady',
  'freeze',
  'shatter',
  'burn',
  'ultReady',
  'ultWarn',
  'kill',
  'death',
  'countdown',
  'go',
  // v2.26 §6.1: projectile flight loops (startFlight only).
  'flight.wand',
  'flight.fire',
  'flight.frost',
  // SPEC-sfx-round2 §4.6: the vine seed's own flight; the thunder staff's crackle from the cast to its chain (a one-shot: it has no bolt in flight).
  'flight.vine',
  'flight.ult.wand',
  'flight.ult.fire',
  'flight.ult.frost',
  // No `flight.ult.vine`: the vine ultimate is the same seed, many times (SPEC-sfx-round2 §5.4).
  'flight.ult.thunder',
  // My full rage ran out unused.
  // The interface: any control, a page opening, a purchase, a level gained; the lobby circle (a typed rune, the rings stopping, the match found).
  'click',
  'panelOpen',
  'purchase',
  'levelUp',
  'rune',
  'stoneGrind',
  'matchFound',
] as const;

export type SfxName = (typeof SFX_NAMES)[number];

export interface SfxOpts {
  /** false: an opponent's sound — times OTHERS_GAIN (docs/SPEC-demo-sound-mixer.md §1.5). Default true. */
  mine?: boolean;
  /** Pitch multiplier (default 1). */
  pitch?: number;
  /** Stereo position -1..1 (v2.26). */
  pan?: number;
}

/** A projectile's flight loop (v2.26 §6.1). */
export interface FlightOpts {
  panFrom: number;
  panTo: number;
  /** Until `arriveAt` (ms). */
  durMs: number;
  /** My own shot: always plays, no OTHERS_GAIN. */
  own: boolean;
}

/** A shot landing: every staff has its own, and its ultimate's (docs/SPEC-demo-sound-mixer.md §1.11). */
/** docs/SPEC-star-staff.md (trial): the star staff has no sounds of its own yet — it borrows the wand's (docs/SPEC-wind-staff.md: so does the wind staff). */
const sfxStaff = (w: WeaponId): Exclude<WeaponId, 'star' | 'wind'> => (w === 'star' || w === 'wind' ? 'wand' : w);
export const hitSfx = (w: WeaponId, ult = false): SfxName => (ult ? `hit.ult.${sfxStaff(w)}` : `hit.${sfxStaff(w)}`);
export const ultShootSfx = (w: WeaponId): SfxName => `ultShoot.${sfxStaff(w)}`;
/** A shot's flight sound: the staff's own, or its ultimate's. */
export const flightKind = (w: WeaponId, ult: boolean): FlightKind => {
  const s = sfxStaff(w);
  return ult && s !== 'vine' ? `ult.${s}` : s;
};

const MUTE_KEY = 'tw.mute';
/** Sample fetches start this long after the AudioContext when no music is going to play. */
const SAMPLE_DELAY_MS = 500;
/** ...and at most this long after it while waiting for the music to start. */
const SAMPLE_MAX_WAIT_MS = 4000;
const MUSIC_KEY = 'tw.music';
/** v2.34.6: the master volume (0–1), /settings. */
const VOLUME_KEY = 'tw.volume';
/** /demo variant picks `{ name: url }` (v2.26 §6.2). */
const VARIANTS_KEY = 'tw.sfx.variants';
/** At most this many flight loops at once (v2.26 §6.1). */
const MAX_FLIGHTS = 3;
/** A projectile's flight sound: the weapon's, or its ultimate's own (SPEC-sfx-round2 §2.2). */
export type FlightKind = WeaponId | `ult.${Exclude<WeaponId, 'vine'>}`;
/** §7: only the fireball's flight is a loop (steady roar + crackle, random start); the others play a decaying tail once. */
const FLIGHT_LOOP: Partial<Record<FlightKind, boolean>> = { fire: true };
/** Pitch at the end of the flight (Doppler-ish). Only the noise-based fire gets it: on tonal tails it sounds like sinking. */
const FLIGHT_PITCH_END: Partial<Record<FlightKind, number>> = { fire: 0.92 };
/** Which battle track the next match plays ('a' | 'b' | 'c'); rotates a -> b -> c -> a (spec v2.25 §3). */
const NEXT_BATTLE_KEY = 'tw.music.next';
const BATTLE_AFTER = { a: 'b', b: 'c', c: 'a' } as const;

/**
 * The lobby's tracks, played in turn: each one through once, then the other; a return to the lobby also starts with
 * the next one (docs/SPEC-lobby-music.md §2.3). `tw.music.lobby` holds the one to start with next time.
 */
const LOBBY_TRACKS: readonly MusicTrack[] = ['ruins', 'lobby'];
const NEXT_LOBBY_KEY = 'tw.music.lobby';

function nextLobby(): MusicTrack {
  try {
    const v = localStorage.getItem(NEXT_LOBBY_KEY) as MusicTrack | null;
    return v && LOBBY_TRACKS.includes(v) ? v : LOBBY_TRACKS[0]!;
  } catch {
    return LOBBY_TRACKS[0]!;
  }
}

/** Take the lobby track to play now and leave the one after it for next time. */
function takeLobby(): MusicTrack {
  const t = nextLobby();
  try {
    localStorage.setItem(NEXT_LOBBY_KEY, LOBBY_TRACKS[(LOBBY_TRACKS.indexOf(t) + 1) % LOBBY_TRACKS.length]!);
  } catch {
    /* ignore */
  }
  return t;
}

function nextBattle(): 'a' | 'b' | 'c' {
  try {
    const v = localStorage.getItem(NEXT_BATTLE_KEY);
    return v === 'b' || v === 'c' ? v : 'a';
  } catch {
    return 'a';
  }
}

/**
 * Per-sound base gain (linear). Every file in assets/sfx peaks at -1 dBFS (±0.5, docs/SPEC-demo-sound-mixer.md §1.8), so
 * the number alone says how loud a sound is. Missing entries = 0.4. Read at every play;
 * /demo's mixer changes it live and its Save to source rewrites the numbers here (one per line, three decimals).
 */
export const SAMPLE_GAIN: Partial<Record<SfxName, number>> = {
  key: 0.141,
  deny: 0.39,
  miss: 0.1,
  'shoot.staff': 0.21,
  'ultShoot.wand': 0.178,
  'ultShoot.fire': 0.321,
  'ultShoot.frost': 0.335,
  'ultShoot.thunder': 1.778,
  'ultShoot.vine': 0.741,
  'hit.wand': 0.106,
  'hit.fire': 0.253,
  'hit.frost': 0.189,
  'hit.thunder': 0.316,
  'hit.vine': 0.237,
  'hit.ult.wand': 0.159,
  'hit.ult.fire': 0.38,
  'hit.ult.frost': 0.284,
  'hit.ult.thunder': 1.189,
  'hit.ult.vine': 0.356,
  vineWake: 0.283,
  block: 0.133,
  splash: 0.108, // docs/SPEC-demo-sound-mixer.md §1.5: the call site's ×0.7 folded in
  // SPEC-sfx-round2 §7.3: the owner wants the pair quieter (they were 0.47 / 0.41).
  teleportOut: 0.133,
  teleportIn: 0.158,
  shield: 0.371,
  shieldReady: 0.38,
  freeze: 0.358,
  shatter: 0.178,
  burn: 0.316, // SPEC-sfx-round2 §8: one 1.5 s fire, not a tick; docs/SPEC-demo-sound-mixer.md §1.5: the call site's ×0.6 folded in
  ultReady: 0.2,
  ultWarn: 0.25,
  kill: 0.422,
  death: 0.33,
  countdown: 0.447, // v2.26 §7.3: owner wants the tick quieter
  go: 1,
  // v2.26 §6.1 flight loops: a background layer.
  'flight.wand': 0.119,
  'flight.fire': 0.355, // the fireball is the biggest, slowest bolt: its flight is the main voice while it flies (§7)
  'flight.frost': 0.207,
  'flight.vine': 0.178, // SPEC-sfx-round2 §9: the owner wants the seed quieter (was 0.6)
  'flight.ult.wand': 0.266,
  'flight.ult.fire': 0.631,
  'flight.ult.frost': 0.376,
  'flight.ult.thunder': 0.562,
  vineGrow: 0.316,
  vineBurn: 0.216,
  teleportFail: 0.1,
  click: 0.094,
  panelOpen: 0.1,
  purchase: 0.158,
  levelUp: 0.277,
  rune: 0.1,
  stoneGrind: 0.286,
  matchFound: 0.481,
};

/**
 * docs/SPEC-demo-sound-mixer.md §1.5: an opponent's sound (`mine: false`, a flight with `own: false`) is this much
 * quieter. Missing = 1 (the same for both). Hits sound the same on anyone (SPEC-sfx-round2 §4.3): not listed.
 */
export const OTHERS_GAIN: Partial<Record<SfxName, number>> = {
  'shoot.staff': 0.4,
  'flight.wand': 0.4,
  'flight.fire': 0.4,
  'flight.frost': 0.4,
  'flight.vine': 0.4,
  'flight.ult.wand': 0.4,
  'flight.ult.fire': 0.4,
  'flight.ult.frost': 0.4,
  'flight.ult.thunder': 0.4,
  shield: 0.4,
  teleportOut: 0.4,
  teleportIn: 0.4,
  teleportFail: 0.4,
  kill: 0.4,
  vineWake: 0.4,
  'ultShoot.wand': 0.7,
  'ultShoot.fire': 0.7,
  'ultShoot.frost': 0.7,
  'ultShoot.thunder': 0.7,
  'ultShoot.vine': 0.7,
  shatter: 0.7,
  block: 0.6,
  freeze: 0.5,
};

/** File base name for a sound (`shoot.wand` -> `shoot-wand`, `flight.ult.fire` -> `flight-ult-fire`). */
const sampleFile = (n: SfxName): string => n.replaceAll('.', '-');

/**
 * Web Audio sound effects + background music. Each sound plays its CC0
 * sample (public/assets/sfx, fetched after the first user gesture once the
 * music has started); a sound whose sample is not there (not loaded yet,
 * missing, undecodable) is silent.
 */
export class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private volume = 0.7;
  private muted = false;
  /** Per-sound last play time (ctx seconds), to avoid stacking identical sounds in one frame. */
  private last = new Map<SfxName, number>();
  private listeners = new Set<(muted: boolean) => void>();
  /** Decoded samples; null = failed. Absent = not loaded yet. */
  private samples = new Map<SfxName, AudioBuffer | null>();
  private preloading = false;
  private music: MusicPlayer | null = null;
  private musicOn = true;
  private musicTrack: MusicTrack | null = null;
  /** This match's battle track has not been opened yet (before GO, spec v2.25 §2.1). */
  private musicMuffled = false;
  /** The current track plays through once (a lobby track: the next one follows). */
  private musicOnce = false;
  private musicListeners = new Set<(on: boolean) => void>();
  /** Flight loops in the air by shot id (insertion order = oldest first). */
  private flights = new Map<number, { src: AudioBufferSourceNode; g: GainNode; own: boolean }>();
  /** /demo picks: the chosen URL per sound, and its decoded buffer once loaded (v2.26 §6.2). */
  private variantUrls = new Map<SfxName, string>();
  private variants = new Map<SfxName, AudioBuffer>();
  /** Bumped on every play() call (heard or not): the global UI click sound skips clicks whose handler played a sound of its own. */
  playCount = 0;
  /** /demo only (docs/SPEC-demo-sound-mixer.md §1.2): one more volume factor per sound (group fader, solo, mute; 0 = silent). Null elsewhere. */
  audition: ((name: SfxName) => number) | null = null;

  constructor() {
    try {
      this.muted = localStorage.getItem(MUTE_KEY) === '1';
      this.musicOn = localStorage.getItem(MUSIC_KEY) !== '0';
      const v = Number(localStorage.getItem(VOLUME_KEY));
      if (localStorage.getItem(VOLUME_KEY) !== null && Number.isFinite(v)) this.volume = Math.max(0, Math.min(1, v));
    } catch {
      /* storage unavailable */
    }
    // Any first user gesture unlocks audio (browsers keep the context suspended until then).
    const unlock = () => {
      void this.resume();
      window.removeEventListener('pointerdown', unlock, true);
      window.removeEventListener('keydown', unlock, true);
    };
    window.addEventListener('pointerdown', unlock, true);
    window.addEventListener('keydown', unlock, true);
  }

  get isMuted(): boolean {
    return this.muted;
  }

  /** v2.34.6: the master volume, 0–1 (sound effects and music together). */
  get currentVolume(): number {
    return this.volume;
  }

  /**
   * Start downloading the lobby music bytes now, without an AudioContext, so
   * they are here by the time the splash click unlocks audio. Call once at page load.
   */
  preloadMusic(): void {
    this.player().preload(nextLobby());
  }

  private player(): MusicPlayer {
    if (this.music) return this.music;
    const m = (this.music = new MusicPlayer());
    // A lobby track ended: the next one in the rotation follows.
    m.onEnded((t) => {
      if (this.musicTrack !== t || !this.musicOnce) return;
      this.musicTrack = takeLobby();
      m.setTrack(this.musicTrack, { once: true });
    });
    // A little after music is sounding, start loading the other lobby track so the hand-over does not wait on the network.
    m.onStarted(() => {
      window.setTimeout(() => {
        for (const t of LOBBY_TRACKS) m.preload(t);
      }, 3000);
    });
    return m;
  }

  /** Create / resume the AudioContext. Call from a user gesture. */
  resume(): Promise<void> {
    try {
      if (!this.ctx) {
        const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return Promise.resolve();
        this.ctx = new Ctor();
        const comp = this.ctx.createDynamicsCompressor();
        comp.threshold.value = -14;
        comp.ratio.value = 4;
        this.master = this.ctx.createGain();
        this.master.gain.value = this.muted ? 0 : this.volume;
        this.master.connect(comp).connect(this.ctx.destination);
        const music = this.player();
        music.setTrack(this.musicTrack, { muffled: this.musicMuffled, once: this.musicOnce });
        music.attach(this.ctx);
        this.applyGain();
        this.preload();
        for (const [n, url] of this.storedVariants()) void this.setVariant(n, url);
      }
      if (this.ctx.state === 'suspended') return this.ctx.resume().catch(() => undefined);
    } catch {
      /* no audio */
    }
    return Promise.resolve();
  }

  /** v2.34.6: remembered (`tw.volume`); the mute switches stay what they are. */
  setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    try {
      localStorage.setItem(VOLUME_KEY, String(this.volume));
    } catch {
      /* ignore */
    }
    this.applyGain();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    try {
      localStorage.setItem(MUTE_KEY, m ? '1' : '0');
    } catch {
      /* ignore */
    }
    this.applyGain();
    for (const l of this.listeners) l(m);
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  /** Returns the unsubscribe function (views that remount must call it). */
  onMuteChange(fn: (muted: boolean) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private applyGain(): void {
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.02);
    this.music?.setVolume(this.volume);
    this.music?.setAudible(this.musicOn && !this.muted);
  }

  // ------------------------------------------------------------------ music

  get isMusicOn(): boolean {
    return this.musicOn;
  }

  setMusicOn(on: boolean): void {
    this.musicOn = on;
    try {
      localStorage.setItem(MUSIC_KEY, on ? '1' : '0');
    } catch {
      /* ignore */
    }
    this.applyGain();
    for (const l of this.musicListeners) l(on);
  }

  toggleMusic(): boolean {
    this.setMusicOn(!this.musicOn);
    return this.musicOn;
  }

  /** Returns the unsubscribe function (views that remount must call it). */
  onMusicChange(fn: (on: boolean) => void): () => void {
    this.musicListeners.add(fn);
    return () => this.musicListeners.delete(fn);
  }

  /**
   * Background track for the current screen (crossfades on change). 'battle'
   * picks this match's track from `tw.music.next`, advances it for the next
   * match, and starts muffled until openMusic().
   */
  setMusic(track: 'lobby' | 'battle' | 'win' | 'lose' | null): void {
    if (track === 'battle') {
      const n = nextBattle();
      try {
        localStorage.setItem(NEXT_BATTLE_KEY, BATTLE_AFTER[n]);
      } catch {
        /* ignore */
      }
      this.musicTrack = `battle-${n}`;
    } else if (track === 'lobby') {
      // Already on a lobby track: it carries on.
      if (this.lobbyMusic) return;
      this.musicTrack = takeLobby();
    } else this.musicTrack = track;
    this.musicMuffled = track === 'battle';
    this.musicOnce = track === 'lobby';
    this.music?.setTrack(this.musicTrack, { muffled: this.musicMuffled, once: this.musicOnce });
  }

  /**
   * v2.34.4 §3: fetch + decode the next match's battle track (queued or in a room) so it can start the moment the
   * match does; `dropBattle()` lets the decoded PCM go again (back in the lobby, the compressed bytes stay).
   */
  prepareBattle(): void {
    this.music?.prepare(`battle-${nextBattle()}`);
  }

  dropBattle(): void {
    this.music?.prepare(null);
  }

  /** GO: open this match's muffled battle track (no-op once opened or outside a match). */
  openMusic(): void {
    if (!this.musicMuffled) return;
    this.musicMuffled = false;
    this.music?.open();
  }

  /** /demo: play exactly this track, open (no GO to wait for); the next screen change picks its own again. */
  playTrack(track: MusicTrack): void {
    this.musicTrack = track;
    this.musicMuffled = false;
    this.musicOnce = false;
    this.music?.setTrack(track);
  }

  /** /demo: a candidate file in place of a music track (null = the shipped one), until reload. */
  setMusicVariant(track: MusicTrack, url: string | null): void {
    this.music?.setVariant(track, url);
  }

  getMusicVariant(track: MusicTrack): string | null {
    return this.music?.getVariant(track) ?? null;
  }

  /** /demo: MUSIC_GAIN was changed. */
  musicRegain(): void {
    this.music?.regain();
  }

  get currentMusic(): MusicTrack | null {
    return this.musicTrack;
  }

  /** The lobby's rotation is playing (not a track /demo picked by name). */
  get lobbyMusic(): boolean {
    return this.musicOnce && this.musicTrack !== null && LOBBY_TRACKS.includes(this.musicTrack);
  }

  // ------------------------------------------------------------------ samples

  /**
   * Fetch + decode every sample (once). Missing / undecodable files stay
   * silent. The fetches wait until the music has started playing (or
   * SAMPLE_DELAY_MS when music is off / muted, SAMPLE_MAX_WAIT_MS at most) so
   * they don't compete with the music download.
   */
  private preload(): void {
    if (this.preloading || !this.ctx) return;
    this.preloading = true;
    const ctx = this.ctx;
    const queue = [...SFX_NAMES];
    const worker = async (): Promise<void> => {
      for (let n = queue.shift(); n; n = queue.shift()) this.samples.set(n, await loadBuffer(ctx, `assets/sfx/${sampleFile(n)}`));
    };
    let begun = false;
    const begin = () => {
      if (begun) return;
      begun = true;
      // A few parallel fetches.
      void Promise.all([worker(), worker(), worker(), worker()]);
    };
    const musicExpected = this.musicOn && !this.muted && this.musicTrack !== null && !!this.music;
    if (musicExpected) this.music!.onStarted(begin);
    window.setTimeout(begin, musicExpected ? SAMPLE_MAX_WAIT_MS : SAMPLE_DELAY_MS);
  }

  /** A sound's volume: SAMPLE_GAIN (missing: 0.4) × OTHERS_GAIN when it is not mine × /demo's audition. */
  private gainOf(name: SfxName, mine: boolean): number {
    const g = SAMPLE_GAIN[name] ?? 0.4;
    return g * (mine ? 1 : (OTHERS_GAIN[name] ?? 1)) * (this.audition?.(name) ?? 1);
  }

  private playSample(buf: AudioBuffer, name: SfxName, t: number, v: number, p: number, pan?: number): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    // Typing clicks get a little random pitch so long words don't sound mechanical.
    src.playbackRate.value = p * (name === 'key' ? 0.92 + Math.random() * 0.16 : 1);
    const g = ctx.createGain();
    g.gain.value = v;
    let out: AudioNode = src.connect(g);
    if (pan !== undefined) {
      const sp = ctx.createStereoPanner();
      sp.pan.value = pan;
      out = out.connect(sp);
    }
    out.connect(this.master!);
    src.start(t);
  }

  play(name: SfxName, opts: SfxOpts = {}): void {
    this.playCount++;
    const ctx = this.ctx;
    if (!ctx || !this.master || this.muted || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    const prev = this.last.get(name) ?? -1;
    if (now - prev < 0.03) return;
    this.last.set(name, now);
    const v = this.gainOf(name, opts.mine !== false);
    if (v <= 0) return;
    try {
      const buf = this.variants.get(name) ?? this.samples.get(name);
      if (buf) this.playSample(buf, name, now, v, opts.pitch ?? 1, opts.pan);
    } catch {
      /* ignore audio errors */
    }
  }

  /** Sound boards: play once, or a flight loop for 1 s; `mine: false` = as an opponent's (/demo). */
  preview(name: SfxName, mine = true): void {
    if (name.startsWith('flight.')) this.startFlight(-1, name.slice(7) as FlightKind, { panFrom: 0, panTo: 0, durMs: 1000, own: mine });
    else this.play(name, { mine });
  }

  // ------------------------------------------------------------------ flight loops

  /**
   * Loop `flight.<weapon>` while shot `id` is in the air: 60 ms attack, fades out over
   * the last 80 ms before `durMs`, pans panFrom -> panTo. At most MAX_FLIGHTS: my own
   * evicts the oldest other one, others are dropped when full.
   */
  startFlight(id: number, weapon: FlightKind, o: FlightOpts): void {
    const ctx = this.ctx;
    if (!ctx || !this.master || this.muted || ctx.state !== 'running' || o.durMs <= 0) return;
    const name = `flight.${weapon}` as SfxName; // no flight.thunder: the normal thunder bolt has no flight sound
    const buf = this.variants.get(name) ?? this.samples.get(name);
    if (!buf) return;
    this.stopFlight(id);
    const own = o.own;
    const peak = this.gainOf(name, own);
    if (peak <= 0) return;
    if (this.flights.size >= MAX_FLIGHTS) {
      if (!own) return;
      const oldest = [...this.flights].find(([, f]) => !f.own);
      if (oldest) this.stopFlight(oldest[0]);
    }
    try {
      const t = ctx.currentTime;
      const end = t + o.durMs / 1000;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = FLIGHT_LOOP[weapon] ?? false;
      src.playbackRate.setValueAtTime(1, t);
      src.playbackRate.linearRampToValueAtTime(FLIGHT_PITCH_END[weapon] ?? 1, end);
      const g = ctx.createGain();
      g.gain.value = 0;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(peak, t + 0.06);
      const fadeAt = Math.max(t + 0.06, end - 0.08);
      g.gain.setValueAtTime(peak, fadeAt);
      g.gain.linearRampToValueAtTime(0, Math.max(fadeAt + 0.01, end));
      const sp = ctx.createStereoPanner();
      sp.pan.setValueAtTime(o.panFrom, t);
      sp.pan.linearRampToValueAtTime(o.panTo, end);
      src.connect(g).connect(sp).connect(this.master);
      src.start(t, src.loop ? Math.random() * buf.duration : 0);
      src.stop(end + 0.05);
      const voice = { src, g, own };
      src.onended = () => {
        if (this.flights.get(id) === voice) this.flights.delete(id);
      };
      this.flights.set(id, voice);
    } catch {
      /* ignore audio errors */
    }
  }

  /** The shot landed: 30 ms fade, then stop. Unknown ids are ignored. */
  stopFlight(id: number): void {
    const f = this.flights.get(id);
    if (!f || !this.ctx) return;
    this.flights.delete(id);
    try {
      const t = this.ctx.currentTime;
      f.g.gain.cancelScheduledValues(t);
      f.g.gain.setValueAtTime(f.g.gain.value, t);
      f.g.gain.linearRampToValueAtTime(0, t + 0.03);
      f.src.stop(t + 0.04);
    } catch {
      /* ignore audio errors */
    }
  }

  // ------------------------------------------------------------------ /demo variants

  /** Use `url` instead of the shipped sample for `name` (null = back to the original). Saved in localStorage. */
  async setVariant(name: SfxName, url: string | null): Promise<void> {
    this.variants.delete(name);
    if (url === null) this.variantUrls.delete(name);
    else this.variantUrls.set(name, url);
    this.saveVariants();
    if (url === null || !this.ctx) return; // no context yet: resume() loads it
    const buf = await loadUrl(this.ctx, url);
    if (this.variantUrls.get(name) !== url) return; // changed meanwhile
    if (buf) this.variants.set(name, buf);
    else {
      // Gone (the candidate folder is deleted once picked): forget it.
      this.variantUrls.delete(name);
      this.saveVariants();
    }
  }

  /** The decoded sample a sound plays now (its /demo pick, else the shipped one); null = none (yet). */
  sampleOf(name: SfxName): AudioBuffer | null {
    return this.variants.get(name) ?? this.samples.get(name) ?? null;
  }

  getVariant(name: SfxName): string | null {
    return this.variantUrls.get(name) ?? null;
  }

  resetVariants(): void {
    this.variantUrls.clear();
    this.variants.clear();
    this.saveVariants();
  }

  private saveVariants(): void {
    try {
      if (this.variantUrls.size) localStorage.setItem(VARIANTS_KEY, JSON.stringify(Object.fromEntries(this.variantUrls)));
      else localStorage.removeItem(VARIANTS_KEY);
    } catch {
      /* ignore */
    }
  }

  private storedVariants(): [SfxName, string][] {
    try {
      const o = JSON.parse(localStorage.getItem(VARIANTS_KEY) ?? '{}') as Record<string, unknown>;
      return Object.entries(o).filter((e): e is [SfxName, string] => (SFX_NAMES as readonly string[]).includes(e[0]) && typeof e[1] === 'string');
    } catch {
      return [];
    }
  }
}
