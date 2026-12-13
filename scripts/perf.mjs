#!/usr/bin/env node
/**
 * docs/SPEC-frontend-perf.md §2.8: what one match costs the page's main thread, per frame. Not in CI.
 * Drives headless Chromium over CDP like scripts/loadprobe.mjs:
 *   1. open /?auto=1&weapon=WEAPON (a bot fills the other seat) and wait for 'playing';
 *   2. SHOOT=1: an autopilot types the enemy's island every 400 ms (an ultimate when rage is full); SHOOT_FOR=n stops it
 *      after n s (vines grown, then idle);
 *   3. wrap the page's counters in place: GL calls, canvas text calls, Graphics clears (and where from), Text
 *      re-rasterisations, ms in the scene / Pixi render / each subsystem;
 *   4. count for SECS s, then print the counters, a scene census (visible nodes by class) and a one-line summary.
 * Software WebGL (no GPU): compare ms and counts per frame between runs, not fps.
 *
 * Usage: `MATCH_DB=0 BOT_WEAPON=vine npm run dev`, then `WEAPON=vine SHOOT=1 SHOOT_FOR=12 SECS=10 npm run perf`.
 * Run one at a time: two `?auto=1` pages are matched with each other instead of with bots.
 *
 * Env: CHROMIUM (default /usr/bin/chromium; Playwright's build:
 * CHROMIUM=~/.cache/ms-playwright/chromium-1148/chrome-linux/chrome), URL (default http://localhost:5173), PORT (CDP,
 * default 9333), WEAPON (wand), SHOOT (1; 0 = nobody types), SHOOT_FOR (0 = all along), SECS (12), SITES=1 (also
 * record where each Graphics clear and visibility flip comes from: a stack trace each, so the ms are inflated).
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROMIUM = process.env.CHROMIUM ?? '/usr/bin/chromium';
const BASE = process.env.URL ?? 'http://localhost:5173';
const PORT = Number(process.env.PORT ?? 9333);
const WEAPON = process.env.WEAPON ?? 'wand';
const SECS = Number(process.env.SECS ?? 12);
const SHOOT = process.env.SHOOT !== '0';
const SHOOT_FOR = Number(process.env.SHOOT_FOR ?? 0);
const SITES = process.env.SITES === '1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const AUTOPILOT = `(() => {
  if (window.__ap) return 'already';
  window.__ap = setInterval(() => {
    const s = window.__tw && window.__tw.state;
    if (!s || !s.room || s.room.phase !== 'playing') return;
    const me = s.self; if (!me || !me.alive) return;
    const now = Date.now();
    if (me.teleportTo !== null || now < me.stunnedUntil || now < me.frozenUntil) return;
    if (s.room.shots.some((sh) => sh.pid === me.id)) return;
    const enemy = s.room.players.find((p) => p.id !== me.id && p.alive);
    if (!enemy || enemy.teleportTo !== null) return;
    let name = s.room.islands[enemy.islandId].name;
    if (me.rage >= 100) name = name.toUpperCase();
    const k = (key) => window.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }));
    for (const ch of name + ' ') k(ch);
  }, 400);
  return 'ok';
})()`;
const PHASE = `(() => { const s = window.__tw && window.__tw.state; return s && s.room ? s.room.phase : 'none'; })()`;
const INFO = `(() => { const s = window.__tw && window.__tw.state; if (!s || !s.room) return null;
  return { vines: s.room.islands.map((i) => (i.vines ?? []).reduce((a, v) => a + v.layers, 0)), hp: s.room.players.map((p) => p.hp),
    fps: Math.round(window.__tw.scene?.app?.ticker?.FPS ?? -1), hz: Math.round((window.__tw.pacing?.().hz ?? -1) * 10) / 10, n: window.__tw.pacing?.().n ?? -1, weapons: s.room.players.map((p) => p.weapon) }; })()`;

const INSTALL = `(() => { const SITES = ${SITES};
  const tw = window.__tw; const scene = tw.scene; const app = scene.app; const gl = app.renderer.gl;
  const C = window.__cnt = { frames: 0, sceneMs: 0, renderMs: 0, maxFrameMs: 0, gl: {}, canvas: {}, gfxClear: 0, textSet: 0, textChanged: 0 };
  C.t0 = performance.now();
  for (const m of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'texImage2D', 'texSubImage2D', 'bufferData', 'bufferSubData', 'useProgram', 'bindTexture', 'bindFramebuffer', 'uniform1f', 'uniformMatrix3fv', 'uniform1i', 'uniform4fv']) {
    const o = gl[m]; if (!o) continue; C.gl[m] = 0;
    gl[m] = function () { C.gl[m]++; return o.apply(this, arguments); };
  }
  for (const m of ['measureText', 'fillText', 'strokeText', 'getImageData', 'drawImage', 'putImageData']) {
    const o = CanvasRenderingContext2D.prototype[m]; C.canvas[m] = 0;
    CanvasRenderingContext2D.prototype[m] = function () { C.canvas[m]++; return o.apply(this, arguments); };
  }
  // find prototypes from live instances
  const seen = new Set(); let gfxProto = null, ctxProto = null, textProto = null;
  const walk = (n) => { if (!n || seen.has(n)) return; seen.add(n);
    const name = n.constructor && n.constructor.name;
    if (name === 'Graphics' && !gfxProto) { gfxProto = Object.getPrototypeOf(n); ctxProto = Object.getPrototypeOf(n.context); }
    if ((name === 'Text' || name === 'BitmapText') && !textProto) textProto = Object.getPrototypeOf(n);
    for (const c of n.children ?? []) walk(c); };
  walk(app.stage);
  C.clearSites = {}; C.sub = {}; C.visSites = {}; C.rebuilds = 0; C.smallRebuilds = 0;
  const siteOf = () => { if (!SITES) return 'SITES=1 to see where'; const st = (new Error().stack || '').split(String.fromCharCode(10)).slice(3, 8); return (st.find((l) => /\\/src\\//.test(l)) || st[0] || '?').replace(/^.*\\/src\\//, 'src/').replace(/\\?[^:]*:/, ':'); };
  if (ctxProto) { const o = ctxProto.clear; ctxProto.clear = function () { C.gfxClear++; const site = siteOf();
    C.clearSites[site] = (C.clearSites[site] ?? 0) + 1; return o.apply(this, arguments); }; }
  // Pixi rebuilds a render group's whole instruction list (every renderable's addRenderable) when its structure changed:
  // a visibility flip, a child added / removed, or a batchable Graphics redrawn. Count the rebuilds and who flips visibility.
  const rgs = app.renderer.renderGroup; const bi = rgs._buildInstructions; rgs._buildInstructions = function (g) { if (g && g.root === app.stage) C.rebuilds++; else C.smallRebuilds++; return bi.apply(this, arguments); };
  // The other rebuild trigger: a pipe's validateRenderable saying the object no longer fits its batch (a Graphics redrawn,
  // a sprite given a texture from a source its batch does not hold).
  C.revalidate = {}; C.revalidateWho = {}; for (const [name, pipe] of Object.entries(app.renderer.renderPipes ?? {})) { const f = pipe && pipe.validateRenderable; if (typeof f !== 'function') continue;
    pipe.validateRenderable = function (o) { const r = f.apply(this, arguments); if (r) { C.revalidate[name] = (C.revalidate[name] ?? 0) + 1;
      if (SITES) { const chain = []; let n = o; while (n && chain.length < 4) { chain.push(n.constructor.name); n = n.parent; } const k = name + ': ' + chain.join('<'); C.revalidateWho[k] = (C.revalidateWho[k] ?? 0) + 1; } } return r; }; }
  let cp = Object.getPrototypeOf(app.stage); while (cp && !Object.getOwnPropertyDescriptor(cp, 'visible')) cp = Object.getPrototypeOf(cp);
  const vd = cp && Object.getOwnPropertyDescriptor(cp, 'visible');
  if (vd && vd.set) Object.defineProperty(cp, 'visible', { get: vd.get, set(v) { if (!!v !== vd.get.call(this) && this.parentRenderGroup) { const site = siteOf(); C.visSites[site] = (C.visSites[site] ?? 0) + 1; } vd.set.call(this, v); }, configurable: true });
  // per-subsystem ms: scene fields with update(), and GameScene's own private steps
  const timeIt = (obj, key, label) => { const f = obj[key]; if (typeof f !== 'function') return; C.sub[label] = 0;
    obj[key] = function () { const t = performance.now(); const r = f.apply(this, arguments); C.sub[label] += performance.now() - t; return r; }; };
  for (const k of Object.keys(scene)) { const v = scene[k]; if (v && typeof v === 'object' && typeof v.update === 'function') timeIt(v, 'update', k + '.update'); }
  for (const k of ['updateIslands', 'updatePlayers', 'drawLines', 'updateSelf', 'avoidBubbles', 'drawSpotlight', 'drawReadyRing', 'updateWaves', 'syncRoom', 'spawn']) timeIt(scene, k, 'scene.' + k);
  for (const v of scene.players?.values?.() ?? []) timeIt(v, 'update', 'PlayerView.update');
  for (const v of scene.islands?.values?.() ?? []) timeIt(v, 'update', 'IslandView.update');
  timeIt(app.renderer.renderPipes?.batch ?? {}, 'execute', 'batch.execute');
  // every prototype method of a few hot classes (inclusive ms/frame)
  const wrapProto = (inst, label) => { if (!inst) return; const proto = Object.getPrototypeOf(inst);
    for (const k of Object.getOwnPropertyNames(proto)) { const d = Object.getOwnPropertyDescriptor(proto, k); if (k === 'constructor' || !d || typeof d.value !== 'function') continue;
      const f = d.value; C.sub[label + '#' + k] = 0; proto[k] = function () { const t = performance.now(); const r = f.apply(this, arguments); C.sub[label + '#' + k] += performance.now() - t; return r; }; } };
  const pv = [...(scene.players?.values?.() ?? [])][0]; wrapProto(pv, 'PlayerView'); wrapProto(pv && pv.rig, 'WizardRig');
  wrapProto([...(scene.islands?.values?.() ?? [])][0], 'IslandView'); wrapProto(scene.vines, 'Vines');
  for (const sys of ['graphicsContext', 'batch', 'texture', 'renderTarget', 'globalUniforms', 'encoder', 'geometry', 'shader', 'state']) { const o = app.renderer[sys]; if (!o) continue; wrapProto(o, 'pixi.' + sys); }
  C.textWho = {}; const tp = app.renderer.renderPipes?.text; if (tp) { const o = tp._updateGpuText; tp._updateGpuText = function (t) {
    const chain = []; let n = t; while (n && chain.length < 4) { chain.push(n.constructor.name + (n.label && !/^\d|Text|Container|Sprite/.test(n.label) ? '[' + n.label + ']' : '')); n = n.parent; }
    const key = chain.join('<') + ' "' + String(t.text).slice(0, 14) + '"'; C.textWho[key] = (C.textWho[key] ?? 0) + 1; return o.apply(this, arguments); }; }
  wrapProto(app.renderer.renderPipes?.graphics, 'pipe.graphics'); wrapProto(app.renderer.renderPipes?.sprite, 'pipe.sprite'); wrapProto(app.renderer.renderPipes?.text, 'pipe.text');
  if (textProto) { const d = Object.getOwnPropertyDescriptor(textProto, 'text'); if (d && d.set) {
    Object.defineProperty(textProto, 'text', { get: d.get, set(v) { C.textSet++; if (String(v) !== String(d.get.call(this))) C.textChanged++; return d.set.call(this, v); }, configurable: true }); } }
  // time scene.render and renderer.render
  const sr = scene.render; scene.render = function () { const t = performance.now(); const r = sr.apply(this, arguments); C.sceneMs += performance.now() - t; return r; };
  const rr = app.renderer.render; app.renderer.render = function () { const t = performance.now(); const r = rr.apply(this, arguments); const d = performance.now() - t; C.renderMs += d; C.frames++; return r; };
  // whole ticker frame
  let last = 0; app.ticker.add(() => { const t = performance.now(); if (last) C.maxFrameMs = Math.max(C.maxFrameMs, t - last); last = t; });
  return { gfxProto: !!gfxProto, textProto: !!textProto };
})()`;

const CENSUS = `(() => {
  const app = window.__tw.scene.app; const by = {}; const seen = new Set(); let total = 0, vis = 0, filters = 0, masks = 0, gfx = 0, gfxVis = 0, text = 0, textVis = 0;
  const deep = {};
  const walk = (n, shown) => { if (!n || seen.has(n)) return; seen.add(n); total++;
    const s = shown && n.visible && n.renderable !== false && n.alpha > 0; if (s) vis++;
    const name = n.constructor.name; by[name] = (by[name] ?? 0) + (s ? 1 : 0);
    if (n.filters && n.filters.length) filters++; if (n.mask) masks++;
    if (name === 'Graphics') { gfx++; if (s) gfxVis++; } if (name === 'Text' || name === 'BitmapText') { text++; if (s) textVis++; }
    if (n.label && s && (n.children?.length ?? 0) > 30) deep[n.label] = n.children.length;
    for (const c of n.children ?? []) walk(c, s); };
  walk(app.stage, true);
  // name the big containers from the scene's own fields
  const sc = window.__tw.scene; const fields = {};
  for (const k of Object.keys(sc)) { const v = sc[k]; if (v && v.children && v.visible !== undefined) { const cnt = (x) => { let c = 0; const w = (m) => { if (!m.visible || m.alpha <= 0) return; c++; for (const ch of m.children ?? []) w(ch); }; w(x); return c; }; fields[k] = cnt(v); } }
  return { total, vis, filters, masks, gfx, gfxVis, text, textVis, by, fields };
})()`;

const READ = `(() => { const C = window.__cnt; const secs = (performance.now() - C.t0) / 1000; const f = C.frames || 1;
  const per = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, +(v / f).toFixed(2)]));
  return { secs: +secs.toFixed(1), frames: C.frames, fps: +(C.frames / secs).toFixed(1), sceneMsPerFrame: +(C.sceneMs / f).toFixed(2), renderMsPerFrame: +(C.renderMs / f).toFixed(2), maxFrameMs: +C.maxFrameMs.toFixed(0),
    jsMsPerSec: +((C.sceneMs + C.renderMs) / secs).toFixed(0), glPerFrame: per(C.gl), canvasPerFrame: per(C.canvas), gfxClearPerFrame: +(C.gfxClear / f).toFixed(1), rebuildsPerFrame: +(C.rebuilds / f).toFixed(2), smallRebuildsPerFrame: +(C.smallRebuilds / f).toFixed(2), textSetPerFrame: +(C.textSet / f).toFixed(1), textChangedPerFrame: +(C.textChanged / f).toFixed(2),
    textWhoPerFrame: Object.fromEntries(Object.entries(C.textWho).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => [k, +(v / f).toFixed(2)])),
    rebuildByPipePerFrame: Object.fromEntries(Object.entries(C.revalidate).map(([k, v]) => [k, +(v / f).toFixed(2)])),
    rebuildByWhoPerFrame: Object.fromEntries(Object.entries(C.revalidateWho).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => [k, +(v / f).toFixed(2)])),
    visFlipsPerFrame: +(Object.values(C.visSites).reduce((a, b) => a + b, 0) / f).toFixed(2),
    visFlipSitesPerFrame: Object.fromEntries(Object.entries(C.visSites).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, v]) => [k, +(v / f).toFixed(2)])),
    clearSitesPerFrame: Object.fromEntries(Object.entries(C.clearSites).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, +(v / f).toFixed(2)])),
    subMsPerFrame: Object.fromEntries(Object.entries(C.sub).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, +(v / f).toFixed(3)])) }; })()`;

async function main() {
  const profile = mkdtempSync(join(tmpdir(), 'tw-inst-'));
  const chrome = spawn(CHROMIUM, ['--headless=new', `--remote-debugging-port=${PORT}`, '--window-size=1280,800', '--no-sandbox', '--disable-gpu',
    '--enable-unsafe-swiftshader', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--mute-audio', `--user-data-dir=${profile}`, 'about:blank'],
    { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, DISPLAY: '' } });
  let err = ''; chrome.stderr.on('data', (d) => (err += d));
  const cleanup = () => { try { chrome.kill('SIGTERM'); } catch {} try { rmSync(profile, { recursive: true, force: true }); } catch {} };
  try {
    let wsUrl = '';
    for (let i = 0; i < 100 && !wsUrl; i++) { try { const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); wsUrl = list.find((t) => t.type === 'page')?.webSocketDebuggerUrl ?? ''; } catch {} if (!wsUrl) await sleep(200); }
    if (!wsUrl) throw new Error('no CDP\n' + err.slice(-2000));
    const ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws failed')); });
    let seq = 0; const pending = new Map();
    ws.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); } };
    const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
    const evalJs = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails)); return r.result?.value; };
    await send('Page.enable'); await send('Runtime.enable');
    await send('Page.navigate', { url: `${BASE}/?auto=1&weapon=${WEAPON}&nick=Prof` });
    for (let i = 0; i < 300; i++) { if ((await evalJs(PHASE)) === 'playing') break; await sleep(200); }
    console.log(`== ${WEAPON} shoot=${SHOOT} ==`);
    console.log('phase:', await evalJs(PHASE), 'autopilot:', SHOOT ? await evalJs(AUTOPILOT) : 'off');
    if (SHOOT_FOR) { await sleep(SHOOT_FOR * 1000); await evalJs('clearInterval(window.__ap)'); console.log('autopilot stopped after', SHOOT_FOR, 's'); }
    await sleep(2500);
    await send('Performance.enable');
    const m0 = metrics(await send('Performance.getMetrics')); const c0 = cpu(chrome.pid);
    console.log('install:', JSON.stringify(await evalJs(INSTALL)));
    console.log('before:', JSON.stringify(await evalJs(INFO)));
    await sleep(SECS * 1000);
    const m1 = metrics(await send('Performance.getMetrics')); const c1 = cpu(chrome.pid);
    console.log('after:', JSON.stringify(await evalJs(INFO)), 'phase:', await evalJs(PHASE));
    const wall = m1.Timestamp - m0.Timestamp;
    console.log('mainThread:', JSON.stringify(Object.fromEntries(['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration'].map((k) => [k + '%', +((100 * (m1[k] - m0[k])) / wall).toFixed(1)]))), 'wall', wall.toFixed(1));
    console.log('procCpu%:', JSON.stringify(Object.fromEntries(Object.keys(c1).map((k) => [k, +((100 * (c1[k] - (c0[k] ?? 0))) / wall).toFixed(1)]))));
    const r = await evalJs(READ);
    const c = await evalJs(CENSUS);
    console.log('counters:', JSON.stringify(r, null, 1));
    console.log('census:', JSON.stringify(c, null, 1));
    console.log(`summary: scene ${r.sceneMsPerFrame} ms, render ${r.renderMsPerFrame} ms, gfxClear/frame ${r.gfxClearPerFrame}, rebuilds/frame ${r.rebuildsPerFrame}, draws/frame ${r.glPerFrame.drawElements ?? 0}, fillText/frame ${r.canvasPerFrame.fillText ?? 0}, visible nodes ${c.vis}, visibility flips/frame ${r.visFlipsPerFrame}`);
  } finally { cleanup(); }
}
function metrics(r) { return Object.fromEntries(r.metrics.map((m) => [m.name, m.value])); }
/** CPU seconds (utime+stime) per chromium process type under the root pid. */
function cpu(root) {
  const hz = 100; const out = {}; const kids = new Map();
  for (const d of readdirSync('/proc')) { if (!/^\d+$/.test(d)) continue; try { const ppid = Number(readFileSync(`/proc/${d}/stat`, 'utf8').split(') ')[1].split(' ')[1]); kids.set(ppid, [...(kids.get(ppid) ?? []), Number(d)]); } catch {} }
  const walk = (pid) => { for (const k of kids.get(pid) ?? []) { try { const cmd = readFileSync(`/proc/${k}/cmdline`, 'utf8'); const type = /--type=([a-z-]+)/.exec(cmd)?.[1] ?? 'other';
    const f = readFileSync(`/proc/${k}/stat`, 'utf8').split(') ')[1].split(' '); const secs = (Number(f[11]) + Number(f[12])) / hz; out[type] = (out[type] ?? 0) + secs; } catch {} walk(k); } };
  try { const f = readFileSync(`/proc/${root}/stat`, 'utf8').split(') ')[1].split(' '); out.browser = (Number(f[11]) + Number(f[12])) / hz; } catch {}
  walk(root); return out;
}
main().catch((e) => { console.error(e); process.exit(1); });
