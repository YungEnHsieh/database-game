import type { Inventory } from '@typewizard/shared';
import { api, type Me, type ProviderId, type TutorialRun } from '../auth.js';
import { i18n, type Dict } from '../i18n/index.js';
import { platform } from '../platform.js';
import { Store } from '../ui/store.js';
import { visitStart } from '../visit.js';

const MAIL_FOCUS_MS = 30_000;

/** `?auth=error&reason=…` texts (spec v2.15 §7.1; v2.33: `t.account.authReason`). */
const authReason = (t: Dict, reason: string | null): string =>
  reason && Object.hasOwn(t.account.authReason, reason) ? t.account.authReason[reason as keyof Dict['account']['authReason']] : t.account.signInFailed;

export interface AccountState {
  /** init() has read the providers and the session (docs/SPEC-no-newcomer-gates.md §1.2: until then the lobby shows no
   *  newcomer guidance at START). */
  loaded: boolean;
  /** The server has the account API (and a match database). */
  enabled: boolean;
  providers: ProviderId[];
  /** docs/SPEC-pve-open-entry-art.md §1: /api/auth/providers says the dungeon is open (a visitor with no session has no
   *  /api/me to say so). */
  dungeon: boolean;
  me: Me | null;
  /** The handle card is open; `required`: it cannot be dismissed (the account has no handle yet). */
  card: { required: boolean } | null;
  notice: { id: number; text: string; error: boolean } | null;
  /** docs/SPEC-mail-ops.md §1.8: bumped when the server says this account's mail changed (/mail re-reads its list). */
  mailRev: number;
}

/**
 * Account state and actions (spec v2.15 §7, v2.16): providers, the current session, guest
 * creation before play, the handle card, sign-in notices. The views are AccountMenu (+ the 帳號 rows on /settings),
 * HandleCard and AuthNotice; the character panel is the /me page.
 */
export class Account {
  readonly state = new Store<AccountState>({ loaded: false, enabled: false, providers: [], dungeon: false, me: null, card: null, notice: null, mailRev: 0 });
  /** The session changed (guest created, logout, deletion): the WebSocket must reconnect to pick it up. */
  onSessionChanged: (() => Promise<void>) | null = null;
  /** A handle was set (it becomes the lobby's remembered nickname). */
  onHandleSet: ((handle: string) => void) | null = null;
  /** Resolves when init() has read the providers and the session (a /queue reload waits for it). */
  readonly ready: Promise<void>;
  private resolveReady!: () => void;
  private noticeSeq = 0;
  /** docs/SPEC-mail-ops.md §1.8: when /api/me was last read (the focus fallback waits MAIL_FOCUS_MS between reads). */
  private readAt = 0;
  /** One guest creation at a time (the tutorial's record and the START right after it must not make two guests). */
  private guestP: Promise<void> | null = null;

  constructor() {
    this.ready = new Promise((r) => (this.resolveReady = r));
  }

  private patch(p: Partial<AccountState>): void {
    this.state.set({ ...this.state.get(), ...p });
  }

  get me(): Me | null {
    return this.state.get().me;
  }

  /**
   * docs/SPEC-newcomer-path.md §1.1: the server's `tutorialDone` (any match played, or the tutorial finished). docs/SPEC-first-match-teaches.md
   * §1.2: START no longer looks at it (it always matchmakes); docs/SPEC-no-newcomer-gates.md §1.3: only the player card's
   * sign-in wording does. No session: false.
   */
  get tutorialDone(): boolean {
    const me = this.me;
    // Older servers send no `tutorialDone`: fall back to `played` (an account that has played needs no tutorial).
    return me?.tutorialDone ?? me?.played ?? false;
  }

  /** Before the WebSocket connects: providers + current session (401 is normal). */
  async init(): Promise<void> {
    const [p, m] = await Promise.all([api.providers(), api.me()]);
    let enabled = p.ok && p.data.enabled === true;
    if (!p.ok && !m.ok) enabled = false;
    this.patch({
      loaded: true,
      enabled,
      // docs/SPEC-embed-crazygames.md §1.4: no external login on this platform → no providers, whatever the server says.
      providers: platform.externalLogin && p.ok && Array.isArray(p.data.providers) ? p.data.providers : [],
      dungeon: enabled && p.ok && p.data.dungeon === true,
      me: m.ok ? m.data : null,
    });
    this.handleQuery();
    this.resolveReady();
    // §1.8: without a socket push (closed, asleep), coming back to the tab re-reads the counts — at most every 30 s.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.me && Date.now() - this.readAt >= MAIL_FOCUS_MS) void this.refresh();
    });
  }

  /** §1.8: S2C `mail` — re-read the unread / claimable counts (nothing is shown, mid-match too); an open /mail re-reads its list. */
  mailChanged(): void {
    if (!this.me) return;
    void this.refresh().then(() => this.patch({ mailRev: this.state.get().mailRev + 1 }));
  }

  /**
   * Play pressed: make sure there is a session (a guest one if needed, never blocking
   * play on failure). false = do not join now (handle card shown).
   */
  async beforePlay(): Promise<boolean> {
    visitStart(); // docs/SPEC-ref-tracking.md §1.2: `start` the moment play is pressed, whatever comes next
    await this.ready;
    if (!this.state.get().enabled) return true;
    if (this.me?.handleRequired) {
      this.openCard(true);
      return false;
    }
    await this.ensureGuest();
    return true;
  }

  /** One walk to the dungeon at a time (a second START while the guest is being made joins the first). */
  private dungeonP: Promise<boolean> | null = null;

  /**
   * docs/SPEC-pve-open-entry-art.md §1: START with 副本 picked — the same steps as before a match (`beforePlay`: a guest
   * session if there is none, the handle card), then /api/me must carry `dungeon` (a new guest's body already does; else it
   * is read once more). false = stay in the lobby: the handle card is up, or there is no session / no dungeon (said in a
   * notice — unlike a match, the chapter map cannot be entered without them).
   */
  enterDungeon(): Promise<boolean> {
    this.dungeonP ??= (async () => {
      if (!(await this.beforePlay())) return false;
      if (this.me && !this.me.dungeon) await this.refresh();
      if (this.me?.dungeon) return true;
      this.flash(this.me ? i18n.t.error.dungeon_off : i18n.t.error.dungeon_no_session, true);
      return false;
    })().finally(() => (this.dungeonP = null));
    return this.dungeonP;
  }

  /** A guest session if there is none (failure is ignored: play is never blocked on it). */
  private async ensureGuest(): Promise<void> {
    if (this.me) return;
    this.guestP ??= (async () => {
      const g = await api.guest();
      if (g.ok) {
        this.patch({ me: g.data });
        await this.onSessionChanged?.();
      }
    })().finally(() => (this.guestP = null));
    await this.guestP;
  }

  /** v2.34 §3: record how the tutorial ended (a guest session first if needed); fire-and-forget, no retry. */
  async recordTutorial(run: TutorialRun): Promise<void> {
    await this.ready;
    if (!this.state.get().enabled) return;
    await this.ensureGuest();
    if (this.me) await api.tutorial(run);
  }

  /**
   * docs/SPEC-first-match-path.md §1.5: the tutorial opens with a guest session made in the background (a first START
   * reaches /tutorial before beforePlay), so a tab closed mid-way has a session to post its `closed` row under.
   */
  async ensureSession(): Promise<void> {
    await this.ready;
    if (this.state.get().enabled) await this.ensureGuest();
  }

  /** docs/SPEC-first-match-path.md §1.5: the tab is closing — post at once (beacon) if a session already exists; no guest is made. */
  recordTutorialOnClose(run: TutorialRun): void {
    if (this.state.get().enabled && this.me) api.tutorialBeacon(run);
  }

  /** The server refused a join: this account has no handle yet. */
  handleRequired(): void {
    void api.me().then((m) => {
      if (m.ok) this.patch({ me: m.data });
      this.openCard(true);
    });
  }

  /** v2.16: a match with an award ended — re-read /api/me so the Lv badge follows. */
  async reload(): Promise<void> {
    if (this.state.get().enabled && this.me) await this.refresh();
  }

  async refresh(): Promise<void> {
    this.readAt = Date.now();
    const m = await api.me();
    this.patch({ me: m.ok ? m.data : null });
  }

  /** v2.18: a shop / equip response replaces the inventory (coins, items, cosmetics, weapons). */
  applyInventory(inv: Inventory): void {
    const me = this.me;
    if (me) this.patch({ me: { ...me, inventory: inv } });
  }

  async unlink(identityId: number): Promise<void> {
    const r = await api.unlink(identityId);
    if (!r.ok) this.flash(r.error === 'last_identity' ? i18n.t.account.keepOne : i18n.t.account.unlinkFailed, true);
    await this.refresh();
  }

  async logout(everywhere: boolean): Promise<void> {
    await (everywhere ? api.logoutAll() : api.logout());
    await this.signedOut();
  }

  /** false: the deletion failed (a notice says so). */
  async deleteAccount(): Promise<boolean> {
    const r = await api.deleteMe();
    if (!r.ok) {
      this.flash(i18n.t.account.deleteFailed, true);
      return false;
    }
    this.flash(i18n.t.account.deleted, false);
    await this.signedOut();
    return true;
  }

  private async signedOut(): Promise<void> {
    this.patch({ me: null });
    await this.onSessionChanged?.();
  }

  // ---------------------------------------------------------------- handle card (§7.2)

  openCard(required: boolean): void {
    const u = this.me?.user;
    if (!u || u.kind !== 'full') return;
    this.patch({ card: { required: required || u.handle === null } });
  }

  closeCard(): void {
    const card = this.state.get().card;
    if (card?.required && this.me?.handleRequired) return;
    this.patch({ card: null });
  }

  /** Set the handle; returns the server's refusal reason, or null on success. */
  async setHandle(h: string): Promise<string | null> {
    const r = await api.setHandle(h);
    if (!r.ok) return (r.body.reason as string | undefined) ?? r.error;
    this.patch({ me: r.data, card: null });
    this.onHandleSet?.(h);
    this.flash(i18n.t.account.handleSet(h), false);
    return null;
  }

  // ---------------------------------------------------------------- notices / query

  flash(text: string, error: boolean, ms = 3000): void {
    const id = ++this.noticeSeq;
    this.patch({ notice: { id, text, error } });
    setTimeout(() => {
      if (this.state.get().notice?.id === id) this.patch({ notice: null });
    }, ms);
  }

  private handleQuery(): void {
    const q = new URLSearchParams(location.search);
    const auth = q.get('auth');
    if (auth === 'cancel') this.flash(i18n.t.account.signInCancelled, false);
    else if (auth === 'error') this.flash(authReason(i18n.t, q.get('reason')), true);
    const setup = q.get('setup') === 'handle';
    if (auth || setup) {
      const clean = () => {
        const u = new URL(location.href);
        for (const k of ['auth', 'reason', 'setup']) u.searchParams.delete(k);
        history.replaceState(history.state, '', u.pathname + u.search + u.hash);
      };
      if (auth) setTimeout(clean, 3000);
      else clean();
    }
    if ((setup && this.me?.user.kind === 'full') || this.me?.handleRequired) this.openCard(!!this.me?.handleRequired);
  }
}

/** Stand-in for views when there is no account (?auto=1): never changes. */
export const NO_ACCOUNT = new Store<AccountState>({ loaded: true, enabled: false, providers: [], dungeon: false, me: null, card: null, notice: null, mailRev: 0 });
