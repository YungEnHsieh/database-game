import { assetUrl, audioExt, decodeBytes, fetchBytes, fetchUrl } from './samples.js';

/**
 * `win` / `lose`: from the match's end through the results page (docs/SPEC-result-music.md). `ruins` … `sky`: the scene
 * library (docs/SPEC-lobby-music.md §2.2); the lobby plays `ruins` and `lobby` in turn, the rest wait for their scenes.
 */
export type MusicTrack = 'lobby' | 'ruins' | 'battle-a' | 'battle-b' | 'battle-c' | 'win' | 'lose' | 'ruins-b' | 'ruins-calm' | 'town' | 'town-calm' | 'sky';

export const MUSIC_TRACKS: readonly MusicTrack[] = ['lobby', 'ruins', 'battle-a', 'battle-b', 'battle-c', 'win', 'lose', 'ruins-b', 'ruins-calm', 'town', 'town-calm', 'sky'];

/** Where each loop restarts (s); playback always starts at 0 and the loop ends at the file's length (spec v2.25 §1, §2). */
const LOOP_START: Partial<Record<MusicTrack, number>> = { 'battle-a': 142.991361, 'battle-b': 102.99625 };
/**
 * Each track's volume (under the master volume); a battle track's is the one after GO. /demo's mixer changes these
 * live and Save to source writes them back (docs/SPEC-demo-sound-mixer.md §1.9).
 */
export const MUSIC_GAIN: Record<MusicTrack, number> = {
  lobby: 0.251,
  ruins: 0.251,
  'battle-a': 0.178,
  'battle-b': 0.178,
  'battle-c': 0.178,
  win: 0.25,
  lose: 0.25,
  'ruins-b': 0.251,
  'ruins-calm': 0.251,
  town: 0.251,
  'town-calm': 0.251,
  sky: 0.251,
};
/** Fade-in / fade-out for the music toggle and mute (s), linear. */
const FADE = 0.4;
/** Fade-out / fade-in when the track changes (lobby <-> battle), linear. */
const SWITCH_FADE = 1.5;
/** The result tracks come in at once: the match ended this moment. */
const RESULT_FADE = 0.3;
const isBattle = (t: MusicTrack) => t.startsWith('battle');
/**
 * Streamed tracks (docs/SPEC-lobby-music.md §2.6): everything that plays from its start to its end — the lobby's, the
 * result music, the scene library. Only the battle tracks loop from a point inside the file and need the decoded buffer.
 */
const isStream = (t: MusicTrack) => !isBattle(t);
/** 50 ms of silence (8 kHz, 8-bit): played on each deck inside the first gesture so later play() calls from script are allowed (Safari). */
const SILENCE = 'data:audio/wav;base64,UklGRrQBAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YZABAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA';
/** Muffled battle track (spec v2.25 §2.1): lowpass cutoff and gain factor until GO. */
const MUFFLED_FREQ = 800;
const MUFFLED_GAIN = 0.5;
/** Lowpass cutoff when open (effectively no filter). */
const OPEN_FREQ = 20000;
/** muffled -> open ramp (s). */
const OPEN_RAMP = 0.3;

interface Voice {
  track: MusicTrack;
  /** A decoded battle track's source; absent for a streamed track. */
  src?: AudioBufferSourceNode;
  /** A streamed track's deck. */
  deck?: Deck;
  /** Lowpass (muffled until GO for a battle track, open otherwise). */
  filter?: BiquadFilterNode;
  /** Per-track fade gain. */
  gain: GainNode;
}

/**
 * One of the two `<audio>` elements streamed tracks play on. They live for the page: an element that has played inside a
 * gesture may be played from script afterwards, a new one may not (Safari), and an element feeds one
 * MediaElementAudioSourceNode for good. Two, because a crossfade (result music -> lobby) sounds both for a moment.
 */
interface Deck {
  el: HTMLAudioElement;
  /** element -> gain -> bus, made at attach(). */
  gain: GainNode | null;
  /** The URL the element holds (preloading, playing or fading out). */
  url: string | null;
  /** Sounding or fading out until this voice lets go. */
  voice: Voice | null;
  /** The gesture's silent play() has not settled: it must not pause a real one. */
  unlocking: boolean;
}

/**
 * Background music with crossfades (spec v2.25 §2, §4). A battle track is a
 * decoded AudioBuffer played by an AudioBufferSourceNode from 0, looping
 * loopStart -> end of file: the seam is the next sample. Chain per voice:
 * source -> lowpass -> gain -> bus. Every other track is streamed by an
 * `<audio>` element (a Deck: element -> gain -> bus), from its start to its
 * end, then again or handed over (`once`); nothing of it is decoded ahead, so
 * it costs a few MB whatever its length (docs/SPEC-lobby-music.md §2.6).
 * A battle track's compressed bytes are fetched once and kept
 * (no AudioContext needed, so the lobby can download before the first
 * gesture); decoded PCM is ~384 KB/s, so only the wanted track's buffer and the
 * one `prepare()`d for the next match are kept: a track that faded out is
 * dropped and decoded again when it comes back. A track that fails to fetch or
 * decode stays silent.
 */
export class MusicPlayer {
  private ctx: AudioContext | null = null;
  private out: GainNode | null = null;
  /** v2.34.6: the master volume (Sfx.setVolume), on top of MUSIC_GAIN. */
  private vol = 1;
  private bytes = new Map<MusicTrack, Promise<ArrayBuffer | null>>();
  private decoded = new Map<MusicTrack, Promise<AudioBuffer | null>>();
  /** /demo: a candidate file's URL played in place of a track's own (docs/SPEC-lobby-music.md §2.6). */
  private variants = new Map<MusicTrack, string>();
  private decks: Deck[] = [];
  /** Track for the current screen (independent of mute). */
  private want: MusicTrack | null = null;
  /** `want` starts muffled (a battle track before GO). */
  private muffled = false;
  /** `want` plays through once and reports its end instead of looping (the lobby's rotation). */
  private once = false;
  private endedCb: ((t: MusicTrack) => void) | null = null;
  /** Track decoded ahead for the next match (kept until the next setTrack). */
  private keep: MusicTrack | null = null;
  /** Track that should be sounding now (want, or null when inaudible). */
  private playing: MusicTrack | null = null;
  /** The sounding source (still the previous track while `playing` decodes). */
  private voice: Voice | null = null;
  private audible = false;
  private startedCbs: (() => void)[] = [];
  private started = false;

  /** Start downloading a track (once). Safe without an AudioContext. */
  preload(track: MusicTrack): void {
    if (!isStream(track)) return void this.fetch(track);
    const url = this.streamUrl(track);
    if (!url || this.deckList().some((d) => d.url === url)) return;
    const d = this.deckList().find((x) => !x.voice && !x.url) ?? this.deckList().find((x) => !x.voice);
    if (d) this.load(d, url);
  }

  private deckList(): Deck[] {
    if (!this.decks.length && typeof Audio !== 'undefined') {
      for (let i = 0; i < 2; i++) {
        const el = new Audio();
        el.preload = 'auto';
        this.decks.push({ el, gain: null, url: null, voice: null, unlocking: false });
      }
    }
    return this.decks;
  }

  private streamUrl(t: MusicTrack): string | null {
    const e = audioExt();
    return this.variants.get(t) ?? (e ? assetUrl(`assets/music/${t}`, e) : null);
  }

  private load(d: Deck, url: string): void {
    d.url = url;
    d.el.src = url;
    d.el.load();
  }

  /** Fetch and decode a track now and keep its buffer until the next setTrack (needs attach()); null drops the kept one. */
  prepare(track: MusicTrack | null): void {
    if (!this.ctx) return;
    const k = this.keep;
    this.keep = track;
    if (k && k !== track && this.voice?.track !== k) this.release(k);
    if (track) void this.decode(this.ctx, track);
  }

  /** Use `ctx` from now on. Only the first call has an effect. */
  attach(ctx: AudioContext): void {
    if (this.ctx) return;
    this.ctx = ctx;
    this.out = ctx.createGain();
    this.out.gain.value = this.audible ? this.vol : 0;
    this.out.connect(ctx.destination);
    // attach() runs inside the first gesture: wire the decks and let each element play once (see Deck).
    for (const d of this.deckList()) {
      try {
        d.gain = ctx.createGain();
        d.gain.gain.value = 0;
        ctx.createMediaElementSource(d.el).connect(d.gain).connect(this.out);
        if (!d.url) d.el.src = SILENCE;
        d.unlocking = true;
        void d.el
          .play()
          .then(() => {
            if (d.unlocking) d.el.pause();
          })
          .catch(() => undefined)
          .finally(() => {
            if (!d.unlocking) return;
            d.unlocking = false;
            if (!d.url) d.el.removeAttribute('src');
          });
      } catch {
        d.gain = null;
      }
    }
    this.sync();
  }

  /** Enable / disable output (music toggle and global mute combined). */
  setAudible(on: boolean): void {
    if (on === this.audible) return;
    this.audible = on;
    this.applyOut();
    this.sync();
  }

  /** v2.34.6: the master volume (0–1). */
  setVolume(k: number): void {
    if (k === this.vol) return;
    this.vol = k;
    this.applyOut();
  }

  private applyOut(): void {
    if (this.out && this.ctx) this.out.gain.setTargetAtTime(this.audible ? this.vol : 0, this.ctx.currentTime, 0.05);
  }

  /**
   * Which track should be playing (null = silence). Crossfades on change; a
   * track always starts from 0. `muffled` (battle tracks only) starts it behind
   * the lowpass at half gain until open(). `once` plays it through a single time, then onEnded's callback runs.
   */
  setTrack(track: MusicTrack | null, { muffled = false, once = false }: { muffled?: boolean; once?: boolean } = {}): void {
    const prev = this.want;
    const kept = this.keep;
    this.want = track;
    this.keep = null;
    this.muffled = muffled && track !== null && isBattle(track);
    this.once = once;
    // A track that is not sounding (muted) has no fade-out to release it.
    for (const t of [prev, kept]) if (t && this.voice?.track !== t) this.release(t);
    this.sync();
  }

  /** Un-muffle the wanted track: lowpass 800 -> 20000 Hz and gain to the track's MUSIC_GAIN over OPEN_RAMP (later starts begin open). */
  open(): void {
    this.muffled = false;
    const v = this.voice;
    if (!v || !this.ctx || v.track !== this.want || !v.filter) return;
    const now = this.ctx.currentTime;
    try {
      const f = v.filter.frequency;
      f.cancelScheduledValues(now);
      f.setValueAtTime(f.value, now);
      f.exponentialRampToValueAtTime(OPEN_FREQ, now + OPEN_RAMP);
    } catch {
      /* ignore */
    }
    ramp(v.gain, MUSIC_GAIN[v.track], now, OPEN_RAMP);
  }

  /** /demo: MUSIC_GAIN was changed — the sounding track follows. */
  regain(): void {
    const v = this.voice;
    if (v && this.ctx && v.track === this.want) ramp(v.gain, MUSIC_GAIN[v.track] * (this.muffled ? MUFFLED_GAIN : 1), this.ctx.currentTime, 0.05);
  }

  /** Called when a `once` track has played to its end (nothing is sounding then). */
  onEnded(fn: (t: MusicTrack) => void): void {
    this.endedCb = fn;
  }

  /** /demo: play `url` in place of `track`'s file (null = the shipped one); a sounding track restarts with it. Kept until reload. */
  setVariant(track: MusicTrack, url: string | null): void {
    if ((this.variants.get(track) ?? null) === url) return;
    if (url === null) this.variants.delete(track);
    else this.variants.set(track, url);
    this.bytes.delete(track);
    this.decoded.delete(track);
    if (!this.ctx || this.playing !== track) return;
    this.stopVoice(FADE);
    this.begin(this.ctx, track);
  }

  getVariant(track: MusicTrack): string | null {
    return this.variants.get(track) ?? null;
  }

  /** Runs `fn` once a track has actually started playing (immediately if one has). */
  onStarted(fn: () => void): void {
    if (this.started) fn();
    else this.startedCbs.push(fn);
  }

  private fetch(t: MusicTrack): Promise<ArrayBuffer | null> {
    let p = this.bytes.get(t);
    const url = this.variants.get(t);
    if (!p) this.bytes.set(t, (p = url ? fetchUrl(url) : fetchBytes(`assets/music/${t}`)));
    return p;
  }

  private decode(ctx: AudioContext, t: MusicTrack): Promise<AudioBuffer | null> {
    let p = this.decoded.get(t);
    // decodeAudioData detaches its input: decode a copy so the bytes stay for the next time.
    if (!p) this.decoded.set(t, (p = this.fetch(t).then((b) => (b ? decodeBytes(ctx, b.slice(0)) : null))));
    return p;
  }

  /** Drop a decoded buffer unless it is the wanted or prepared track (bytes stay). */
  private release(t: MusicTrack): void {
    if (t !== this.want && t !== this.keep) this.decoded.delete(t);
  }

  private sync(): void {
    if (!this.ctx) return;
    const target = this.audible ? this.want : null;
    if (target === this.playing) return;
    this.playing = target;
    if (target) this.begin(this.ctx, target);
    else this.stopVoice(FADE);
  }

  private begin(ctx: AudioContext, t: MusicTrack): void {
    if (isStream(t)) this.stream(ctx, t);
    else void this.start(ctx, t);
  }

  private fadeFor(t: MusicTrack): number {
    return t === 'win' || t === 'lose' ? RESULT_FADE : this.voice ? SWITCH_FADE : FADE;
  }

  private markStarted(): void {
    if (this.started) return;
    this.started = true;
    for (const fn of this.startedCbs.splice(0)) fn();
  }

  /**
   * Start a streamed track from 0 on a free deck; nothing is awaited before play(), so the first one runs inside the
   * gesture that created the context. The fade-in starts when sound actually comes out.
   */
  private stream(ctx: AudioContext, t: MusicTrack): void {
    if (this.voice?.track === t) return;
    const fade = this.fadeFor(t);
    this.stopVoice(fade);
    const url = this.streamUrl(t);
    const decks = this.deckList().filter((d) => d.gain);
    // A free deck that already holds the file, else any free one, else the one fading out (cut short).
    const d = decks.find((x) => !x.voice && x.url === url) ?? decks.find((x) => !x.voice) ?? decks[0];
    if (!url || !d || !d.gain) return;
    const gain = d.gain;
    const voice: Voice = { track: t, deck: d, gain };
    const once = this.once;
    d.unlocking = false;
    d.voice = voice;
    try {
      gain.gain.cancelScheduledValues(ctx.currentTime);
      gain.gain.value = 0;
      if (d.url !== url) this.load(d, url);
      else if (d.el.currentTime > 0) d.el.currentTime = 0;
      d.el.loop = !once;
      d.el.onended = () => {
        if (this.voice !== voice) return;
        this.voice = null;
        this.playing = null;
        d.voice = null;
        this.endedCb?.(t);
      };
      d.el.onplaying = () => {
        d.el.onplaying = null;
        if (this.voice === voice) ramp(gain, MUSIC_GAIN[t], ctx.currentTime, fade);
      };
      void d.el.play().catch(() => undefined);
    } catch {
      d.voice = null;
      return;
    }
    this.voice = voice;
    this.markStarted();
  }

  /**
   * Decode `t` if needed, then start it from 0: replacing another track is a
   * SWITCH_FADE crossfade, starting from silence (toggle, unmute) a FADE
   * fade-in. Nothing happens if another track is wanted by then.
   */
  private async start(ctx: AudioContext, t: MusicTrack): Promise<void> {
    const [buf, bytes] = await Promise.all([this.decode(ctx, t), this.fetch(t)]);
    if (this.playing !== t) {
      this.release(t);
      return;
    }
    // Already sounding (a switch away was undone before it took effect).
    if (this.voice?.track === t) return;
    const fade = this.fadeFor(t);
    this.stopVoice(fade);
    if (!buf || !this.out) {
      this.release(t);
      return;
    }
    const muffled = this.muffled;
    try {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      src.loopStart = LOOP_START[t] ?? 0;
      src.loopEnd = Math.min(buf.duration, (bytes && oggDuration(bytes)) || buf.duration);
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = muffled ? MUFFLED_FREQ : OPEN_FREQ;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      src.connect(filter).connect(gain).connect(this.out);
      src.start();
      ramp(gain, MUSIC_GAIN[t] * (muffled ? MUFFLED_GAIN : 1), ctx.currentTime, fade);
      this.voice = { track: t, src, filter, gain };
    } catch {
      return;
    }
    this.markStarted();
  }

  private stopVoice(fade: number): void {
    if (this.voice) this.fadeOut(this.voice, fade);
    this.voice = null;
  }

  private fadeOut(v: Voice, fade: number): void {
    ramp(v.gain, 0, this.ctx!.currentTime, fade);
    window.setTimeout(
      () => {
        const d = v.deck;
        if (d) {
          // Still this voice's deck (not taken over meanwhile): stop it; the file stays loaded for the next time.
          if (d.voice !== v) return;
          d.voice = null;
          d.el.pause();
          return;
        }
        try {
          v.src?.stop();
        } catch {
          /* ignore */
        }
        v.src?.disconnect();
        v.filter?.disconnect();
        v.gain.disconnect();
        this.release(v.track);
      },
      (fade + 0.1) * 1000,
    );
  }
}

function ramp(g: GainNode, to: number, now: number, dur: number): void {
  try {
    g.gain.cancelScheduledValues(now);
    g.gain.setValueAtTime(g.gain.value, now);
    g.gain.linearRampToValueAtTime(to, now + dur);
  } catch {
    /* ignore */
  }
}

/**
 * Length (s) an Ogg Vorbis file declares: last page's granule position / the
 * identification header's sample rate. Chrome's decodeAudioData ignores the
 * end trim and returns the last block's padding too (4–8 ms of near-silence
 * at the seam for these files), so the loop ends here, not at buffer.duration.
 * Null for anything that is not Ogg Vorbis (.m4a).
 */
export function oggDuration(bytes: ArrayBuffer): number | null {
  const u = new Uint8Array(bytes);
  const v = new DataView(bytes);
  const at = (i: number, s: string) => [...s].every((c, k) => u[i + k] === c.charCodeAt(0));
  let id = -1;
  for (let i = 0; i < Math.min(u.length - 16, 512) && id < 0; i++) if (u[i] === 1 && at(i + 1, 'vorbis')) id = i;
  if (id < 0) return null;
  const rate = v.getUint32(id + 12, true);
  for (let i = u.length - 27; i >= 0; i--) {
    if (!at(i, 'OggS')) continue;
    const samples = Number(v.getBigInt64(i + 6, true));
    return rate > 0 && samples > 0 ? samples / rate : null;
  }
  return null;
}
