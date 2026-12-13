#!/usr/bin/env node
/**
 * Acceptance screenshots (npm run shot). Needs `npm run dev` running (client :5173).
 * Drives headless Chromium over the Chrome DevTools Protocol with Node's built-in
 * WebSocket and saves screenshots/{splash-100ms,splash-400ms,splash-1500ms,splash,lobby,lobby-static,tutorial,tutorial-next,tutorial-free,wizard,wizard-demo,
 * lobby-weapons,settings,demo,desktop-only,countdown,play-1,
 * play-ultmiss,play-2,play-3,play-typo,play-incoming-empty,play-rename,play-frost,play-ultready-frost,play-wave,
 * play-ultready-fire,play-ultready-wand,play-enemy-caps,play-capsule-flip}.png:
 *   splash-{100,400,1500}ms.png  (v2.9) plain / captured 100 / 400 / 1500 ms after navigating;
 *                  each checks Nunito (v2.22.2, font-display: block) is loading or loaded —
 *                  a failed font (title in a fallback) fails the run
 *   splash.png     plain / (no ?auto): the click-to-start overlay. Before clicking it
 *                  checks with performance.getEntriesByType('resource') that
 *                  the lobby music (assets/music/ruins.* or lobby.*) is already downloading, then sends one click
 *                  and checks the splash closes.
 * v2.18.5 / v2.19 pages (PAGES_ONLY=1 stops after them):
 *   lobby.png      1440×900, / with the background bot fight ~3 s in (fails if it is not running)
 *   tutorial.png   (v2.34; docs/SPEC-first-match-path.md) the first START on a fresh profile opens /tutorial on step 1:
 *                  the spotlight on the opponent's island, the bubble note with its arrow; docs/SPEC-newcomer-path.md §1.1:
 *                  no Skip button (now or later), the stuck hint after 5 s on step 1
 *   tutorial-next.png  (docs/SPEC-tutorial-split.md) step 2 of 2, the clock stopped before the opponent's bolt lands, the empty
 *                  island to teleport to in the caption; Esc must stay in the tutorial
 *   tutorial-free.png  (docs/SPEC-tutorial-split.md §1.1) part one's step 3 of 3, the free fight: all six islands, no name in
 *                  the caption
 *   lobby-static.png  /?bg=0 (fails if the fight runs)
 *   wizard.png / lobby-weapons.png  /wizard and a clip of its weapon column; wizard-demo.png /wizard?demo with the hat tray open
 *   settings.png   /settings
 *   demo.png       (SPEC-demo-workbench; SPEC-demo-sandbox: the dev server's sandbox room, SANDBOX=1) /demo?bot=thunder: Auto off,
 *                  two status lines, the bot's thunder ULT on you
 *   desktop-only.png (v2.34.1) 390×844 with touch emulation (hover: none, pointer: coarse): the 需要鍵盤
 *                  notice over the mounted lobby; 我有鍵盤，繼續 must close it
 *   friends-sheet.png (v2.19) the lobby's friends panel
 *   room-host.png / room-guest.png  a private room: created by this page, joined by link from a second
 *                  browser context; the host switches to FFA, adds a bot, picks the fire bot and a custom
 *                  list (2- and 12-letter words, ignored pieces) — START must become available
 *   room-words.png (v2.23) the host's settings card with 7000 單 L2–3 picked (Tier 2–5 when the server has
 *                  no 7000 words; logged), captured once the exact word count is back
 * Then it opens /?auto=1 (no splash, no background fight; auto-joins a duel vs a bot). Everything after
 * the lobby is phase-driven (read from the client's debug handle):
 *   countdown.png  ~0.6 s after the 3-2-1 starts
 *   play-1.png     ~3 s into 'playing' (autopilot running)
 *   play-ultmiss.png right after: the autopilot submits the enemy island in CAPS with rage
 *                  not full (v2.8) and captures ~120 ms later (red capsule frame, red
 *                  RAGE NOT FULL hint, letter shards)
 *   (v2.9 typing check, no capture: a teleport + three letters typed at once → the letters
 *                  are still in the buffer after landing; a word + Space typed during the
 *                  channel is sent on landing → a second teleport follows. Fails the run otherwise.)
 *   play-2.png     ~9 s in: the autopilot types the shortest unique prefix of the enemy
 *                  island → focused (1.3×) capsule + red target line, capsule above my wizard
 *   play-3.png     when the bot has typed ≥ 3 letters of MY island (red dashed line,
 *                  red ring); falls back to a capture after 20 s
 *   play-rename.png same match: the autopilot shoots the bot and captures as soon as the
 *                  island it shot at is renamed (v2.8: at launch; yellow flash, new name already fully shown)
 *   play-frost.png a second match with ?weapon=frost: the autopilot keeps firing frost
 *                  bolts at the bot and captures once the bot carries one frost stack
 *                  (v2.7: that gem pulses, ice-blue frame on its island name);
 *                  falls back to a capture after 60 s
 *   play-wave.png  a third match with ?weapon=fire: the autopilot shoots until its rage is
 *                  full, fires the CAPS ultimate while the bot's shield is cooling down and
 *                  captures ~300 ms after it lands (fire ring spreading, some islands lit,
 *                  some not yet); retries until the match ends / 90 s
 *   play-typo.png  (v2.11) main match: three correct letters of an island with a unique
 *                  3-letter prefix, then a letter no island continues with → that plate
 *                  turns red (red edge, the 4th letter's cell flashing), captured ~90 ms later
 *   play-incoming-empty.png (v2.11) main match: when a bot shot is flying at my island
 *                  with ≥ 0.7 s left, teleport away and capture after landing — the island
 *                  I left is empty and shows the (70 %) incoming ring
 *   play-ultready-frost.png / play-ultready-fire.png / play-ultready-wand.png (v2.11) in the
 *                  frost / fire / a fourth (wand) match: shoot until my rage is full, capture
 *                  ~0.8 s later (weapon-style screen border; ultimate not fired yet)
 *   play-enemy-caps.png (v2.11) wand match, after the ultready capture: keep my rage full
 *                  and trade hits until the bot types my island in CAPS (red edge pulses);
 *                  after 90 s the bot's buffer is set to CAPS client-side as a fallback (logged)
 *   play-capsule-flip.png (v2.9) at the end of each match until captured (plus up to six
 *                  extra matches): the autopilot teleports to an empty island that has
 *                  another island right above it and captures once my typing capsule has
 *                  flipped under my island (pointer up, under the HP / rage bars)
 * The autopilot plays for the human seat (shield when a shot is incoming, otherwise
 * shoot back) through real key events.
 *
 * The dev server this drives should run with MATCH_DB=0 (v2.12: screenshot matches must not
 * land in the match database), e.g. `MATCH_DB=0 npm run dev`.
 *
 * Env: CHROMIUM (default /usr/bin/chromium), URL (default http://localhost:5173),
 *      WEAPON (fire), NICK (Shot), MODE (duel), PORT (9222), SHOT_LANG (v2.33: en | zh-TW → ?lang=,
 *      screenshots/<lang>/; e.g. `SHOT_LANG=zh-TW npm run shot`).
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
/**
 * v2.33: SHOT_LANG=en | zh-TW puts ?lang= on every page this script opens (headless Chromium
 * reports en-US, so the Chinese set needs it) and writes to screenshots/<lang>/. Unset: the
 * browser's own language (English) into screenshots/.
 */
const SHOT_LANG = process.env.SHOT_LANG ?? '';
const withLang = (url) => {
  if (!SHOT_LANG) return url;
  const u = new URL(url);
  u.searchParams.set('lang', SHOT_LANG);
  return u.href;
};
const outDir = join(root, 'screenshots', SHOT_LANG);
const CHROMIUM = process.env.CHROMIUM ?? '/usr/bin/chromium';
const BASE = process.env.URL ?? 'http://localhost:5173';
const PORT = Number(process.env.PORT ?? 9222);
const W = 1280;
const H = 800;
const query = new URLSearchParams({
  auto: '1',
  weapon: process.env.WEAPON ?? 'fire',
  nick: process.env.NICK ?? 'Shot',
  mode: process.env.MODE ?? 'duel',
});
const target = `${BASE}/?${query}`;

/** Phase / clock as the client sees it. */
const READ_PHASE = `(() => {
  const s = window.__tw && window.__tw.state;
  if (!s || !s.room) return null;
  return { phase: s.room.phase, cd: s.room.countdownStartedAt || 0 };
})()`;

/** Island names a prefix may match right now: the current one + the old ones in rename grace (v2.7; v2.11 several). */
const NAMES_JS = `const names = (i, now) => [i.name, ...i.graceNames.filter((g) => now < g.until).map((g) => g.name)];`;

/** Shortest prefix (≥ 2 letters) of the enemy island's name that no other island shares. */
const READ_UNIQUE = `(() => {
  ${NAMES_JS}
  const s = window.__tw && window.__tw.state;
  if (!s || !s.room) return '';
  const now = Date.now();
  const isl = s.room.islands;
  const e = isl.find((i) => i.ownerId && i.ownerId !== s.selfId);
  if (!e) return '';
  for (let n = 2; n <= e.name.length; n++) {
    const p = e.name.slice(0, n);
    if (isl.filter((i) => names(i, now).some((m) => m.startsWith(p))).length === 1) return p;
  }
  return e.name;
})()`;

/** Longest enemy buffer that is a prefix of my island (0 = nobody is typing me). */
const READ_THREAT = `(() => {
  ${NAMES_JS}
  const s = window.__tw && window.__tw.state;
  if (!s || !s.room || s.room.phase !== 'playing') return 0;
  const me = s.self;
  if (!me || !me.alive || me.teleportTo !== null) return 0;
  const mine = names(s.room.islands[me.islandId], Date.now());
  let n = 0;
  for (const p of s.room.players) {
    if (p.id === me.id || !p.alive || !p.input) continue;
    if (mine.some((m) => m.startsWith(p.input.toLowerCase()))) n = Math.max(n, p.input.length);
  }
  return n;
})()`;

/**
 * v2.11 typo: pick an island whose first three letters no other island (or grace name)
 * shares and a 4th letter that continues no island name. Returns { prefix, bad } or null.
 */
const PICK_TYPO = `(() => {
  ${NAMES_JS}
  const s = window.__tw && window.__tw.state;
  if (!s || !s.room) return null;
  const now = Date.now();
  const isl = s.room.islands;
  const all = isl.flatMap((i) => names(i, now));
  for (const i of isl) {
    if (i.name.length < 5 || i.id === (s.self && s.self.islandId)) continue;
    const p = i.name.slice(0, 3);
    if (isl.filter((j) => names(j, now).some((m) => m.startsWith(p))).length !== 1) continue;
    for (const c of 'zqxjkvwy') {
      if (!all.some((m) => m.startsWith(p + c))) return { prefix: p, bad: c, island: i.name };
    }
  }
  return null;
})()`;

/** v2.11: a bot shot flying at my island with ≥ 0.7 s left, and a free island to teleport to. */
const READ_INCOMING = `(() => {
  const s = window.__tw && window.__tw.state;
  if (!s || !s.room || s.room.phase !== 'playing') return null;
  const me = s.self;
  const now = Date.now();
  if (!me || !me.alive || me.teleportTo !== null || now < me.stunnedUntil || now < me.frozenUntil || now < me.teleportLockedUntil) return null;
  const sh = s.room.shots.find((x) => x.to === me.islandId && x.pid !== me.id && x.arriveAt - now >= 700);
  if (!sh) return null;
  const free = s.room.islands.find((i) => !i.ownerId && !(i.vacatedBy && i.vacatedBy !== me.id && now - i.vacatedAt < 1500));
  if (!free) return null;
  // Typed page-side in one burst (CDP key events are slow on a Pi).
  const k = (key) => window.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }));
  for (const ch of free.name + ' ') k(ch);
  return { shotId: sh.id, left: me.islandId, dest: free.id };
})()`;

/** v2.11: an enemy is typing my island in CAPS (≥ 2 letters). */
const READ_ENEMY_CAPS = `(() => {
  ${NAMES_JS}
  const s = window.__tw && window.__tw.state;
  if (!s || !s.room || s.room.phase !== 'playing') return false;
  const me = s.self;
  if (!me || !me.alive || me.teleportTo !== null) return false;
  const mine = names(s.room.islands[me.islandId], Date.now());
  return s.room.players.some((p) => p.id !== me.id && p.alive && p.input.length >= 2 && /^[A-Z]+$/.test(p.input) &&
    mine.some((m) => m.startsWith(p.input.toLowerCase())));
})()`;

/** Reads what the autopilot needs from the client's debug handle (window.__tw, only set with ?auto=1). */
const READ_STATE = `(() => {
  const s = window.__tw && window.__tw.state;
  if (!s || !s.room || s.room.phase !== 'playing') return null;
  const me = s.self;
  if (!me || !me.alive) return null;
  const now = Date.now();
  const isl = s.room.islands;
  const enemy = isl.find((i) => i.ownerId && i.ownerId !== s.selfId);
  return {
    mine: isl[me.islandId].name,
    enemy: enemy ? enemy.name : '',
    empty: isl.filter((i) => !i.ownerId).map((i) => i.name),
    incoming: s.room.shots.some((sh) => sh.to === me.islandId && sh.pid !== me.id),
    shieldReady: now >= me.shieldCdUntil,
    busy: me.teleportTo !== null || now < me.stunnedUntil || now < me.frozenUntil,
  };
})()`;

/** Frost match: the bot's frost stacks, and whether one of my bolts is still flying at it. */
const READ_FROST = `(() => {
  const s = window.__tw && window.__tw.state;
  if (!s || !s.room || s.room.phase !== 'playing') return null;
  const me = s.self;
  if (!me || !me.alive) return null;
  const now = Date.now();
  const enemy = s.room.players.find((p) => p.id !== me.id && p.alive);
  if (!enemy) return null;
  const isl = s.room.islands;
  return {
    stacks: enemy.frostStacks,
    enemyCd: now < enemy.shieldCdUntil,
    enemy: enemy.teleportTo === null ? isl[enemy.islandId].name : '',
    mine: isl[me.islandId].name,
    flying: s.room.shots.some((sh) => sh.pid === me.id),
    incoming: s.room.shots.some((sh) => sh.to === me.islandId && sh.pid !== me.id),
    shieldReady: now >= me.shieldCdUntil,
    busy: me.teleportTo !== null || now < me.stunnedUntil || now < me.frozenUntil,
  };
})()`;

/** Fire match: what the wave autopilot needs (rage, the bot's shield cooldown). */
const READ_FIGHT = `(() => {
  const s = window.__tw && window.__tw.state;
  if (!s || !s.room || s.room.phase !== 'playing') return null;
  const me = s.self;
  if (!me || !me.alive) return null;
  const now = Date.now();
  const enemy = s.room.players.find((p) => p.id !== me.id && p.alive);
  if (!enemy) return null;
  const isl = s.room.islands;
  return {
    rage: me.rage,
    enemyShielded: now < enemy.shieldUntil,
    enemyCd: now < enemy.shieldCdUntil,
    enemy: enemy.teleportTo === null ? isl[enemy.islandId].name : '',
    mine: isl[me.islandId].name,
    flying: s.room.shots.some((sh) => sh.pid === me.id),
    incoming: s.room.shots.some((sh) => sh.to === me.islandId && sh.pid !== me.id),
    shieldReady: now >= me.shieldCdUntil,
    busy: me.teleportTo !== null || now < me.stunnedUntil || now < me.frozenUntil,
  };
})()`;

/**
 * Page-side fx hook (subscribes to state 'fx' events): window.__rn = performance.now() when the
 * island my shot just left for is renamed (v2.8: renames happen at launch); window.__wave = performance.now() when a
 * multi-island (fire-ultimate) scorch arrives.
 */
const HOOK_FX = `(() => {
  const s = window.__tw && window.__tw.state;
  if (!s || s.__hooked) return !!s;
  s.__hooked = true;
  window.__rn = 0; window.__wave = 0; window.__shotIsl = -1; window.__shotAt = 0; window.__ultArrive = 0;
  // v2.17: fx go through the typed emitter (state.on('fx', …)); there is no onFx any more.
  s.on('fx', (e) => {
    const t = performance.now();
    if (e.kind === 'launch' && e.pid === s.selfId) { window.__shotIsl = e.to; window.__shotAt = t; }
    if (e.kind === 'rename' && e.islandId === window.__shotIsl && t - window.__shotAt < 100) window.__rn = t;
    if (e.kind === 'scorch' && e.items.length > 1 && e.pid === s.selfId) window.__wave = t;
    if (e.kind === 'launch' && e.ult && e.pid === s.selfId) {
      const sh = s.room.shots.find((x) => x.pid === s.selfId && x.ult);
      if (sh) window.__ultArrive = sh.arriveAt;
    }
  });
  return true;
})()`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * v2.19: a second, independent page (its own browser context: cookies and localStorage of its
 * own — a friend on another computer) driven over its own DevTools socket.
 */
async function openSecondPage(port, url) {
  const ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const bws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((res, rej) => ((bws.onopen = res), (bws.onerror = () => rej(new Error('CDP browser socket failed')))));
  let bseq = 0;
  const bpending = new Map();
  bws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data));
    if (m.id && bpending.has(m.id)) {
      const { res, rej } = bpending.get(m.id);
      bpending.delete(m.id);
      m.error ? rej(new Error(m.error.message)) : res(m.result);
    }
  };
  const bsend = (method, params = {}) =>
    new Promise((res, rej) => {
      const id = ++bseq;
      bpending.set(id, { res, rej });
      bws.send(JSON.stringify({ id, method, params }));
    });
  const { browserContextId } = await bsend('Target.createBrowserContext', { disposeOnDetach: false });
  const { targetId } = await bsend('Target.createTarget', { url: 'about:blank', browserContextId });
  const ws = new WebSocket(`ws://127.0.0.1:${port}/devtools/page/${targetId}`);
  await new Promise((res, rej) => ((ws.onopen = res), (ws.onerror = () => rej(new Error('CDP page socket failed')))));
  let seq = 0;
  const pending = new Map();
  const listeners = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data));
    if (m.id && pending.has(m.id)) {
      const { res, rej } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? rej(new Error(m.error.message)) : res(m.result);
    } else if (m.method && listeners.has(m.method)) for (const fn of listeners.get(m.method).splice(0)) fn(m.params);
  };
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const id = ++seq;
      pending.set(id, { res, rej });
      ws.send(JSON.stringify({ id, method, params }));
    });
  await send('Page.enable');
  await send('Runtime.enable');
  const page = {
    send,
    evalJs: async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true }))?.result?.value,
    async navigate(u) {
      const loaded = new Promise((r) => listeners.set('Page.loadEventFired', [...(listeners.get('Page.loadEventFired') ?? []), r]));
      await send('Page.navigate', { url: withLang(u) });
      await Promise.race([loaded, sleep(30_000)]);
    },
    async capture(path) {
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(path, Buffer.from(data, 'base64'));
      console.log(path);
    },
    async close() {
      try {
        await bsend('Target.closeTarget', { targetId });
        await bsend('Target.disposeBrowserContext', { browserContextId });
      } catch {}
      ws.close();
      bws.close();
    },
  };
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await page.navigate(url);
  return page;
}

async function main() {
  mkdirSync(outDir, { recursive: true });
  try {
    const res = await fetch(BASE);
    if (!res.ok) throw new Error(String(res.status));
  } catch (e) {
    console.error(`client not reachable at ${BASE} — start it with \`npm run dev\` first (${e.message})`);
    process.exit(1);
  }

  const profile = mkdtempSync(join(tmpdir(), 'tw-shot-'));
  const chrome = spawn(
    CHROMIUM,
    [
      '--headless=new',
      `--remote-debugging-port=${PORT}`,
      `--window-size=${W},${H}`,
      '--no-sandbox',
      '--disable-gpu',
      '--enable-unsafe-swiftshader', // v2.34.2: software WebGL (the automatic fallback is deprecated; without it Pixi drops to Canvas2D and draws the islands white)
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-scrollbars',
      '--mute-audio',
      `--user-data-dir=${profile}`,
      'about:blank',
    ],
    // v2.34.5: no DISPLAY — over ssh -X it makes swiftshader try X (xcb_connect fails), and Pixi falls back to Canvas2D.
    { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, DISPLAY: '' } },
  );
  let chromeErr = '';
  chrome.stderr.on('data', (d) => (chromeErr += d));
  const cleanup = () => {
    try {
      chrome.kill('SIGTERM');
    } catch {}
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {}
  };

  try {
    // Find the page target.
    let wsUrl = '';
    for (let i = 0; i < 100 && !wsUrl; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
        wsUrl = list.find((t) => t.type === 'page')?.webSocketDebuggerUrl ?? '';
      } catch {}
      if (!wsUrl) await sleep(200);
    }
    if (!wsUrl) throw new Error(`chromium did not expose CDP on :${PORT}\n${chromeErr.slice(-2000)}`);

    const ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = () => rej(new Error('CDP websocket failed'));
    });
    let seq = 0;
    const pending = new Map();
    const listeners = new Map();
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && pending.has(m.id)) {
        const { res, rej } = pending.get(m.id);
        pending.delete(m.id);
        m.error ? rej(new Error(m.error.message)) : res(m.result);
      } else if (m.method && listeners.has(m.method)) {
        for (const fn of listeners.get(m.method)) fn(m.params);
      }
    };
    // Every DevTools call gets a timeout: a crashed renderer used to hang the script forever.
    const SEND_TIMEOUT_MS = 30_000;
    const send = (method, params = {}) =>
      new Promise((res, rej) => {
        const id = ++seq;
        const timer = setTimeout(() => {
          if (!pending.has(id)) return;
          pending.delete(id);
          rej(new Error(`CDP ${method} timed out after ${SEND_TIMEOUT_MS} ms${chromeErr ? `\n${chromeErr.slice(-1000)}` : ''}`));
        }, SEND_TIMEOUT_MS);
        pending.set(id, {
          res: (v) => (clearTimeout(timer), res(v)),
          rej: (e) => (clearTimeout(timer), rej(e)),
        });
        ws.send(JSON.stringify({ id, method, params }));
      });
    const once = (method) =>
      new Promise((res) => {
        const arr = listeners.get(method) ?? [];
        arr.push(res);
        listeners.set(method, arr);
      });

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
    const evalJs = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true }))?.result?.value;
    const navigate = async (url) => {
      const loaded = once('Page.loadEventFired');
      await send('Page.navigate', { url: withLang(url) });
      await Promise.race([loaded, sleep(30_000)]);
      console.log(`loaded ${withLang(url)}`);
    };
    let t0 = Date.now();
    const capture = async (file) => {
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      const path = join(outDir, file);
      writeFileSync(path, Buffer.from(data, 'base64'));
      console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s  ${path}`);
    };

    // ---- splash font check (v2.9; v2.22.2 Nunito): 100 / 400 / 1500 ms after navigating, Nunito must be
    // loading (font-display: block keeps the title invisible meanwhile) or loaded — never failed (a fallback font).
    {
      const loaded = once('Page.loadEventFired');
      const committed = once('Page.frameNavigated');
      await send('Page.navigate', { url: withLang(`${BASE}/`) });
      // t = 0 when the new document commits (the earliest moment it can paint).
      await Promise.race([committed, sleep(10_000)]);
      const nav0 = Date.now();
      const FONT_STATE = `(() => {
        const logo = document.querySelector('#splash .logo');
        const face = [...document.fonts].find((f) => f.family.replace(/["']/g, '') === 'Nunito');
        return { nunito: face ? face.status : 'missing', logoImg: logo ? !!logo.querySelector('img') : false };
      })()`;
      for (const at of [100, 400, 1500]) {
        await sleep(Math.max(0, nav0 + at - Date.now()));
        const late = Date.now() - nav0;
        for (let r = 0; ; r++) {
          try {
            await capture(`splash-${at}ms.png`);
            break;
          } catch (e) {
            if (r >= 20) throw e;
            await sleep(15);
          }
        }
        const fs = await evalJs(FONT_STATE).catch(() => null);
        const ok = !fs || fs.nunito === 'loading' || fs.nunito === 'loaded';
        console.log(`splash-${at}ms (taken at ${late} ms): ${JSON.stringify(fs)} → ${ok ? 'ok (blank or Nunito)' : 'FALLBACK FONT VISIBLE'}`);
        if (!ok) throw new Error(`splash font Nunito is ${fs.nunito} at ${at} ms`);
      }
      await Promise.race([loaded, sleep(30_000)]);
    }

    // ---- splash (first visit, no ?auto): music must start downloading before any click.
    // The lobby track is streamed by an <audio> element (docs/SPEC-lobby-music.md §2.6): its request is not in the
    // page's resource timing, so it is watched on the network.
    const music = [];
    await send('Network.enable');
    listeners.set('Network.requestWillBeSent', [...(listeners.get('Network.requestWillBeSent') ?? []), (p) => /assets\/music\/(lobby|ruins)\.(ogg|m4a)/.test(p.request.url) && music.push(p.request.url.split('/').pop())]);
    await navigate(`${BASE}/`);
    await sleep(1200);
    const splashUp = await evalJs(`(() => { const el = document.getElementById('splash'); return !!el && !el.hidden; })()`);
    if (!splashUp) throw new Error('splash overlay is not shown on a plain visit');
    if (!music.length) throw new Error('the lobby music (assets/music/ruins.* or lobby.*) has not started downloading before the first click');
    console.log(`before click: lobby music requested ${JSON.stringify(music)}`);
    await capture('splash.png');
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: W / 2, y: H / 2, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: W / 2, y: H / 2, button: 'left', clickCount: 1 });
    await sleep(600);
    const after = await evalJs(`(() => ({ splashHidden: document.getElementById('splash').hidden, focus: document.activeElement && document.activeElement.id }))()`);
    if (!after || !after.splashHidden) throw new Error('splash did not close after a click');
    console.log(`after click: ${JSON.stringify(after)}`);

    // ---- v2.18.5 pages: lobby (background fight / static), tutorial, /wizard, /settings; v2.34.1 the 需要鍵盤 notice.
    {
      const viewport = (w, h) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
      const click = async (x, y) => {
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
      };
      /** Open the lobby and close its splash with one click (the splash greets every load of /). */
      const openLobby = async (url, w, h) => {
        await navigate(url);
        await sleep(900);
        if (await evalJs(`!document.getElementById('splash').hidden`)) await click(w / 2, h / 2);
        await sleep(700);
      };
      const clickSel = (sel) => evalJs(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
      const rect = (sel) =>
        evalJs(`(() => { const r = document.querySelector(${JSON.stringify(sel)})?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null; })()`);
      const noHScroll = async (name) => {
        const o = await evalJs(`({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })`);
        if (o.sw > o.cw) throw new Error(`${name}: page scrolls sideways (${o.sw} > ${o.cw})`);
      };

      await viewport(1440, 900);
      await evalJs(`localStorage.removeItem('tw.bg')`);
      // lobby.png: the background fight has been going for ~3 s (bolts in the air, names changing).
      await openLobby(`${BASE}/`, 1440, 900);
      await sleep(2600);
      if (!(await evalJs(`!!document.querySelector('#lobby.live')`))) throw new Error('lobby: the background fight is not running');
      await noHScroll('lobby');
      await capture('lobby.png');
      // v2.34 tutorial.png / tutorial-next.png: the first START of a new account (this fresh profile;
      // with MATCH_DB=0 there are no accounts, so every START until one is finished in the tab) goes to /tutorial, straight
      // onto step 1 (docs/SPEC-first-match-path.md: no intro cards). docs/SPEC-newcomer-path.md: no Skip at any step, the
      // stuck hint after 5 s; play it to the end with real keys (docs/SPEC-tutorial-trim.md: no next-name step — teleport
      // leads to the shield step, its data-step still 4; Esc stays in the tutorial) — it leaves to / with the `wand` reward
      // queued, no results screen.
      await clickSel('#play');
      const tutStep = async (n) => {
        for (let t = 0; t < 15_000; t += 200) {
          if ((await evalJs(`document.getElementById('tutorialStep')?.dataset.step ?? ''`)) === String(n)) return;
          await sleep(200);
        }
        throw new Error(`tutorial: step ${n} never came`);
      };
      const tutType = async () => {
        const w = await evalJs(`document.querySelector('#tutorialCaption [data-name]')?.textContent ?? ''`);
        for (const ch of w) {
          await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch });
          await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
        }
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', text: ' ' });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space' });
      };
      await tutStep(1);
      if ((await evalJs('location.pathname')) !== '/tutorial') throw new Error('tutorial: the first START did not open /tutorial');
      await sleep(900);
      if (await evalJs(`!!document.getElementById('tutorialSkip')`)) throw new Error('tutorial: a Skip button in the forced tutorial');
      // docs/SPEC-tutorial-split.md §1.5: the cue on the opponent's plate (a pulsing frame and a label over him)
      if (!(await evalJs(`!!document.querySelector('[data-cue="attack"]')`))) throw new Error('tutorial: step 1 has no cue on the opponent');
      await capture('tutorial.png');
      // §1.1: nothing typed for 5 s → the stuck hint (STUCK_HINT_MS)
      for (let t = 0; t < 8000 && !(await evalJs(`!!document.getElementById('tutorialStuck')`)); t += 250) await sleep(250);
      if (!(await evalJs(`!!document.getElementById('tutorialStuck')`))) throw new Error('tutorial: no stuck hint after 5 s on step 1');
      await tutType();
      await tutStep(2);
      await tutType();
      // docs/SPEC-tutorial-split.md: step 2 of 2 — the bolt first; the empty island's name comes when the clock stops
      if (!(await evalJs(`/2.{1,4}3/.test(document.getElementById('tutorialStep')?.textContent ?? '')`))) throw new Error('tutorial: step 2 should read 2 of 3 (part one)');
      for (let t = 0; t < 15_000 && !(await evalJs(`!!document.querySelector('#tutorialCaption [data-name]')`)); t += 200) await sleep(200);
      await capture('tutorial-next.png');
      if (await evalJs(`!!document.getElementById('tutorialSkip')`)) throw new Error('tutorial: a Skip button in the forced tutorial');
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await sleep(400);
      if ((await evalJs('location.pathname')) !== '/tutorial') throw new Error('tutorial: Esc left the tutorial');
      await tutType();
      // docs/SPEC-tutorial-split.md §1.1: step 3 of 3, the free fight (all six islands, no name to type in particular). The
      // opponent's island name is not on the page, so the script stops here (the other steps are covered by
      // packages/client/test/tutorialSplit.test.ts) and goes on to the next page.
      await tutStep(3);
      if (!(await evalJs(`/3.*3/.test(document.getElementById('tutorialStep')?.textContent ?? '')`))) throw new Error('tutorial: the free fight should read 3 of 3');
      if (await evalJs(`!!document.querySelector('#tutorialCaption [data-name]')`)) throw new Error('tutorial: the free fight names no island');
      await sleep(900); // the last three islands rise in (400 ms)
      await capture('tutorial-free.png');
      // lobby-static.png: ?bg=0 — only the sea (and its drifting islands).
      await openLobby(`${BASE}/?bg=0`, 1440, 900);
      if (await evalJs(`!!document.querySelector('#lobby.live')`)) throw new Error('lobby ?bg=0: the background fight is running');
      await capture('lobby-static.png');
      // wizard.png + lobby-weapons.png (the staff cards of /wizard; the lobby has no weapon cards since v2.18.5).
      await navigate(`${BASE}/wizard`);
      await sleep(900);
      await noHScroll('wizard');
      await capture('wizard.png');
      // wizard-demo.png (docs/SPEC-shop-wizard-redo.md §4): every item owned, the hat tab open
      await navigate(`${BASE}/wizard?demo`);
      await sleep(900);
      await evalJs(`document.querySelector('[data-tab="hat"]')?.click()`);
      await sleep(300);
      await capture('wizard-demo.png');
      await navigate(`${BASE}/wizard`);
      await sleep(900);
      const wr = await rect('#weapons');
      if (wr) {
        const { data } = await send('Page.captureScreenshot', { format: 'png', clip: { ...wr, scale: 1 } });
        writeFileSync(join(outDir, 'lobby-weapons.png'), Buffer.from(data, 'base64'));
        console.log(`${join(outDir, 'lobby-weapons.png')} (the /wizard staff cards)`);
      }
      // settings.png
      await navigate(`${BASE}/settings`);
      await sleep(700);
      await capture('settings.png');
      // demo.png (docs/SPEC-demo-workbench.md §1.6; docs/SPEC-demo-sandbox.md: a sandbox room on the dev server, which `npm run dev`
      // starts with SANDBOX=1): /demo?bot=thunder — Auto off, the status block's two lines, then the bot's thunder ULT on you,
      // captured in its spotlight just before the strike.
      await navigate(`${BASE}/demo?bot=thunder`);
      await sleep(1500);
      if (await evalJs(`document.body.textContent.includes('Sandbox is off')`)) throw new Error('demo: the dev server runs without SANDBOX=1');
      const dm = await evalJs(`({ auto: document.getElementById('demoAuto')?.textContent ?? '', lines: document.getElementById('demoStatus')?.children.length ?? 0, bot: document.getElementById('demoStatus')?.children[1]?.textContent ?? '' })`);
      if (!/off/.test(dm.auto) || dm.lines !== 2 || !/thunder/.test(dm.bot)) throw new Error(`demo: Auto off, two status lines and a thunder bot expected (${JSON.stringify(dm)})`);
      await clickSel('#demoBotUlt');
      await sleep(1500); // the bot's ultimate is sent at once; the spotlight closes in for 2 s
      await capture('demo.png');
      // desktop-only.png (v2.34.1): a touch-primary phone gets the 需要鍵盤 notice over the mounted lobby; 繼續 closes it.
      await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'hover', value: 'none' }, { name: 'pointer', value: 'coarse' }] });
      await navigate(`${BASE}/`);
      await sleep(1200);
      if (!(await evalJs(`!!document.getElementById('desktopOnly') && !!document.getElementById('lobby')`))) throw new Error('desktop-only: no notice over the lobby on a touch device');
      await capture('desktop-only.png');
      await clickSel('#desktopOk');
      await sleep(200);
      if (await evalJs(`!!document.getElementById('desktopOnly')`)) throw new Error('desktop-only: 我有鍵盤，繼續 did not close the notice');
      await send('Emulation.setEmulatedMedia', { features: [] });
      await send('Emulation.setTouchEmulationEnabled', { enabled: false });
      await viewport(W, H);

      // ---- v2.19: the lobby's friends panel, a private room seen by its host and by a friend (a second
      // browser context) (v2.24: the practice panel and its results are gone with /practice).
      {
        const waitFor = async (expr, what, ms = 15_000) => {
          for (let t = 0; t < ms; t += 200) {
            if (await evalJs(expr)) return;
            await sleep(200);
          }
          throw new Error(`rooms: ${what}`);
        };
        const typeInto = (sel, text) =>
          evalJs(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false;
            const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set; set.call(el, ${JSON.stringify(text)});
            el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
        const pickSel = (sel, value) =>
          evalJs(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.value = ${JSON.stringify(String(value))};
            el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        const WORDS = 'ox, ax, be, apple banana cherry date elder fig grape hazel iris juniper kiwi lemon mango nectarine olive papaya quince raspberry strawberries tangerine umbrella violet walnut xylophone yam zucchini, 123, hello-world';
        await viewport(1440, 900);
        await evalJs(`localStorage.setItem('tw.nick', 'Wen'), localStorage.removeItem('tw.practice')`);
        await openLobby(`${BASE}/?bg=0`, 1440, 900);
        await clickSel('#friends');
        await sleep(300);
        await capture('friends-sheet.png');
        // host: create a room → /room/CODE
        await clickSel('#friends');
        await sleep(200);
        await clickSel('#roomModes');
        await clickSel('#mode-custom'); // docs/SPEC-lobby-mode-panel.md: 建立房間 is inside the 自訂 card
        await clickSel('#createRoom');
        await waitFor(`location.pathname.startsWith('/room/') && !!document.getElementById('roomCode')`, 'createRoom did not open /room/CODE');
        const code = await evalJs(`document.getElementById('roomCode').textContent`);
        console.log(`room ${code}`);
        // a friend opens the link in another browser
        const guest = await openSecondPage(PORT, `${BASE}/room/${code.toLowerCase()}`);
        try {
          for (let t = 0; t < 15_000 && !(await guest.evalJs(`!!document.getElementById('roomCode')`)); t += 200) await sleep(200);
          if (!(await guest.evalJs(`location.pathname === '/room/${code}' && !!document.getElementById('waitHost')`))) throw new Error(`rooms: the friend did not get into the room by link (${await guest.evalJs('location.pathname + " | " + document.body.innerText.slice(0, 300)')})`);
          await waitFor(`document.querySelectorAll('.rm-slot:not(.empty)').length === 2`, 'the host does not see the friend');
          // host: FFA, a bot, a custom list with 2- and 12-letter words, bot weapon fire
          await evalJs(`document.querySelectorAll('input[name=rmode]')[1].click()`);
          await waitFor(`!!document.getElementById('addBot')`, 'no + bot in FFA');
          await clickSel('#addBot');
          await waitFor(`document.querySelectorAll('.rm-slot.bot').length === 1`, 'bot not added');
          await clickSel('[data-botweapon="fire"]');
          await pickSel('#roomWordList', 'custom');
          await sleep(200);
          await typeInto('#roomWords', WORDS);
          await sleep(900);
          await waitFor(`!document.getElementById('startRoom').disabled`, 'START stays off with a valid FFA room');
          await capture('room-host.png');
          for (let t = 0; t < 5000 && !(await guest.evalJs(`!!document.getElementById('roomWords')`)); t += 200) await sleep(200);
          await guest.capture(join(outDir, 'room-guest.png'));
        } finally {
          await guest.close();
        }
        // room-words.png (v2.23): the host picks 7000 單 L2–3 (or Tier 2–5 without the 7000 words).
        {
          const v7000 = await evalJs(`!!document.querySelector('#roomWordList option[value=v7000]')`);
          if (!v7000) console.log('room-words: the server has no 7000 words — Tier 2–5 instead');
          await pickSel('#roomWordList', v7000 ? 'v7000' : 'tier');
          await sleep(300);
          const [from, to] = v7000 ? ['#roomLevelFrom', '#roomLevelTo'] : ['#roomTierFrom', '#roomTierTo'];
          await pickSel(to, v7000 ? 3 : 5);
          await sleep(300);
          await pickSel(from, 2);
          // v2.33: zh '12,345 字' / en '12,345 words'
          await waitFor(`(document.getElementById('roomWordCount')?.textContent ?? '≤').trim().match(/^[0-9,]+ (字|words)$/) !== null`, 'room-words: no exact word count');
          console.log(`room-words: ${await evalJs(`document.getElementById('roomWordCount').textContent`)}`);
          await capture('room-words.png');
        }
        await viewport(W, H);
      }
      if (process.env.PAGES_ONLY === '1') {
        ws.close();
        return;
      }
    }

    // ---- the match (?auto=1 skips the splash)
    await navigate(target);
    t0 = Date.now();

    const key = async (ch) => {
      if (ch === ' ') {
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', text: ' ' });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space' });
        return;
      }
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
    };
    const typeWord = async (w) => {
      for (const ch of w) await key(ch);
      await key(' ');
    };
    const pilotStep = async () => {
      const st = await evalJs(READ_STATE);
      if (st && !st.busy) {
        if (st.incoming && st.shieldReady) await typeWord(st.mine);
        // Shoot back only sometimes so the match lasts long enough for play-3.
        else if (st.enemy && Math.random() < 0.3) await typeWord(st.enemy);
      }
    };
    const pilot = async (until) => {
      while (Date.now() < until) {
        await pilotStep();
        await sleep(Math.min(450, Math.max(0, until - Date.now())));
      }
    };
    /**
     * v2.9 capsule avoidance: teleport to empty islands that have another island right
     * above them (best candidates first) until the scene flips my capsule under my island,
     * then capture play-capsule-flip.png. Returns true once captured.
     */
    const FLIP_CANDIDATES = `(() => {
      const s = window.__tw && window.__tw.state;
      if (!s || !s.room || s.room.phase !== 'playing') return [];
      const isl = s.room.islands;
      const out = [];
      for (const i of isl) {
        if (i.ownerId) continue;
        let best = Infinity;
        for (const j of isl) {
          if (j === i) continue;
          const dy = i.y - j.y;
          if (dy > 0 && dy < 300 && Math.abs(i.x - j.x) < 200) best = Math.min(best, dy + Math.abs(i.x - j.x));
        }
        if (best < Infinity) out.push({ name: i.name, id: i.id, score: best });
      }
      return out.sort((a, b) => a.score - b.score);
    })()`;
    const flipShot = async () => {
      const tried = new Set();
      for (let k = 0; k < 8; k++) {
        const ph = await evalJs(READ_PHASE);
        if (!ph || ph.phase !== 'playing') return false;
        if (await evalJs('window.__tw.scene.capsuleFlipped')) {
          await sleep(250);
          await capture('play-capsule-flip.png');
          console.log('play-capsule-flip: my capsule is flipped under my island');
          return true;
        }
        const cands = (await evalJs(FLIP_CANDIDATES)).filter((c) => !tried.has(c.id));
        if (!cands.length) {
          console.log('play-capsule-flip: no empty island with another island above it in this layout');
          return false;
        }
        const st = await evalJs(READ_STATE);
        if (!st || st.busy) {
          await sleep(150);
          continue;
        }
        tried.add(cands[0].id);
        await typeWord(cands[0].name);
        await sleep(700);
      }
      return false;
    };

    /**
     * v2.11: fight (shield incoming shots, shoot back with normal shots) until my rage is
     * full, then capture `file` ~0.8 s later (flash / shake over, border steady).
     */
    const ultReadyShot = async (file, timeoutMs) => {
      const endAt = Date.now() + timeoutMs;
      while (Date.now() < endAt) {
        const st = await evalJs(READ_FIGHT);
        if (!st) {
          const ph = await evalJs(READ_PHASE);
          if (!ph || ph.phase !== 'playing') break;
          await sleep(100);
          continue;
        }
        if (st.rage >= 100) {
          await sleep(800);
          await capture(file);
          console.log(`${file}: rage full`);
          return true;
        }
        if (!st.busy) {
          if (st.incoming && st.shieldReady) await typeWord(st.mine);
          else if (st.enemy && !st.flying) await typeWord(st.enemy);
        }
        await sleep(60);
      }
      console.log(`${file}: rage never filled; no capture`);
      return false;
    };

    const waitFor = async (pred, timeoutMs) => {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end) {
        if (pred(await evalJs(READ_PHASE))) return true;
        await sleep(50);
      }
      return false;
    };

    await sleep(Math.max(0, t0 + 500 - Date.now()));

    // Countdown: wait for the 3-2-1 to start (after the ready handshake), catch the "3".
    if (!(await waitFor((p) => p && p.phase === 'countdown' && p.cd > 0, 30_000))) throw new Error('countdown never started');
    await sleep(600);
    await capture('countdown.png');

    if (!(await waitFor((p) => p && p.phase === 'playing', 15_000))) throw new Error('match never started');
    const playAt = Date.now();
    await pilot(playAt + 3000);
    await capture('play-1.png');

    // CAPS with rage not full (v2.8): the submit is cleared with a RAGE NOT FULL hint (no stun since SPEC-caps-lock-hud).
    {
      let done = false;
      for (let k = 0; k < 40 && !done; k++) {
        const st = await evalJs(READ_FIGHT);
        if (st && !st.busy && st.enemy && st.rage < 100) {
          for (const ch of st.enemy.toUpperCase()) await key(ch);
          const fb0 = Date.now();
          await key(' ');
          await sleep(Math.max(0, fb0 + 120 - Date.now()));
          await capture('play-ultmiss.png');
          console.log(`play-ultmiss: CAPS "${st.enemy.toUpperCase()}" submitted with rage ${Math.round(st.rage)}`);
          done = true;
        } else await sleep(100);
      }
      if (!done) console.log('play-ultmiss: no moment with rage below full; skipped');
    }

    // v2.9 typing during a teleport channel: submit a teleport, type three letters right away;
    // after landing they must still be in the buffer. Then a word + Space typed during the
    // channel must be sent on landing (a second teleport follows on its own).
    {
      let checked = false;
      for (let k = 0; k < 60 && !checked; k++) {
        const st = await evalJs(READ_STATE);
        if (!st || st.busy || st.empty.length < 2) {
          await sleep(100);
          continue;
        }
        const from = await evalJs('window.__tw.state.self.islandId');
        await typeWord(st.empty[0]);
        for (const ch of 'abc') await key(ch);
        const landEnd = Date.now() + 2000;
        while (Date.now() < landEnd) {
          const me = await evalJs('(() => { const m = window.__tw.state.self; return m && { tp: m.teleportTo, isl: m.islandId }; })()');
          if (me && me.tp === null && me.isl !== from) break;
          await sleep(20);
        }
        await sleep(80);
        const len = await evalJs('window.__tw.input.buffer.length');
        console.log(`typing check: buffer after landing = ${JSON.stringify(await evalJs('window.__tw.input.buffer'))} (length ${len}) → ${len === 3 ? 'ok' : 'FAILED'}`);
        if (len !== 3) throw new Error('letters typed during the teleport channel were lost');
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
        // Queued submit: teleport, then the next empty island + Space during the channel.
        // Typed in one page-side burst (CDP key events are ~30 ms apart on a Pi, slower than the
        // 300 ms channel): a + Space, then b + Space while the teleport to a is channeling.
        // Islands are picked in the page at that instant (free, not intent-locked); the bot can
        // still interfere, so up to three attempts.
        let qOk = false;
        for (let attempt = 0; attempt < 3 && !qOk; attempt++) {
          await sleep(300);
          const r = await evalJs(`(() => {
            const s = window.__tw.state;
            const me = s.self;
            const now = Date.now();
            if (!me || !me.alive || me.teleportTo !== null || now < me.stunnedUntil) return null;
            const free = s.room.islands.filter((i) => !i.ownerId && i.id !== me.islandId &&
              !(i.vacatedBy && i.vacatedBy !== me.id && now - i.vacatedAt < 1500));
            if (free.length < 2) return null;
            const [a, b] = free;
            const k = (key) => window.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }));
            for (const ch of a.name + ' ' + b.name + ' ') k(ch);
            return { a: a.name, b: b.name, bId: b.id, queued: window.__tw.input.pending };
          })()`);
          if (!r) continue;
          const end2 = Date.now() + 2500;
          let isl = -1;
          while (Date.now() < end2) {
            isl = await evalJs('(() => { const m = window.__tw.state.self; return m && m.teleportTo === null ? m.islandId : -1; })()');
            if (isl === r.bId) break;
            await sleep(30);
          }
          qOk = r.queued && isl === r.bId;
          console.log(`queued submit check (${r.a} → ${r.b}): queued during channel = ${r.queued}, ended on the second island = ${isl === r.bId} → ${qOk ? 'ok' : 'retry'}`);
        }
        if (!qOk) throw new Error('a submit typed during the teleport channel was not sent on landing');
        checked = true;
      }
      if (!checked) console.log('typing check: never found a free moment with two empty islands; skipped');
    }

    // Unique prefix of the enemy island: focused capsule + red line from me to it.
    await pilot(playAt + 8200);
    const prefix = String((await evalJs(READ_UNIQUE)) ?? '');
    for (const ch of prefix) {
      await key(ch);
      await sleep(110);
    }
    await sleep(250);
    await capture('play-2.png');
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });

    // Being targeted: wait until the bot has typed ≥ 3 letters of my island, keep playing meanwhile.
    const end = Date.now() + 20_000;
    let lastPilot = 0;
    let found = false;
    while (Date.now() < end) {
      if (Number(await evalJs(READ_THREAT)) >= 3) {
        found = true;
        break;
      }
      if (Date.now() - lastPilot > 900) {
        lastPilot = Date.now();
        await pilotStep();
      }
      await sleep(40);
    }
    if (!found) console.log('play-3: the bot never typed my island; capturing anyway');
    await capture('play-3.png');

    // v2.11 typo: three right letters, then a wrong one → that island's plate turns red.
    {
      let done = false;
      for (let k = 0; k < 40 && !done; k++) {
        const st = await evalJs(READ_STATE);
        const pick = st && !st.busy ? await evalJs(PICK_TYPO) : null;
        if (!pick) {
          await sleep(150);
          continue;
        }
        for (const ch of pick.prefix) await key(ch);
        const t1 = Date.now();
        await key(pick.bad);
        await sleep(Math.max(0, t1 + 90 - Date.now()));
        await capture('play-typo.png');
        console.log(`play-typo: typed "${pick.prefix}" + "${pick.bad}" (island ${pick.island})`);
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
        done = true;
      }
      if (!done) console.log('play-typo: no free moment / island to typo on; skipped');
    }

    // v2.11 incoming marker on an empty island: dodge a slow bot shot by teleporting, then
    // capture the island I left while the shot is still flying at it.
    {
      const incEnd = Date.now() + 60_000;
      let got = false;
      while (Date.now() < incEnd && !got) {
        const r = await evalJs(READ_INCOMING);
        if (!r) {
          const ph = await evalJs(READ_PHASE);
          if (!ph || ph.phase !== 'playing') break;
          if (Math.random() < 0.08) await pilotStep();
          await sleep(40);
          continue;
        }
        const until = Date.now() + 1500;
        let ok = null;
        while (Date.now() < until) {
          ok = await evalJs(`(() => { const s = window.__tw.state; const me = s.self; if (!me || me.teleportTo !== null || me.islandId !== ${r.dest}) return null;
            const sh = s.room.shots.find((x) => x.id === ${r.shotId}); const isl = s.room.islands[${r.left}];
            return sh && !isl.ownerId ? Math.round(sh.arriveAt - Date.now()) : -1; })()`);
          if (ok !== null) break;
          await sleep(20);
        }
        if (ok !== null && ok > 60) {
          await sleep(Math.min(150, ok - 60));
          await capture('play-incoming-empty.png');
          console.log(`play-incoming-empty: left island ${r.left}, the shot lands there ${ok} ms after landing`);
          got = true;
        } else console.log(`play-incoming-empty: attempt failed (${ok}); retrying`);
      }
      if (!got) console.log('play-incoming-empty: no slow enough shot to dodge; no capture');
    }

    // Rename: shoot the bot, capture the moment the island I hit gets its new name.
    await evalJs(HOOK_FX);
    await evalJs('window.__rn = 0; window.__shotIsl = -1');
    const rnEnd = Date.now() + 30_000;
    let rnAge = -1;
    let lastShot = 0;
    while (Date.now() < rnEnd) {
      const age = await evalJs('window.__rn ? performance.now() - window.__rn : -1');
      if (age >= 0 && age <= 100) {
        rnAge = age;
        break;
      }
      // Seen too late (the page was busy): wait for the next hit.
      if (age > 100) await evalJs('window.__rn = 0');
      const st = await evalJs(READ_FIGHT);
      if (!st) {
        await sleep(100);
        continue;
      }
      if (!st.busy && Date.now() - lastShot > 300) {
        if (st.incoming && st.shieldReady) await typeWord(st.mine);
        else if (st.enemy && !st.flying) {
          lastShot = Date.now();
          await typeWord(st.enemy);
        }
      }
      // While my shot flies, poll only the hook so the landing is seen right away.
      if (st.flying || Date.now() - lastShot < 300) await sleep(10);
    }
    if (rnAge < 0) console.log('play-rename: no shot + rename seen; capturing anyway');
    // Past the 60 ms hit-stop, still well inside the 150 ms flash.
    else await sleep(Math.max(0, 80 - rnAge));
    await capture('play-rename.png');
    if (rnAge >= 0) console.log(`play-rename: rename arrived ${Math.round(rnAge)} ms before the capture call`);
    let flipDone = await flipShot();

    // ---- frost match: land two frost bolts on the bot, then capture its two pulsing gems.
    const frostQuery = new URLSearchParams(query);
    frostQuery.set('weapon', 'frost');
    await navigate(`${BASE}/?${frostQuery}`);
    if (!(await waitFor((p) => p && p.phase === 'playing', 45_000))) throw new Error('frost match never started');
    const frostEnd = Date.now() + 60_000;
    let gotOne = false;
    while (Date.now() < frostEnd) {
      const st = await evalJs(READ_FROST);
      if (st && st.stacks === 1) {
        gotOne = true;
        break;
      }
      if (st && !st.busy) {
        if (st.incoming && st.shieldReady && Math.random() < 0.5) await typeWord(st.mine);
        else if (st.enemy && !st.flying) await typeWord(st.enemy);
      }
      await sleep(60);
    }
    if (!gotOne) console.log('play-frost: the bot never got a frost stack; capturing anyway');
    else console.log(`play-frost: bot at 1 frost stack; its shield ${(await evalJs(READ_FROST))?.enemyCd ? 'is cooling down (ring filling)' : 'is ready'}`);
    // Let the gem flash / tint and the island's rename flash (the hit renamed it) settle.
    await sleep(650);
    await capture('play-frost.png');
    await ultReadyShot('play-ultready-frost.png', 60_000);
    if (!flipDone) flipDone = await flipShot();

    // ---- fire match: build rage, fire the CAPS ultimate, capture the scorch ring ~300 ms after it lands.
    const fireQuery = new URLSearchParams(query);
    fireQuery.set('weapon', 'fire');
    await navigate(`${BASE}/?${fireQuery}`);
    if (!(await waitFor((p) => p && p.phase === 'playing', 45_000))) throw new Error('fire match never started');
    await evalJs(HOOK_FX);
    const waveEnd = Date.now() + 90_000;
    let waveAge = -1;
    let ults = 0;
    let fireReady = false;
    while (Date.now() < waveEnd) {
      // My ultimate is in the air: capture ~300 ms after it lands (server clock = this
      // machine's clock in dev), then check it really started a scorch wave (not blocked).
      const arrive = Number(await evalJs('window.__ultArrive || 0'));
      if (arrive > 0) {
        await evalJs('window.__ultArrive = 0');
        await sleep(Math.max(0, arrive + 300 - Date.now()));
        await capture('play-wave.png');
        const age = await evalJs('window.__wave ? performance.now() - window.__wave : -1');
        if (age >= 0) {
          waveAge = arrive;
          break;
        }
        console.log('play-wave: the ultimate made no scorch wave (blocked); trying again');
        continue;
      }
      const ph = await evalJs(READ_PHASE);
      if (!ph || ph.phase === 'ended') {
        console.log(`play-wave: match over (${JSON.stringify(ph)}, ${JSON.stringify(await evalJs('(() => { const s = window.__tw.state; return s.room && s.room.players.map((p) => [p.nick, p.hp, p.alive]); })()'))})`);
        break;
      }
      const st = await evalJs(READ_FIGHT);
      if (st && st.rage >= 100 && !fireReady) {
        // v2.11: the fire ultimate-ready border, before the ultimate goes out.
        fireReady = true;
        await sleep(800);
        await capture('play-ultready-fire.png');
        console.log('play-ultready-fire.png: rage full');
        continue;
      }
      if (st && !st.busy) {
        if (st.incoming && st.shieldReady) await typeWord(st.mine);
        else if (st.enemy && st.rage >= 100 && !st.enemyShielded && st.enemyCd && !st.flying) {
          ults++;
          await typeWord(st.enemy.toUpperCase());
        } else if (st.enemy && st.rage < 100 && !st.flying) await typeWord(st.enemy);
      }
      await sleep(60);
    }
    if (waveAge >= 0) {
      console.log(`play-wave: captured at landing + 300 ms (server clock), the ultimate started a scorch wave (${ults} ult(s) fired)`);
    } else {
      console.log(`play-wave: no scorch wave seen (${ults} ult(s) fired, all blocked or match over); no capture`);
    }
    if (!fireReady) console.log('play-ultready-fire: rage never filled in the fire match; no capture');
    if (!flipDone) flipDone = await flipShot();

    // ---- wand match (v2.11): ultimate-ready border, then the bot typing my island in CAPS.
    const wandQuery = new URLSearchParams(query);
    wandQuery.set('weapon', 'wand');
    await navigate(`${BASE}/?${wandQuery}`);
    if (!(await waitFor((p) => p && p.phase === 'playing', 45_000))) throw new Error('wand match never started');
    await ultReadyShot('play-ultready-wand.png', 90_000);
    {
      // Hold my full rage (never type CAPS), trade normal shots so the bot fills its rage.
      const capsEnd = Date.now() + 90_000;
      let got = false;
      let lastStep = 0;
      while (Date.now() < capsEnd) {
        if (await evalJs(READ_ENEMY_CAPS)) {
          await sleep(120);
          await capture('play-enemy-caps.png');
          console.log('play-enemy-caps: the bot is typing my island in CAPS');
          got = true;
          break;
        }
        const ph = await evalJs(READ_PHASE);
        if (!ph || ph.phase !== 'playing') break;
        if (Date.now() - lastStep > 700) {
          lastStep = Date.now();
          const st = await evalJs(READ_FIGHT);
          // No shields: the bot's hits give it rage too.
          if (st && !st.busy && st.enemy && !st.flying && Math.random() < 0.5) await typeWord(st.enemy);
        }
        await sleep(30);
      }
      if (!got) {
        // Fallback: show the warning by setting the bot's mirrored buffer client-side.
        const ok = await evalJs(`(() => { const s = window.__tw.state; const me = s.self; if (!s.room || !me || !me.alive) return false;
          const bot = s.room.players.find((p) => p.id !== me.id && p.alive); if (!bot) return false;
          bot.input = s.room.islands[me.islandId].name.slice(0, 3).toUpperCase(); return true; })()`);
        if (ok) {
          await sleep(200);
          await capture('play-enemy-caps.png');
          console.log('play-enemy-caps: FALLBACK — bot buffer set to CAPS client-side (no real CAPS seen in 90 s)');
        } else console.log('play-enemy-caps: no capture (match over)');
      }
    }
    if (!flipDone) flipDone = await flipShot();
    // Only about one layout in three has an island stacked above another: new matches until one does.
    for (let m = 0; m < 6 && !flipDone; m++) {
      await navigate(target);
      if (!(await waitFor((p) => p && p.phase === 'playing', 45_000))) break;
      flipDone = await flipShot();
    }
    if (!flipDone) console.log('play-capsule-flip: no layout put my capsule under my island; no capture');
    ws.close();
  } finally {
    cleanup();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
