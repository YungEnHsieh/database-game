import { INPUT_MAX_LEN } from '@typewizard/shared';
import type { Net } from './net.js';
import { Emitter } from './emitter.js';

/** SPEC-stale-client-ime §1.2: a full-width key (U+FF01–U+FF5E, U+3000) → its ASCII twin; anything else unchanged. */
export function halfWidth(key: string): string {
  if (key.length !== 1) return key;
  const c = key.charCodeAt(0);
  if (c === 0x3000) return ' ';
  return c >= 0xff01 && c <= 0xff5e ? String.fromCharCode(c - 0xfee0) : key;
}

export type InputEvents = {
  /** Every accepted keystroke that changed the buffer (letter or Backspace/Escape). */
  keystroke: [key: string];
  /** A word was sent (Space / Enter, or a queued word on landing). */
  submit: [text: string];
  /** docs/SPEC-mobile-playable.md §1.3: the on-screen ultimate key went on or off. */
  ult: [on: boolean];
};

/**
 * Local typing buffer. Letters append (case preserved — CAPS is the ultimate
 * form), Backspace deletes, Space/Enter submits, Escape clears. The buffer is
 * echoed locally for instant feedback and mirrored to the server on every
 * change; only a submit is judged.
 *
 * A submit clears the buffer optimistically. If the server refuses it with a
 * `feedback` event (shield on cooldown, frost-locked…) the server keeps
 * the word, so `restore()` puts it back unless the player already moved on.
 *
 * v2.9: typing stays open while my teleport channels. Space/Enter during the
 * channel does not send; the word is held as *pending* and sent the moment I
 * land (`flushPending()`). Backspace/Escape before any new letter cancels the
 * pending submit and edits the word as usual. A letter typed after the queued
 * Space starts the next word (exactly as if the submit had already gone out):
 * the pending word stays queued and the buffer holds only the new letters.
 *
 * The same queue holds a submit pressed in the last moments of a thunder stun; the
 * caller flushes it (or just resyncs the buffer) when the stun ends.
 */
export class TypingInput {
  private buf = '';
  /**
   * Server time the buffer went from empty to non-empty (v2.11 intent lock, same
   * rule as the server's `inputStartedAt`); 0 while empty.
   */
  startedAt = 0;
  /** SPEC-caps-lock-hud: CapsLock as of the last keydown (any key, CapsLock itself too); false before the first key. */
  capsLock = false;
  /**
   * SPEC-stale-client-ime §1.2: the last key while I could type went to an input method (composition) instead of the page;
   * cleared by the next accepted letter and by a new match.
   */
  ime = false;
  /** `startedAt` of the word most recently submitted (read in a `submit` listener). */
  submittedStartedAt = 0;
  private lastSubmitted = '';
  private lastSubmittedStartedAt = 0;
  /** docs/SPEC-mobile-playable.md §1.3: the ultimate key was on when the last word was sent (a refused one comes back with it on). */
  private lastSubmittedUlt = false;
  /** §1.3: the on-screen ultimate key (it stands for Shift / CapsLock); never on with the physical keys alone. */
  private ultOn = false;
  private readonly events = new Emitter<InputEvents>();

  /** Subscribe to keystroke / submit; returns the unsubscribe function. */
  on<K extends keyof InputEvents>(name: K, fn: (...args: InputEvents[K]) => void): () => void {
    return this.events.on(name, fn);
  }

  /** Word submitted during the teleport channel, sent on landing (v2.9). */
  private pendingWord: string | null = null;
  /** True while `pendingWord` is still the buffer itself (no new letter typed after the Space). */
  private pendingIsBuffer = false;
  private pendingStartedAt = 0;
  private pendingUlt = false;

  constructor(
    private readonly net: Net,
    private readonly canType: () => boolean,
    /** My teleport is channeling or I'm stunned: a submit is queued instead of sent. */
    private readonly channeling: () => boolean = () => false,
    /** Server clock (for `startedAt`). */
    private readonly serverNow: () => number = () => Date.now(),
  ) {
    window.addEventListener('keydown', (ev) => this.onKey(ev));
  }

  get buffer(): string {
    return this.buf;
  }

  set buffer(text: string) {
    if (!text) this.startedAt = 0;
    else if (!this.buf) this.startedAt = this.serverNow();
    this.buf = text;
  }

  /** New match — drop whatever is left locally (typos no longer clear the buffer, v2.9). */
  clear(): void {
    this.buffer = '';
    this.lastSubmitted = '';
    this.pendingWord = null;
    this.pendingIsBuffer = false;
    this.ime = false;
    this.setUltOff();
  }

  /** A submit is queued for the landing. */
  get pending(): boolean {
    return this.pendingWord !== null;
  }

  /** My teleport landed (or failed) / my stun ended: send the queued word, if any. */
  flushPending(): void {
    const word = this.pendingWord;
    if (word === null) return;
    const wasBuffer = this.pendingIsBuffer;
    this.pendingWord = null;
    this.pendingIsBuffer = false;
    this.send(word, this.pendingStartedAt, this.pendingUlt);
    if (wasBuffer) this.buffer = '';
    // Re-mirror whatever is left (the next word's letters, or nothing).
    this.sync();
  }

  /** Mirror the buffer to the server again (e.g. after a stun dropped my `input` messages). */
  resync(): void {
    this.sync();
  }

  private send(word: string, startedAt: number, ult = false): void {
    this.net.send({ t: 'submit', text: word, cts: Date.now() });
    this.submittedStartedAt = startedAt;
    this.events.emit('submit', word);
    this.lastSubmitted = word;
    this.lastSubmittedStartedAt = startedAt;
    this.lastSubmittedUlt = ult;
  }

  /**
   * The last submit was refused without consuming the word: give it back. docs/SPEC-mobile-playable.md §1.3: sent with the
   * ultimate key on, it comes back on (the next letters stay upper case, as CapsLock would have kept them).
   */
  restore(): void {
    if (this.buffer || !this.lastSubmitted) return;
    this.buffer = this.lastSubmitted;
    this.startedAt = this.lastSubmittedStartedAt;
    this.lastSubmitted = '';
    if (this.lastSubmittedUlt && !this.ultOn) {
      this.ultOn = true;
      this.events.emit('ult', true);
    }
    this.sync();
  }

  private onKey(ev: KeyboardEvent): void {
    this.capsLock = ev.getModifierState?.('CapsLock') ?? false;
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const composing = ev.isComposing || ev.key === 'Process' || ev.keyCode === 229;
    if (!this.canType()) return;
    if (composing) {
      this.ime = true;
      return;
    }
    if (this.press(halfWidth(ev.key))) ev.preventDefault();
  }

  /**
   * docs/SPEC-mobile-playable.md §1.3: the one way in for a key — the physical keys' keydown (`ev.key`) and the on-screen
   * keyboard both come here: a letter, ' ' / 'Enter' (send), 'Backspace', 'Escape'. Same buffer, queue and mirror for both.
   * While the on-screen ultimate key is on, letters come in upper case. Returns whether the key was taken (a keydown's
   * default is then prevented); nothing is taken while I cannot type.
   */
  press(key: string): boolean {
    if (!this.canType()) return false;
    return this.key(this.ultOn && key.length === 1 ? key.toUpperCase() : key);
  }

  /** §1.3: the on-screen ultimate key is on. */
  get ult(): boolean {
    return this.ultOn;
  }

  /**
   * §1.3: the on-screen ultimate key (it stands for Shift / CapsLock — mixed case never hits, so it is all or nothing). On:
   * the word typed so far turns upper case and new letters come in upper case; off: the word turns lower case. A word
   * already sent with Space while my teleport channels (queued for the landing) is left as it was sent — the key is for
   * the next word, as CapsLock pressed after Space would be. A submit turns it off; so does a new match.
   */
  setUlt(on: boolean): void {
    if (on === this.ultOn) return;
    this.ultOn = on;
    this.events.emit('ult', on);
    if (this.pendingIsBuffer) return;
    const text = on ? this.buffer.toUpperCase() : this.buffer.toLowerCase();
    if (text === this.buffer) return;
    this.buffer = text;
    this.sync();
  }

  /** One key, as `press` sees it: true when it was taken. */
  private key(k: string): boolean {
    if (k === ' ' || k === 'Enter') {
      if (!this.buffer) return true;
      // §1.3: a submit (sent or queued) turns the ultimate key off.
      const ult = this.ultOn;
      this.setUltOff();
      if (this.channeling()) {
        // Queue it for the landing (one queued word; a second Space replaces it).
        if (this.pendingIsBuffer) return true;
        this.pendingWord = this.buffer;
        this.pendingIsBuffer = true;
        this.pendingStartedAt = this.startedAt;
        this.pendingUlt = ult;
        return true;
      }
      this.send(this.buffer, this.startedAt, ult);
      this.buffer = '';
      return true;
    }
    if (k === 'Backspace' || k === 'Escape') {
      // Editing the queued word itself cancels the queued submit.
      if (this.pendingIsBuffer) {
        this.pendingWord = null;
        this.pendingIsBuffer = false;
      }
      if (!this.buffer) return true;
      this.buffer = k === 'Escape' ? '' : this.buffer.slice(0, -1);
      this.events.emit('keystroke', k);
      this.sync();
      return true;
    }
    if (k.length === 1 && /[a-zA-Z]/.test(k)) {
      if (this.pendingIsBuffer) {
        // The queued Space separates words: this letter starts the next one.
        this.pendingIsBuffer = false;
        this.buffer = '';
      }
      this.ime = false;
      if (this.buffer.length >= INPUT_MAX_LEN) return true;
      this.buffer += k;
      this.lastSubmitted = '';
      this.events.emit('keystroke', k);
      this.sync();
      return true;
    }
    return false;
  }

  /** The ultimate key goes off without touching the buffer (it is being sent as it is). */
  private setUltOff(): void {
    if (!this.ultOn) return;
    this.ultOn = false;
    this.events.emit('ult', false);
  }

  private sync(): void {
    this.net.send({ t: 'input', text: this.buffer, cts: Date.now() });
  }
}
