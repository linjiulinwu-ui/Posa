// tools/harness.mjs — reusable headless-Chrome CDP driver for pose-figure QA.
//
// CLI (screenshot):
//   node tools/harness.mjs shot --url <file:///...> --out shots/x.png \
//        [--width 1440] [--height 900] [--dpr 1] [--wait 900] \
//        [--actions '<json array>'] [--timeout 90000]
//
// CLI (eval):
//   node tools/harness.mjs --eval '<expr>' [--url <file:///...>] [--wait 900]
//
// Module API:
//   import { launchSession, decodePng, imageStats } from './harness.mjs';
//   const s = await launchSession({ width, height, dpr });
//   await s.navigate(url);
//   await s.click('.btn'); await s.drag([x,y],[x2,y2],12); await s.wheel(x,y,dy);
//   const v = await s.evaluate('window.__FIGURE__.ready');
//   const png = await s.screenshotBuffer();
//   s.consoleErrors, s.exceptions, s.logs, s.networkFailures
//   await s.close();
//
// Actions (JSON array) supported by CLI:
//   {"type":"wait","ms":500}
//   {"type":"click","selector":".btn"}          (also {"x":..,"y":..})
//   {"type":"drag","from":[x,y],"to":[x,y],"steps":12}
//   {"type":"wheel","x":..,"y":..,"dy":..,"dx":0}
//   {"type":"key","key":"s"}
//   {"type":"eval","expr":"..."}
//   {"type":"move","x":..,"y":..}
//
// Uses only Node built-ins (fetch/WebSocket/child_process/zlib). No npm deps.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import zlib from 'node:zlib';

export const CHROME = process.env.CHROME_BIN || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Chrome lifecycle
// ---------------------------------------------------------------------------

function isPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)));
  });
}

async function findFreePort(start, end) {
  for (let p = start; p <= end; p++) {
    if (await isPortFree(p)) return p;
  }
  throw new Error(`no free debugging port in ${start}-${end}`);
}

async function fetchJsonWithRetry(url, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url, { method: 'GET' });
      if (r.ok) return await r.json();
      lastErr = new Error(`HTTP ${r.status}`);
    } catch (err) {
      lastErr = err;
    }
    await sleep(150);
  }
  throw new Error(`${what} not reachable within ${timeoutMs}ms (${lastErr && lastErr.message})`);
}

function killTree(pid) {
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true });
    } else {
      try { process.kill(-pid, 'SIGKILL'); } catch { process.kill(pid, 'SIGKILL'); }
    }
  } catch { /* ignore */ }
}

async function removeDirWithRetry(dir, attempts = 12) {
  for (let i = 0; i < attempts; i++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return true;
    } catch {
      await sleep(250);
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// CDP transport
// ---------------------------------------------------------------------------

function makeRpc(ws, { defaultTimeoutMs = 30000 } = {}) {
  let seq = 0;
  const pending = new Map();
  const handlerFns = new Set();

  const onMessage = (e) => {
    let msg;
    try { msg = JSON.parse(typeof e.data === 'string' ? e.data : String(e.data)); } catch { return; }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message || JSON.stringify(msg.error)}`));
      else p.resolve(msg.result);
    } else if (msg.method) {
      for (const fn of handlerFns) { try { fn(msg); } catch { /* ignore handler errors */ } }
    }
  };
  ws.addEventListener('message', onMessage);

  const onClose = () => {
    for (const [, p] of pending) {
      clearTimeout(p.timer);
      p.reject(new Error(`CDP socket closed while waiting for ${p.method}`));
    }
    pending.clear();
  };
  ws.addEventListener('close', onClose);
  ws.addEventListener('error', onClose);

  function send(method, params = {}, timeoutMs = defaultTimeoutMs) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method}: CDP timeout after ${timeoutMs}ms`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, method, timer });
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        pending.delete(id);
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  return {
    send,
    onEvent(fn) { handlerFns.add(fn); return () => handlerFns.delete(fn); },
  };
}

function serializeArg(a) {
  if (!a || typeof a !== 'object') return String(a);
  if (a.type === 'undefined') return 'undefined';
  if (a.value !== undefined) return typeof a.value === 'string' ? a.value : JSON.stringify(a.value);
  if (a.unserializableValue) return a.unserializableValue;
  if (a.description) return a.description;
  return `<${a.type}>`;
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

export async function launchSession(opts = {}) {
  const cfg = {
    width: 1440,
    height: 900,
    dpr: 1,
    waitAfterLoad: 900,
    launchTimeoutMs: 25000,
    portStart: 9401,
    portEnd: 9461,
    ...opts,
  };
  const t0 = Date.now();
  const port = await findFreePort(cfg.portStart, cfg.portEnd);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pose-qa-profile-'));
  const chromeArgs = [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-default-apps',
    '--disable-sync',
    '--disable-background-networking',
    '--mute-audio',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    `--window-size=${cfg.width},${cfg.height}`,
    'about:blank',
  ];

  let chrome;
  try {
    chrome = spawn(CHROME, chromeArgs, { stdio: 'ignore', windowsHide: true });
  } catch (err) {
    throw new Error(`failed to launch Chrome at ${CHROME}: ${err.message}`);
  }

  let chromeExit = null;
  const chromeExited = new Promise((resolve) => {
    chrome.once('exit', (code, signal) => { chromeExit = { code, signal }; resolve(); });
    chrome.once('error', (err) => { chromeExit = { error: err.message }; resolve(); });
  });

  const session = {
    cfg,
    port,
    profile,
    pid: chrome.pid,
    launchedAt: t0,
    url: null,
    consoleMessages: [],
    exceptions: [],
    logEntries: [],
    networkFailures: [],
    httpErrors: [],
    actionResults: [],
    evalResults: [],
    _closed: false,
    get consoleErrors() { return this.consoleMessages.filter((m) => m.type === 'error'); },
    get consoleWarnings() { return this.consoleMessages.filter((m) => m.type === 'warning'); },
    get hasHardErrors() { return this.consoleErrors.length > 0 || this.exceptions.length > 0; },
  };

  try {
    await fetchJsonWithRetry(`http://127.0.0.1:${port}/json/version`, cfg.launchTimeoutMs, 'Chrome DevTools endpoint');

    const newTargetRes = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' });
    if (!newTargetRes.ok) throw new Error(`/json/new failed: HTTP ${newTargetRes.status}`);
    const target = await newTargetRes.json();
    if (!target.webSocketDebuggerUrl) throw new Error('/json/new returned no webSocketDebuggerUrl');

    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP WebSocket open timeout')), 10000);
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      ws.addEventListener('error', (e) => { clearTimeout(timer); reject(new Error(`CDP WebSocket error: ${e.message || 'unknown'}`)); }, { once: true });
    });

    const rpc = makeRpc(ws);
    session.ws = ws;
    session.send = rpc.send;
    session._rpc = rpc;

    // ---- event collection -------------------------------------------------
    const onEvent = (msg) => {
      const p = msg.params;
      switch (msg.method) {
        case 'Runtime.consoleAPICalled': {
          const text = (p.args || []).map(serializeArg).join(' ');
          const entry = {
            type: p.type,
            text: text.slice(0, 4000),
            args: (p.args || []).map((a) => ({ type: a.type, value: a.value, description: a.description ? String(a.description).slice(0, 2000) : undefined })),
            at: Date.now(),
            url: session.url,
          };
          session.consoleMessages.push(entry);
          if (p.type === 'error') session.lastErrorAt = Date.now();
          break;
        }
        case 'Runtime.exceptionThrown': {
          const d = p.exceptionDetails || {};
          const desc = d.exception && (d.exception.description || d.exception.value);
          session.exceptions.push({
            text: d.text || 'exception',
            description: desc ? String(desc).slice(0, 4000) : undefined,
            url: d.url || session.url,
            lineNumber: d.lineNumber,
            columnNumber: d.columnNumber,
            at: Date.now(),
            stack: d.stackTrace ? (d.stackTrace.callFrames || []).slice(0, 8).map((f) => `${f.functionName || '<anon>'} @ ${f.url || '?'}:${f.lineNumber}:${f.columnNumber}`) : undefined,
          });
          break;
        }
        case 'Log.entryAdded': {
          const e = p.entry || {};
          session.logEntries.push({
            level: e.level,
            source: e.source,
            text: (e.text || '').slice(0, 4000),
            url: e.url || session.url,
            lineNumber: e.lineNumber,
            at: Date.now(),
          });
          break;
        }
        case 'Network.requestWillBeSent': {
          if (!session._reqUrls) session._reqUrls = new Map();
          session._reqUrls.set(p.requestId, p.request && p.request.url);
          break;
        }
        case 'Network.responseReceived': {
          const resp = p.response || {};
          if (resp.status >= 400) {
            session.httpErrors.push({
              status: resp.status,
              url: resp.url,
              mimeType: resp.mimeType,
              at: Date.now(),
            });
          }
          break;
        }
        case 'Network.loadingFailed': {
          session.networkFailures.push({
            requestId: p.requestId,
            errorText: p.errorText,
            canceled: p.canceled,
            type: p.type,
            url: (session._reqUrls && session._reqUrls.get(p.requestId)) || session.url,
            at: Date.now(),
          });
          break;
        }
        default:
          break;
      }
    };
    rpc.onEvent(onEvent);

    await session.send('Page.enable');
    await session.send('Runtime.enable');
    await session.send('Log.enable');
    await session.send('Network.enable', { maxPostDataSize: 0 });
    await session.send('Emulation.setDeviceMetricsOverride', {
      width: cfg.width,
      height: cfg.height,
      deviceScaleFactor: cfg.dpr,
      mobile: false,
      screenWidth: cfg.width,
      screenHeight: cfg.height,
    });
    // Some headless versions keep the default 800x600 window; the emulation
    // override above wins for screenshots and CSS viewport.
    await session.send('Emulation.setVisibleSize', { width: cfg.width, height: cfg.height }).catch(() => {});
    session.viewport = { width: cfg.width, height: cfg.height, dpr: cfg.dpr };
  } catch (err) {
    try { killTree(chrome.pid); } catch { /* ignore */ }
    await removeDirWithRetry(profile);
    throw err;
  }

  // ---- navigation / helpers ------------------------------------------------
  session.navigate = async function navigate(url, { waitAfterLoad = cfg.waitAfterLoad, timeoutMs = 20000 } = {}) {
    session.url = url;
    const loadPromise = new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      const timer = setTimeout(finish, timeoutMs);
      const off = session._rpc.onEvent((msg) => {
        if (msg.method === 'Page.loadEventFired') { clearTimeout(timer); off(); finish(); }
      });
    });
    const res = await session.send('Page.navigate', { url }, timeoutMs + 5000);
    if (res && res.errorText) throw new Error(`Page.navigate failed: ${res.errorText} (${url})`);
    await loadPromise;
    // Give the app's first rAF frames time to run.
    await sleep(waitAfterLoad);
    return res;
  };

  session.reload = async function reload({ waitAfterLoad = cfg.waitAfterLoad, timeoutMs = 20000 } = {}) {
    const loadPromise = new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      const timer = setTimeout(finish, timeoutMs);
      const off = session._rpc.onEvent((msg) => {
        if (msg.method === 'Page.loadEventFired') { clearTimeout(timer); off(); finish(); }
      });
    });
    await session.send('Page.reload', { ignoreCache: true }, timeoutMs + 5000);
    await loadPromise;
    await sleep(waitAfterLoad);
  };

  session.waitFor = async function waitFor(expression, { timeoutMs = 15000, intervalMs = 120, label = expression } = {}) {
    const deadline = Date.now() + timeoutMs;
    let last;
    while (Date.now() < deadline) {
      try {
        const v = await session.evaluate(expression, { timeoutMs: 5000 });
        if (v) return v;
        last = v;
      } catch (err) {
        last = `eval error: ${err.message}`;
      }
      await sleep(intervalMs);
    }
    throw new Error(`waitFor timed out: ${label} (last=${JSON.stringify(last)})`);
  };

  session.wait = (ms) => sleep(ms);

  session.evaluateRaw = async function evaluateRaw(expression, { awaitPromise = true, returnByValue = true, userGesture = true, timeoutMs = 30000 } = {}) {
    const res = await session.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue,
      userGesture,
      allowUnsafeEvalBlockedByCSP: false,
    }, timeoutMs);
    return res || {};
  };

  session.evaluate = async function evaluate(expression, opts = {}) {
    const res = await session.evaluateRaw(expression, opts);
    if (res.exceptionDetails) {
      const d = res.exceptionDetails;
      const msg = (d.exception && (d.exception.description || d.exception.value)) || d.text || 'evaluation failed';
      const err = new Error(String(msg).split('\n')[0]);
      err.exceptionDetails = d;
      throw err;
    }
    return res.result ? res.result.value : undefined;
  };

  session.evaluateValue = async function evaluateValue(expression, opts = {}) {
    const res = await session.evaluate(expression, opts);
    return res;
  };

  // ---- input --------------------------------------------------------------
  async function mouse(type, x, y, extra = {}) {
    await session.send('Input.dispatchMouseEvent', {
      type,
      x: Math.round(x),
      y: Math.round(y),
      button: 'none',
      buttons: 0,
      clickCount: 0,
      ...extra,
    });
  }

  session.move = async function move(x, y) {
    await mouse('mouseMoved', x, y, { button: 'none', buttons: 0 });
  };

  session.clickAt = async function clickAt(x, y, { delayMs = 40 } = {}) {
    await session.move(x, y);
    await sleep(15);
    await session.send('Input.dispatchMouseEvent', {
      type: 'mousePressed', x: Math.round(x), y: Math.round(y), button: 'left', buttons: 1, clickCount: 1,
    });
    await sleep(delayMs);
    await session.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased', x: Math.round(x), y: Math.round(y), button: 'left', buttons: 0, clickCount: 1,
    });
    await sleep(60);
  };

  session.selectorCenter = async function selectorCenter(selector) {
    const info = await session.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        x: r.left + r.width / 2, y: r.top + r.height / 2,
        width: r.width, height: r.height,
        display: cs.display, visibility: cs.visibility, opacity: cs.opacity,
        disabled: !!el.disabled, tag: el.tagName,
        inViewport: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
      };
    })()`);
    return info;
  };

  session.click = async function click(selector, { delayMs = 40 } = {}) {
    const info = await session.selectorCenter(selector);
    if (!info) throw new Error(`click: selector not found: ${selector}`);
    if (info.display === 'none' || info.visibility === 'hidden' || Number(info.opacity) === 0) {
      throw new Error(`click: element not visible (${selector}, display=${info.display}, visibility=${info.visibility})`);
    }
    if (info.width < 1 || info.height < 1) throw new Error(`click: element has zero size (${selector})`);
    await session.clickAt(info.x, info.y, { delayMs });
    return info;
  };

  session.drag = async function drag(from, to, steps = 12, { stepMs = 8 } = {}) {
    const [x0, y0] = from;
    const [x1, y1] = to;
    await mouse('mouseMoved', x0, y0, { button: 'none', buttons: 0 });
    await sleep(20);
    await session.send('Input.dispatchMouseEvent', {
      type: 'mousePressed', x: Math.round(x0), y: Math.round(y0), button: 'left', buttons: 1, clickCount: 1,
    });
    await sleep(30);
    const n = Math.max(1, Math.round(steps));
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      const x = x0 + (x1 - x0) * t;
      const y = y0 + (y1 - y0) * t;
      await session.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved', x: Math.round(x), y: Math.round(y), button: 'left', buttons: 1, clickCount: 0,
      });
      await sleep(stepMs);
    }
    await session.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased', x: Math.round(x1), y: Math.round(y1), button: 'left', buttons: 0, clickCount: 1,
    });
    await sleep(80);
  };

  session.wheel = async function wheel(x, y, dy, dx = 0) {
    await session.move(x, y);
    await sleep(10);
    await session.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel', x: Math.round(x), y: Math.round(y), deltaX: dx, deltaY: dy, button: 'none', buttons: 0,
    });
    await sleep(80);
  };

  const KEY_NAMES = {
    ArrowLeft: { code: 'ArrowLeft', keyCode: 37 }, ArrowUp: { code: 'ArrowUp', keyCode: 38 },
    ArrowRight: { code: 'ArrowRight', keyCode: 39 }, ArrowDown: { code: 'ArrowDown', keyCode: 40 },
    Escape: { code: 'Escape', keyCode: 27 }, Enter: { code: 'Enter', keyCode: 13 },
    Space: { code: 'Space', keyCode: 32 }, Backspace: { code: 'Backspace', keyCode: 8 },
    Tab: { code: 'Tab', keyCode: 9 }, Delete: { code: 'Delete', keyCode: 46 },
    Shift: { code: 'ShiftLeft', keyCode: 16 }, Control: { code: 'ControlLeft', keyCode: 17 },
    Alt: { code: 'AltLeft', keyCode: 18 }, Meta: { code: 'MetaLeft', keyCode: 91 },
  };

  session.key = async function key(key, { modifiers = 0 } = {}) {
    let info = KEY_NAMES[key];
    let text;
    if (!info && key.length === 1) {
      const up = key.toUpperCase();
      if (/[A-Z]/.test(up)) info = { code: 'Key' + up, keyCode: up.charCodeAt(0) };
      else if (/[0-9]/.test(key)) info = { code: 'Digit' + key, keyCode: key.charCodeAt(0) };
      else info = { code: '', keyCode: up.charCodeAt(0) };
      text = key;
    }
    info = info || { code: key, keyCode: 0 };
    await session.send('Input.dispatchKeyEvent', {
      type: 'keyDown', key, code: info.code, windowsVirtualKeyCode: info.keyCode,
      nativeVirtualKeyCode: info.keyCode, modifiers, ...(text ? { text } : {}),
    });
    await sleep(40);
    await session.send('Input.dispatchKeyEvent', {
      type: 'keyUp', key, code: info.code, windowsVirtualKeyCode: info.keyCode,
      nativeVirtualKeyCode: info.keyCode, modifiers,
    });
    await sleep(40);
  };

  session.pressDrag = async function pressDrag(x, y, dx, dy, steps = 6) {
    await session.drag([x, y], [x + dx, y + dy], steps);
  };

  // ---- actions ------------------------------------------------------------
  session.runActions = async function runActions(actions) {
    if (!Array.isArray(actions)) throw new Error('actions must be an array');
    for (let i = 0; i < actions.length; i++) {
      const a = actions[i];
      if (!a || typeof a !== 'object') throw new Error(`action[${i}] must be an object`);
      try {
        switch (a.type) {
          case 'wait':
            await sleep(Number(a.ms) || 0);
            break;
          case 'click': {
            let info;
            if (a.selector) info = await session.click(a.selector);
            else if (typeof a.x === 'number' && typeof a.y === 'number') {
              await session.clickAt(a.x, a.y);
              info = { x: a.x, y: a.y };
            } else throw new Error('click needs selector or x/y');
            session.actionResults.push({ index: i, type: 'click', ok: true, info });
            break;
          }
          case 'drag': {
            if (!Array.isArray(a.from) || !Array.isArray(a.to)) throw new Error('drag needs from:[x,y] and to:[x,y]');
            await session.drag(a.from, a.to, a.steps || 12);
            session.actionResults.push({ index: i, type: 'drag', from: a.from, to: a.to, steps: a.steps || 12 });
            break;
          }
          case 'wheel':
            await session.wheel(Number(a.x) || 0, Number(a.y) || 0, Number(a.dy) || 0, Number(a.dx) || 0);
            session.actionResults.push({ index: i, type: 'wheel', x: a.x, y: a.y, dy: a.dy, dx: a.dx });
            break;
          case 'key':
            await session.key(String(a.key), { modifiers: Number(a.modifiers) || 0 });
            session.actionResults.push({ index: i, type: 'key', key: a.key });
            break;
          case 'move':
            await session.move(Number(a.x), Number(a.y));
            session.actionResults.push({ index: i, type: 'move', x: a.x, y: a.y });
            break;
          case 'eval': {
            const value = await session.evaluate(String(a.expr));
            session.evalResults.push({ index: i, expr: a.expr, value });
            session.actionResults.push({ index: i, type: 'eval', value });
            break;
          }
          default:
            throw new Error(`unknown action type: ${a.type}`);
        }
      } catch (err) {
        err.message = `action[${i}] (${a.type}): ${err.message}`;
        throw err;
      }
    }
  };

  // ---- screenshots --------------------------------------------------------
  session.screenshotBuffer = async function screenshotBuffer() {
    const shot = await session.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false }, 30000);
    if (!shot || !shot.data) throw new Error('Page.captureScreenshot returned no data');
    return Buffer.from(shot.data, 'base64');
  };

  session.screenshot = async function screenshot(file) {
    const buf = await session.screenshotBuffer();
    const abs = path.resolve(file);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, buf);
    return { path: abs, bytes: buf.length, buffer: buf };
  };

  session.logJsonPathFor = (pngPath) => {
    const abs = path.resolve(pngPath);
    const ext = path.extname(abs);
    return abs.slice(0, abs.length - ext.length) + '.log.json';
  };

  session.writeLogJson = function writeLogJson(file) {
    const abs = path.resolve(file);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const payload = {
      url: session.url,
      capturedAt: new Date().toISOString(),
      viewport: session.viewport,
      console: session.consoleMessages.map((m) => ({ type: m.type, text: m.text, url: m.url })),
      consoleErrors: session.consoleErrors.length,
      warnings: session.consoleWarnings.length,
      exceptions: session.exceptions,
      logEntries: session.logEntries,
      networkFailures: session.networkFailures,
      httpErrors: session.httpErrors,
      actionResults: session.actionResults,
      evalResults: session.evalResults,
    };
    fs.writeFileSync(abs, JSON.stringify(payload, null, 2), 'utf8');
    return abs;
  };

  session.summaryLine = function summaryLine(outPath, bytes) {
    return `SHOT ${outPath} bytes=${bytes} consoleErrors=${session.consoleErrors.length} exceptions=${session.exceptions.length}` +
      ` warnings=${session.consoleWarnings.length} url=${session.url}`;
  };

  // ---- teardown -----------------------------------------------------------
  session.close = async function close() {
    if (session._closed) return;
    session._closed = true;
    try { session.ws.close(); } catch { /* ignore */ }
    try { killTree(chrome.pid); } catch { /* ignore */ }
    await Promise.race([chromeExited, sleep(3000)]);
    await removeDirWithRetry(profile);
  };

  // Last-resort cleanup if the process exits unexpectedly.
  session._chrome = chrome;
  session._profile = profile;

  return session;
}

// ---------------------------------------------------------------------------
// Minimal PNG decoder (8-bit RGB/RGBA/gray, non-interlaced) + image stats
// ---------------------------------------------------------------------------

export function decodePng(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) {
    throw new Error('decodePng: not a PNG buffer');
  }
  let off = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    off += 12 + len;
  }
  const channelMap = { 0: 1, 2: 3, 4: 2, 6: 4 };
  const channels = channelMap[colorType];
  if (!channels) throw new Error(`decodePng: unsupported colorType ${colorType}`);
  if (bitDepth !== 8) throw new Error(`decodePng: unsupported bitDepth ${bitDepth}`);
  if (interlace === 1) throw new Error('decodePng: interlaced PNG unsupported');

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = channels;
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];
    const line = raw.subarray(rowStart + 1, rowStart + 1 + stride);
    const cur = out.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v = line[x];
      switch (filter) {
        case 0: break;
        case 1: v = (v + a) & 255; break;
        case 2: v = (v + b) & 255; break;
        case 3: v = (v + ((a + b) >> 1)) & 255; break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          v = (v + pr) & 255;
          break;
        }
        default: throw new Error(`decodePng: bad filter type ${filter} on row ${y}`);
      }
      cur[x] = v;
    }
    prev = cur;
  }
  return { width, height, channels, data: out };
}

export function imageStats(pngBuf) {
  const img = decodePng(pngBuf);
  const { width, height, channels, data } = img;
  const total = width * height;
  const colorCounts = new Map();
  const step = Math.max(1, Math.floor(total / 120000)); // sample at most ~120k pixels for histograms
  let sumLuma = 0;
  let sumLumaSq = 0;
  let n = 0;
  for (let i = 0; i < total; i += step) {
    const o = i * channels;
    const r = data[o];
    const g = channels >= 3 ? data[o + 1] : r;
    const b = channels >= 3 ? data[o + 2] : r;
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    sumLuma += luma;
    sumLumaSq += luma * luma;
    n++;
    const key = (r >> 3 << 10) | (g >> 3 << 5) | (b >> 3); // 5-bit quantization
    colorCounts.set(key, (colorCounts.get(key) || 0) + 1);
  }
  const mean = sumLuma / n;
  const variance = sumLumaSq / n - mean * mean;
  let topColor = 0;
  for (const c of colorCounts.values()) if (c > topColor) topColor = c;
  const sorted = [...colorCounts.entries()].sort((a, b) => b[1] - a[1]);
  return {
    width,
    height,
    sampledPixels: n,
    meanLuma: Number(mean.toFixed(2)),
    variance: Number(variance.toFixed(2)),
    distinctColors: colorCounts.size,
    topColorShare: Number((topColor / n).toFixed(4)),
    nonBackgroundRatio: Number((1 - topColor / n).toFixed(4)),
    topColors: sorted.slice(0, 5).map(([k, c]) => ({
      r: ((k >> 10) & 31) << 3,
      g: ((k >> 5) & 31) << 3,
      b: (k & 31) << 3,
      share: Number((c / n).toFixed(4)),
    })),
    // Heuristic: an empty page (solid background + maybe a little chrome) is blank.
    isBlank: variance < 3 && colorCounts.size <= 3,
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const out = { _: [], cmd: null };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    if (a === 'shot' && !out.cmd) { out.cmd = 'shot'; continue; }
    if (a === '--eval') { out.eval = argv[i + 1]; i++; continue; }
    if (a.startsWith('--')) {
      let key = a.slice(2);
      let val;
      const eq = key.indexOf('=');
      if (eq !== -1) { val = key.slice(eq + 1); key = key.slice(0, eq); }
      else {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) val = true;
        else { val = next; i++; }
      }
      out[key] = val;
      continue;
    }
    out._.push(a);
  }
  return out;
}

function num(v, dflt) {
  const n = Number(v);
  return Number.isFinite(n) ? n : dflt;
}

async function runCli() {
  const args = parseArgs(process.argv.slice(2));
  const timeoutMs = num(args.timeout, 90000);
  const width = num(args.width, 1440);
  const height = num(args.height, 900);
  const dpr = num(args.dpr, 1);
  const wait = num(args.wait, 900);

  if (!args.cmd && !args.eval && !args['eval-file']) {
    console.error('usage: node tools/harness.mjs shot --url <url> --out <png> [--width 1440 --height 900 --dpr 1 --wait 900 --actions <json>]');
    console.error('       node tools/harness.mjs --eval <expr> [--url <url>] [--wait 900]');
    process.exit(2);
  }

  // --actions-file <path> avoids PowerShell quote mangling of embedded JSON.
  let actions = [];
  if (args['actions-file']) {
    try {
      actions = JSON.parse(fs.readFileSync(path.resolve(String(args['actions-file'])), 'utf8'));
    } catch (err) {
      console.error(`HARNESS FAILED: --actions-file is not readable JSON: ${err.message}`);
      process.exit(1);
    }
  } else if (args.actions) {
    try {
      actions = JSON.parse(args.actions);
    } catch (err) {
      console.error(`HARNESS FAILED: --actions is not valid JSON: ${err.message}`);
      process.exit(1);
    }
    if (!Array.isArray(actions)) {
      console.error('HARNESS FAILED: --actions must be a JSON array');
      process.exit(1);
    }
  }

  const url = args.url || (args._.length ? args._[0] : null);
  let evalExpr = args.eval ? String(args.eval) : null;
  if (args['eval-file']) {
    try {
      evalExpr = fs.readFileSync(path.resolve(String(args['eval-file'])), 'utf8');
    } catch (err) {
      console.error(`HARNESS FAILED: --eval-file not readable: ${err.message}`);
      process.exit(1);
    }
  }
  if (!evalExpr && !url) {
    console.error('HARNESS FAILED: --url is required for shot mode');
    process.exit(1);
  }
  if (!evalExpr && !args.out) {
    console.error('HARNESS FAILED: --out is required for shot mode');
    process.exit(1);
  }

  let session = null;
  let timedOut = false;
  const killTimer = setTimeout(async () => {
    timedOut = true;
    console.error(`HARNESS FAILED: run timed out after ${timeoutMs}ms (url=${url || 'about:blank'})`);
    if (session) { try { await session.close(); } catch { /* ignore */ } }
    process.exit(1);
  }, timeoutMs);
  killTimer.unref?.();

  try {
    session = await launchSession({ width, height, dpr, waitAfterLoad: wait });
    if (url) await session.navigate(url);
    if (!evalExpr) await session.runActions(actions);

    if (evalExpr) {
      const raw = await session.evaluateRaw(evalExpr);
      if (raw.exceptionDetails) {
        const d = raw.exceptionDetails;
        const msg = (d.exception && (d.exception.description || d.exception.value)) || d.text || 'eval failed';
        console.error('HARNESS EVAL EXCEPTION: ' + String(msg).split('\n')[0]);
        if (d.stackTrace) console.error(JSON.stringify(d.stackTrace).slice(0, 2000));
        if (session.consoleErrors.length) {
          console.error('console errors: ' + session.consoleErrors.map((e) => e.text.slice(0, 300)).join(' | '));
        }
        process.exit(1);
      }
      let value = raw.result ? raw.result.value : undefined;
      if (raw.result && raw.result.type === 'undefined') value = null;
      process.stdout.write(JSON.stringify(value === undefined ? null : value) + '\n');
      if (session.consoleErrors.length) {
        console.error(`[harness] consoleErrors=${session.consoleErrors.length}`);
        for (const e of session.consoleErrors.slice(0, 10)) console.error('  console.error: ' + e.text.slice(0, 500));
      }
      if (session.exceptions.length) {
        console.error(`[harness] exceptions=${session.exceptions.length}`);
        for (const e of session.exceptions.slice(0, 10)) console.error('  exception: ' + (e.description || e.text).slice(0, 500));
      }
      await session.close();
      clearTimeout(killTimer);
      process.exit(0);
    }

    const absOut = path.resolve(String(args.out));
    const shot = await session.screenshot(absOut);
    const logPath = session.writeLogJson(session.logJsonPathFor(absOut));
    const summary = session.summaryLine(absOut, shot.bytes);
    console.log(summary);
    console.log(`LOG ${logPath}`);
    if (session.consoleErrors.length) {
      console.error(`[harness] console errors (${session.consoleErrors.length}):`);
      for (const e of session.consoleErrors.slice(0, 10)) console.error('  ' + e.text.slice(0, 500));
    }
    if (session.exceptions.length) {
      console.error(`[harness] uncaught exceptions (${session.exceptions.length}):`);
      for (const e of session.exceptions.slice(0, 10)) console.error('  ' + (e.description || e.text).slice(0, 500));
    }
    await session.close();
    clearTimeout(killTimer);
    process.exit(session.hasHardErrors ? 1 : 0);
  } catch (err) {
    console.error(`HARNESS FAILED: ${err && err.message ? err.message : err}`);
    if (session) { try { await session.close(); } catch { /* ignore */ } }
    clearTimeout(killTimer);
    if (!timedOut) process.exit(1);
  }
}

const isMain = (() => {
  try {
    const entry = process.argv[1] ? path.resolve(process.argv[1]) : null;
    return entry && fs.realpathSync(entry) === fs.realpathSync(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  } catch {
    return false;
  }
})();

if (isMain) {
  runCli().catch((err) => {
    console.error('HARNESS FAILED: ' + (err && err.message ? err.message : err));
    process.exit(1);
  });
}
