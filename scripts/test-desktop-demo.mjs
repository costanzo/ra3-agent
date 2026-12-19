import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const port = 38133;
const address = 'http://127.0.0.1:' + port;
const packageRoot = process.argv[2] && resolve(process.argv[2]);
const electron = packageRoot ? join(packageRoot, 'RA3-Agent.exe')
  : process.platform === 'win32' ? resolve('apps/desktop/node_modules/electron/dist/electron.exe')
  : resolve('apps/desktop/node_modules/.bin/electron');

async function read(path) {
  return fetch(address + path, { signal: AbortSignal.timeout(600) })
    .then(response => response.ok ? response.json() : null).catch(() => null);
}

if (await read('/v1/status')) throw new Error('Port 38133 already has a Bridge. Stop it before running the isolated test.');
const sandbox = await mkdtemp(join(tmpdir(), 'ra3-desktop-demo-'));
const children = [];
function start(file, args) {
  const child = spawn(file, args, { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
  const done = once(child, 'close');
  // If spawn fails, polling surfaces the exact failure.
  done.catch(() => {});
  children.push({ child, done });
  return child;
}
async function until(label, check, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const { child } of children) {
      if (!child.pid || child.exitCode !== null || child.signalCode) throw new Error('Process exited while waiting for ' + label);
    }
    const result = await check();
    if (result) return result;
    await delay(125);
  }
  throw new Error('Timed out waiting for ' + label);
}
let socket;
try {
  const old = JSON.stringify({ items: [], selectedId: 'allied-infantry-rush' });
  await writeFile(join(sandbox, 'robots.json'), old);
  start(electron, [...(packageRoot ? [] : [resolve('apps/desktop')]),
    '--user-data-dir=' + sandbox, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1']);
  const devtoolsPort = await until('DevTools port', async () => {
    const file = await readFile(join(sandbox, 'DevToolsActivePort'), 'utf8').catch(() => '');
    return /^\d+/.exec(file)?.[0];
  });
  const target = await until('Electron renderer', async () => {
    const targets = await fetch('http://127.0.0.1:' + devtoolsPort + '/json/list')
      .then(response => response.json()).catch(() => []);
    return targets.find(item => item.url.endsWith('/renderer/index.html'))?.webSocketDebuggerUrl;
  });
  socket = new WebSocket(target);
  await once(socket, 'open');
  let nextId = 0;
  async function evaluate(expression) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const signal = AbortSignal.timeout(12000);
      signal.addEventListener('abort', () => reject(new Error('Electron evaluation timed out')), { once: true });
      function receive(event) {
        const message = JSON.parse(event.data);
        if (message.id !== id) return;
        socket.removeEventListener('message', receive);
        if (message.error || message.result.exceptionDetails) {
          reject(new Error(JSON.stringify(message.error ?? message.result.exceptionDetails)));
        } else resolve(message.result.result.value);
      }
      socket.addEventListener('message', receive, { signal });
      socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
    });
  }
  await until('desktop preload', () => evaluate('!!window.ra3?.getFeed'));
  await until('isolated legacy selection', () => evaluate("document.querySelector('#battle-bot')?.value === 'allied-infantry-rush'"));
  assert.equal(await evaluate('window.ra3.getBotLibrary().then(s => s.activeId)'), null);
  assert.ok((await evaluate("window.ra3.requestBot({type:'select', id:'allied-baseline'})")).ok);
  assert.equal(JSON.parse(await readFile(join(sandbox, 'config', 'robots.json'), 'utf8')).selectedId, 'allied-baseline');
  assert.equal(await readFile(join(sandbox, 'robots.json'), 'utf8'), old);
  console.log('Isolated settings migration, manual selection and legacy backup passed.');
  await evaluate(`window.demoSeen = []; window.ra3.onFeedChanged(f => {
    if (f.connection !== 'connected' || f.status.source !== 'demo') return;
    const key = f.status.gamePhase + '/' + f.status.snapshotState;
    const last = window.demoSeen.at(-1);
    if (!last || last[0] !== key || last[1] !== f.status.matchId) window.demoSeen.push([key, f.status.matchId]);
  }); true`);
  const click = label => until(label, () => evaluate(`(() => {
    const control = [...document.querySelectorAll('button,label')].find(element =>
      element.getClientRects().length && !element.disabled && element.innerText.trim() === ${JSON.stringify(label)});
    if (!control) return false;
    control.click();
    return true;
  })()`));
  await until('default Allied bot', () => evaluate("document.querySelector('#battle-bot')?.value === 'allied-baseline'"));
  await click('演示模式');
  assert.equal(await evaluate("document.querySelector('input[name=mode]:checked').value"), 'demo');
  await click('准备对战');
  await until('demo started from home', () => evaluate(
    "window.ra3.getBotLibrary().then(s => s.ownedLauncher === 'demo' && s.activeId === 'allied-baseline')"));
  const demo = await read('/v1/status');
  assert.equal(demo?.source, 'demo');
  const matchId = '00000000-0000-0000-0000-000000000000';
  const point = { x: 100, y: 100 };
  for (const [path, payload] of [
    ['/v1/command', { unit: point, action: { type: 'attack', target: point } }],
    ['/v1/command', { unit: point, action: { type: 'use_ability', button: point } }],
    ['/v1/build', { producer: point, action: { type: 'place_structure', button: point, target: point } }],
    ['/v1/hud-action', { action: { type: 'activate_protocol', protocolId: 1, button: point } }],
    ['/v1/hud-action', { action: { type: 'evacuate', unitId: '1', selection: point, button: point } }],
  ]) {
    const response = await fetch(address + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ matchId, ...payload }), signal: AbortSignal.timeout(2000),
    });
    assert.equal(response.status, 400, path);
    assert.equal((await response.json()).reason, 'invalid_request', path);
  }
  console.log('Legacy pixel orders rejected by command, build and HUD endpoints.');
  const mode = () => evaluate('window.ra3.getAgentStatus().then(s => s.mode)');
  await until('first decision', () => evaluate('window.ra3.getAgentStatus().then(s => s.bot?.sequence !== undefined)'));
  assert.equal(await mode(), 'observe');
  assert.equal((await read('/v1/status'))?.source, 'demo');
  await click('启用自动指挥');
  await until('control enabled', async () => await mode() === 'control');
  await click('机器人');
  await click('运行日志');
  await click('地图');
  await until('visible map', () => evaluate("!!document.querySelector('main > section .match-map-viewport')?.getClientRects().length"));
  await click('暂停');
  await until('paused from map', async () => await mode() === 'paused');
  await click('机器人');
  await until('preserved log tab', () => evaluate(`document.querySelector('.bot-tabs [aria-pressed="true"]')?.innerText === '运行日志'`));
  await click('对局');
  console.log('Allied setup, observe before control, map pause and persistent diagnostics passed.');
  const phases = await until('demo lifecycle', async () => {
    const seen = await evaluate('window.demoSeen');
    const fresh = seen.filter(([key]) => key === 'in_match/fresh');
    return new Set(fresh.map(([, match]) => match)).size >= 2 && seen;
  }, 65000);
  const first = phases.findIndex(([key]) => key === 'in_match/fresh');
  assert.ok(phases.slice(0, first).some(([key]) => key === 'menu/pending'));
  assert.ok(phases.slice(0, first).some(([key]) => key === 'loading/pending'));
  const stale = phases.findIndex(([key]) => key === 'in_match/stale');
  assert.ok(stale > first);
  assert.equal(phases[stale][1], phases[first][1]);
  assert.ok(phases.slice(stale + 1).some(([key, match]) => key === 'menu/pending' && match === null));
  console.log('Demo menu, loading, fresh snapshot, stale snapshot, exit and new match passed.');
  await until('new match observes only', async () => await mode() === 'observe');
  await click('停止机器人');
  await until('bot stopped without closing demo', () => evaluate(
    "window.ra3.getBotLibrary().then(s => s.ownedLauncher === 'demo' && !s.activeId)"));
  await click('设置');
  await click('结束演示');
  await until('demo disconnected', () => evaluate(
    "Promise.all([window.ra3.getBotLibrary(), window.ra3.getFeed()]).then(([s, f]) => !s.ownedLauncher && f.connection === 'disconnected')"));
  console.log('Independent bot stop and managed demo exit passed.');
} finally {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ id: 999999, method: 'Browser.close' }));
    await delay(600);
    socket.close();
  }
  for (const { child } of children.toReversed()) if (child.exitCode === null) child.kill();
  await Promise.allSettled(children.map(({ done }) => done));
  await rm(sandbox, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}
