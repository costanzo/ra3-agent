import { metadataBanner } from '../framework/scripts/bot-metadata.mjs';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { brotliDecompressSync } from 'node:zlib';

const port = 38133;
const address = 'http://127.0.0.1:' + port;
const packageRoot = process.argv[2] && resolve(process.argv[2]);
async function desktopExecutable() {
  if (packageRoot) return join(packageRoot, 'RA3-Agent.exe');
  if (process.platform !== 'win32') return resolve('apps/desktop/node_modules/.bin/electron');
  const { prepareWindowsRuntime } = await import('../apps/desktop/scripts/windows-runtime.mjs');
  return prepareWindowsRuntime();
}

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
  const script = join(sandbox, 'demo.cjs');
  const demoMetadata = { id: 'demo-project', name: 'demo-project', version: '1.0.0', description: 'Desktop demo', apiVersion: 2 };
  const header = metadataBanner({ ...demoMetadata, id: 'demo-script', name: 'demo.cjs' }) + '\n';
  await writeFile(script, header + 'module.exports = {};');
  await writeFile(join(sandbox, 'bot.json'), JSON.stringify(demoMetadata));
  await writeFile(join(sandbox, 'package.json'), JSON.stringify({
    name: 'demo-project', ra3Bot: { entry: 'dist/bot.js' }, scripts: { build: 'echo build' },
    dependencies: { '@ra3-agent/sdk': 'file:vendor/old.tgz', '@ra3-agent/runner': 'file:vendor/runner.tgz' },
  }));
  const config = join(sandbox, 'config');
  const robots = join(config, 'robots.json');
  await mkdir(config);
  await writeFile(join(config, 'settings.json'), JSON.stringify({ uiLanguage: 'zh-CN' }));
  await writeFile(robots, JSON.stringify({
    items: [
      { id: 'demo-project', name: 'demo-project', kind: 'project', path: sandbox, autoReload: true },
      { id: 'demo-script', name: 'demo.cjs', kind: 'script', path: script, autoReload: false },
    ],
    selectedId: 'allied-infantry-rush',
  }));
  const executable = await desktopExecutable();
  const desktopArgs = packageRoot ? [] : [resolve('apps/desktop')];
  // Keep the replay clock running even on an occluded Windows CI desktop.
  start(executable, [...desktopArgs, '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion',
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
  const historyFile = join(sandbox, 'history', 'matches.json');
  const readHistory = async () => JSON.parse(await readFile(historyFile, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '[]';
    throw error;
  }));
  await until('initial workspace', () => evaluate('!!document.querySelector(".app-sidebar")'));
  async function changeLanguage(code) {
    await until('appearance settings', () => evaluate("!!document.querySelector('.settings-layout nav button:nth-child(3)')"));
    await evaluate("document.querySelector('.settings-layout nav button:nth-child(3)').click()");
    await until('language picker', () => evaluate("!!document.querySelector('#ui-language')?.getClientRects().length"));
    await evaluate(`(() => {
      const el = document.querySelector('#ui-language');
      el.focus();
      el.value = ${JSON.stringify(code)};
      el.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await until('language ' + code, () => evaluate(`document.documentElement.lang === '${code}' &&
      document.querySelector('#ui-language')?.value === '${code}'`));
    assert.ok(await evaluate("document.activeElement.id === 'ui-language'"));
    assert.equal(await evaluate('window.ra3.getLanguage().then(s => s.preference)'), code);
    assert.equal(JSON.parse(await readFile(join(config, 'settings.json'), 'utf8')).uiLanguage, code);
  }
  assert.equal(await evaluate('document.documentElement.lang'), 'zh-CN');
  await evaluate("document.querySelector('.nav-settings').click()");
  await changeLanguage('en-US');
  assert.equal(await evaluate("document.querySelector('[for=ui-language]').innerText"), 'Language');
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.app-sidebar nav button')].map(el => el.innerText.trim())"),
    ['Battle Center', 'Bots', 'Match History', 'Settings']);
  // The main process cancels renderer-initiated navigation, including location.reload().
  await evaluate('window.beforeLanguageReload = true');
  socket.send(JSON.stringify({ id: ++nextId, method: 'Page.reload' }));
  await until('English after reload', () => evaluate("!window.beforeLanguageReload && document.documentElement?.lang === 'en-US' && !!document.querySelector('.setup')"));
  await evaluate("document.querySelector('.nav-settings').click()");
  await changeLanguage('zh-CN');
  await evaluate("document.querySelector('.app-sidebar nav button').click()");
  await until('Chinese home', () => evaluate("!!document.querySelector('.setup')"));
  console.log('Chinese and English settings, focus, disk preference and renderer reload passed.');
  await evaluate("localStorage.setItem('desktop-observations', 'untouched'); true");
  assert.deepEqual(await evaluate('window.ra3.getMatchHistory()'), []);
  assert.deepEqual(await readHistory(), []);
  await evaluate(`window.demoSeen = []; window.ra3.onFeedChanged(f => {
    if (f.connection !== 'connected' || f.status.source !== 'demo') return;
    const key = f.status.gamePhase + '/' + f.status.snapshotState;
    const last = window.demoSeen.at(-1);
    if (!last || last[0] !== key || last[1] !== f.status.matchId) window.demoSeen.push([key, f.status.matchId]);
  }); true`);
  await until('R3 sidebar logo', () => evaluate(`(() => {
    const mark = document.querySelector('.brand-mark');
    return !!mark?.getBoundingClientRect().width && getComputedStyle(mark).maskImage.includes('r3.svg');
  })()`));
  await until('saved bot selection', () => evaluate("document.querySelector('#battle-bot')?.value === 'allied-infantry-rush'"));
  assert.ok(await evaluate(`['allied-infantry-rush', 'allied-air-rush', 'allied-armored-push', 'allied-joint-offensive']
    .every(id => [...document.querySelector('#battle-bot').options].some(option => option.value === id))`));
  const nativeAvailable = await evaluate('window.ra3.getBotLibrary().then(s => s.nativeAvailable)');
  const waitForMode = mode => until('automatic ' + mode + ' connection', () => evaluate(`
    Promise.all([window.ra3.getBotLibrary(), window.ra3.getFeed()]).then(([s, f]) =>
      !s.switchingMode && s.ownedLauncher === '${mode}' && f.status?.source === '${mode}' && !s.activeId)`));
  await waitForMode(nativeAvailable ? 'native' : 'demo');
  assert.equal((await read('/v1/status'))?.source, nativeAvailable ? 'native' : 'demo');
  console.log('Desktop started its own connection without starting a bot.');
  async function checkHome() {
    await until('battle setup', () => evaluate("!!document.querySelector('.workspace-body[data-page=play] .setup')"));
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.app-sidebar nav button')].map(button => button.innerText.trim())"),
      ['对战中心', '机器人', '对战记录', '设置']);
    assert.ok(await evaluate("!document.querySelector('.app-sidebar [aria-expanded], .app-sidebar[data-collapsed]')"));
    assert.ok(await evaluate(`!document.querySelector('.workspace-title .connection, .observations, .home-preview') &&
      !/最近对战|战术示意图|启动器|launcher/i.test(document.body.innerText)`));
    assert.ok(await evaluate(`(() => {
      const body = document.querySelector('.workspace-body').getBoundingClientRect();
      const setup = document.querySelector('.setup').getBoundingClientRect();
      return setup.width > 0 && setup.width <= body.width &&
        Math.abs((setup.left + setup.right - body.left - body.right) / 2) < 2;
    })()`), 'Battle setup should be centered in the workspace');
  }
  await checkHome();
  const autoControl = () => evaluate("document.querySelector('.setup-auto-control input[type=checkbox]')?.checked");
  const autoRecord = () => evaluate("document.querySelector('.setup-auto-record input[type=checkbox]')?.checked");
  assert.equal(await autoControl(), true);
  assert.equal(await autoRecord(), false);
  assert.ok(await evaluate(`(() => {
    const control = document.querySelector('.setup-auto-control').getBoundingClientRect();
    const record = document.querySelector('.setup-auto-record').getBoundingClientRect();
    return control.y === record.y && control.right < record.left;
  })()`));
  assert.equal(await evaluate("document.body.textContent.includes('内置小队指挥')"), false);
  assert.ok(await evaluate(`['setAgentAssault', 'setAgentReinforcements', 'setAgentScouting', 'setAgentOpening', 'resolveOrderTarget']
    .every(name => !(name in window.ra3))`));
  assert.equal(await evaluate('window.ra3.getBotLibrary().then(s => s.activeId)'), null);
  for (const type of ['start', 'reload']) {
    assert.equal(await evaluate("window.ra3.requestBot({type:'" + type + "', id:'allied-baseline'}).then(r => r.ok)"), false);
  }
  assert.equal(await evaluate('window.ra3.getBotLibrary().then(s => s.activeId)'), null);
  assert.ok((await evaluate("window.ra3.requestBot({type:'select', id:'allied-baseline'})")).ok);
  assert.equal(JSON.parse(await readFile(robots, 'utf8')).selectedId, 'allied-baseline');
  console.log('Saved bot selection and manual selection persisted in the isolated profile.');
  const shown = selector => until(selector, () => evaluate(
    `!!document.querySelector(${JSON.stringify(selector)})?.getClientRects().length`));
  const click = label => until(label, () => evaluate(`(() => {
    const label = ${JSON.stringify(label)};
    const control = [...document.querySelectorAll('button,label')].find(element =>
      element.getClientRects().length && !element.disabled &&
      (element.innerText.trim() === label || element.getAttribute('aria-label') === label));
    if (!control) return false;
    control.click();
    return true;
  })()`));
  await until('default Allied bot', () => evaluate("document.querySelector('#battle-bot')?.value === 'allied-baseline'"));
  const metadata = await evaluate("window.ra3.getBotLibrary().then(s => s.items.find(i => i.id === s.selectedId).metadata)");
  const label = metadata.name + ' v' + metadata.version;
  assert.equal(await evaluate("document.querySelector('#battle-bot').selectedOptions[0].textContent"), label);
  async function checkBotTools(external) {
    await shown('.bot-bench-controls select');
    assert.ok(await evaluate("document.querySelector('.bot-diagnostics').innerText.includes('离线模拟两局')"));
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.bot-tabs button')].map(b => b.textContent)"),
      external ? ['批量测试', '版本'] : []);
    assert.ok(await evaluate(`!/启动观察|构建并观察|切换并观察|实时决策|录制与回放|开始录制|打开录制|运行日志/.test(document.querySelector('.bot-main').textContent)
      && !document.querySelector('.bot-main .bot-issue')
      && !document.querySelector('.bot-main [aria-label="决策帧"], .bot-main [aria-label="筛选决策"]')`));
  }
  async function openDetails(name, source) {
    await click('管理机器人');
    await shown('.bot-heading .bot-meta');
    assert.equal(await evaluate("document.querySelector('.bot-heading h2').textContent"), name);
    assert.ok((await evaluate("document.querySelector('.bot-meta').textContent")).includes('机器人来源 ' + source));
    await checkBotTools(source !== '内置');
    await shown('.bot-diagnostic-body .bot-filters button:enabled');
  }
  await openDetails(label, '内置');
  assert.equal(await evaluate("document.querySelector('.bot-description p').textContent"), metadata.description);
  const reports = join(sandbox, 'reports');
  assert.deepEqual(await readdir(reports), []);
  assert.equal(await evaluate("document.querySelector('.bot-main').innerText.includes('保存报告')"), false);
  await click('运行测试');
  await shown('.bot-bench-progress');
  await shown('.bot-bench-report .bot-bench-heading button:enabled');
  assert.equal(await evaluate("document.querySelector('.bot-bench-heading button').innerText"), '保存报告');
  assert.ok(await evaluate("document.querySelector('.bot-report-table').innerText.includes('/3 局')"));
  assert.equal(await evaluate("!!document.querySelector('.bot-bench-report .bot-path')"), false);
  assert.deepEqual(await readdir(reports), []);
  console.log('Benchmark ran immediately and showed results without saving a report.');
  await click('对战中心');
  const armor = await evaluate("window.ra3.getBotLibrary().then(s => s.items.find(i => i.id === 'allied-armored-push').metadata)");
  assert.equal(armor.name, '盟军装甲推进');
  assert.ok((await evaluate("window.ra3.requestBot({type:'select', id:'allied-armored-push'})")).ok);
  await until('armored push selection', () => evaluate("document.querySelector('#battle-bot')?.value === 'allied-armored-push'"));
  await openDetails(armor.name + ' v' + armor.version, '内置');
  assert.equal(await evaluate("document.querySelector('.bot-description p').textContent"), armor.description);
  await click('对战中心');
  for (const [id, name, source] of [
    ['demo-project', 'demo-project', '本地项目'],
    ['demo-script', 'demo.cjs', '导入脚本'],
  ]) {
    assert.ok((await evaluate(`window.ra3.requestBot({type:'select', id:'${id}'})`)).ok);
    await until(name, () => evaluate(`document.querySelector('#battle-bot')?.value === '${id}'`));
    await openDetails(name + ' v1.0.0', source);
    if (id === 'demo-project') {
      await click('版本');
      // The project path outside the version panel can contain RUNNER~1 on Windows CI.
      const versions = await until('SDK upgrade', async () => {
        const panel = await evaluate("document.querySelector('.bot-diagnostics').innerText");
        return panel.includes('更新到随附版本') && panel;
      });
      assert.match(versions, /@ra3-agent\/sdk/);
      assert.doesNotMatch(versions, /runner/i);
      await click('批量测试');
      // The test project has a build script but deliberately produces no entry file.
      const reply = await evaluate(`window.ra3.requestBot({type:'prepare', id:'demo-project',
        mode:'${nativeAvailable ? 'native' : 'demo'}', autoControl:false})`);
      assert.equal(reply.ok, false);
      await shown('.bot-issue details:not([open]) summary');
      await evaluate("document.querySelector('.bot-issue summary').click()");
      await shown('.bot-issue details[open] pre');
      assert.ok(await evaluate("document.querySelector('.bot-issue pre').textContent.includes('build')"));
    }
    await click('对战中心');
  }
  assert.ok((await evaluate("window.ra3.requestBot({type:'select', id:'allied-baseline'})")).ok);
  await until('restore Allied bot', () => evaluate("document.querySelector('#battle-bot')?.value === 'allied-baseline'"));
  assert.equal(await evaluate('window.ra3.getBotLibrary().then(s => s.activeId)'), null);
  console.log('Manage robots opens built-in, project and script details without starting a bot.');
  await checkHome();
  assert.equal(await evaluate("document.querySelector('.setup input[name=mode]') === null"), true);
  await click('开局自动指挥');
  assert.equal(await autoControl(), false);
  await click('开局自动录制');
  assert.equal(await autoRecord(), true);
  await click('对战记录');
  await shown('.workspace-body[data-page=history]');
  async function checkHistory() {
    await shown('.history-page .workspace-title input[type=search] + button:enabled');
    assert.equal(await evaluate("document.querySelector('.history-page .workspace-title button').innerText.trim()"), '打开录制');
    assert.ok(await evaluate(`!document.querySelector('.history-page select') &&
      !/回放方式|重算|离线模拟/.test(document.querySelector('.history-page').innerText)`));
  }
  await checkHistory();
  assert.equal(await evaluate("document.querySelectorAll('.history-clips').length"), 0);
  await click('对战中心');
  await checkHome();
  assert.equal(await autoControl(), false);
  assert.equal(await autoRecord(), true);
  await click('开局自动指挥');
  assert.equal(await autoControl(), true);
  await click('设置');
  await click('战局参谋');
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.advisor-choices option')].map(o => o.value)"), ['off']);
  await click('添加模型');
  const selectProvider = async name => {
    await evaluate(`(() => {
      const field = document.querySelector('.advisor-form select[name=provider]');
      field.value = ${JSON.stringify(name)};
      field.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
  };
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.advisor-form select[name=provider] option')].map(o => o.value)"),
    ['OpenAI', 'DeepSeek', 'Claude', 'custom']);
  for (const [name, prefix] of [['OpenAI', 'gpt-'], ['DeepSeek', 'deepseek-'], ['Claude', 'claude-']]) {
    await selectProvider(name);
    await shown('.advisor-form select[name=model]');
    const ids = await evaluate("[...document.querySelectorAll('.advisor-form select[name=model] option')].map(o => o.value)");
    assert.ok(ids.length > 1 && ids.every(id => id && id.startsWith(prefix)));
    assert.ok(await evaluate(`!document.querySelector('.advisor-form [name=protocol], .advisor-form [name=endpoint], .advisor-form input[name=model]') &&
      !document.querySelector('.advisor-form').innerText.includes('输出格式')`));
  }
  await selectProvider('custom');
  await shown('.advisor-form select[name=protocol]');
  await shown('.advisor-form input[name=model]');
  await shown('.advisor-form input[name=endpoint]');
  assert.equal(await evaluate("document.querySelector('.advisor-form').innerText.includes('输出格式')"), false);
  await click('取消');
  await click('游戏');
  console.log('Preset models and custom connection fields passed.');
  if (nativeAvailable) {
    await shown('.demo-switch:enabled[aria-checked=false]');
    await evaluate("document.querySelector('.demo-switch').click()");
    await waitForMode('demo');
    await until('saved demo mode', () => evaluate("localStorage.getItem('desktop-demo') === 'true'"));
  }
  await shown('.demo-switch[aria-checked=true]');
  assert.equal(await evaluate("document.querySelector('.settings h2').innerText"), '游戏');
  assert.equal(await evaluate("/启动器|launcher/i.test(document.querySelector('.settings').innerText)"), false);
  assert.equal(await evaluate("/连接实机|断开实机|启动演示|结束演示/.test(document.querySelector('.settings').innerText)"), false);
  assert.equal((await read('/v1/status'))?.source, 'demo');
  await click('对战中心');
  await until('demo selected on home', () => evaluate(
    "document.querySelector('.setup-footer')?.innerText.includes('演示模式已开启')"));
  assert.equal(await autoControl(), true);
  assert.equal(await autoRecord(), true);
  const recordings = join(sandbox, 'recordings');
  assert.deepEqual(await readdir(recordings), []);
  assert.equal(await evaluate(`window.ra3.requestBot({type:'prepare',id:'allied-baseline',
    mode:'demo',autoControl:false,autoRecord:'false'}).then(r=>r.ok)`), false);
  await click('准备对战');
  await until('demo started from home', () => evaluate(
    "window.ra3.getBotLibrary().then(s => s.ownedLauncher === 'demo' && s.activeId === 'allied-baseline')"));
  const demo = await read('/v1/status');
  assert.equal(demo?.source, 'demo');
  const checkSound = enabled => until('background sound ' + (enabled ? 'on' : 'off'), async () => {
    const sound = await read('/sound');
    return sound?.state === 'ready' && sound.backgroundEnabled === enabled &&
      await evaluate(`window.ra3.getFeed().then(f => f.sound?.backgroundEnabled === ${enabled})`);
  });
  const disableSound = async () => {
    await click('演示对局');
    await shown('.demo-switch[aria-checked=true]');
    assert.equal(await evaluate("document.querySelector('.demo-switch').disabled"), !nativeAvailable);
    assert.equal(await evaluate("/启动器|launcher/i.test(document.querySelector('.settings').innerText)"), false);
    await shown('.sound-button[aria-pressed=true]');
    await evaluate("document.querySelector('.sound-button').click()");
    await checkSound(false);
    await until('sound toggle without a redundant output label', () => evaluate(
      "!!document.querySelector('.sound-button[aria-pressed=false]') && !document.querySelector('.sound-detail')"));
    await click('返回对战');
  };
  await checkSound(true);
  const matchId = '00000000-0000-0000-0000-000000000000';
  const point = { x: 100, y: 100 };
  for (const [path, payload] of [
    ['/v1/unit-command', { unitId: '1', action: { type: 'move', direction: 'up', target: point } }],
    ['/v1/unit-command', { unitId: '1', action: { type: 'attack', playerId: 2, targetId: '3' } }],
    ['/v1/unit-command', { unitId: '1', action: { type: 'unload', selection: point, button: point } }],
    ['/v1/building-command', { buildingId: '1', action: { type: 'place', typeId: '1', position: point } }],
    ['/v1/building-command', { buildingId: '1', action: { type: 'train', typeId: '1', count: 3 } }],
    ['/v1/player-command', { action: { type: 'activate_protocol', protocolId: 1, button: point } }],
  ]) {
    const response = await fetch(address + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ matchId, ...payload }), signal: AbortSignal.timeout(2000),
    });
    assert.equal(response.status, 400, path);
    assert.deepEqual(await response.json(), { reason: 'invalid_request' }, path);
  }
  console.log('Invalid unit, building and player commands rejected.');
  const mode = () => evaluate('window.ra3.getAgentStatus().then(s => s.mode)');
  await until('first decision', () => evaluate('window.ra3.getAgentStatus().then(s => s.bot?.sequence !== undefined)'));
  assert.equal(await evaluate('window.ra3.getAgentStatus().then(s => s.bot?.name)'), label);
  await until('automatic control after first decision', async () => await mode() === 'control');
  const recordedClip = async () => {
    await shown('.match-record[aria-pressed=true]');
    return until('first complete recording frame', () => evaluate(`window.ra3.getBotLibrary().then(s =>
      s.recording && s.lastRecording?.file === s.recording.file && s.recording)`));
  };
  const firstClip = await recordedClip();
  await until('current match terrain on the live map', () => evaluate(
    "document.querySelector('.match-map-meta .map-name')?.textContent === '演示地图'"));
  const firstInput = JSON.parse((await readFile(join(recordings, firstClip.file), 'utf8')).split('\n')[0]);
  assert.equal(firstInput.snapshot.matchId, firstClip.matchId);
  assert.equal(firstInput.snapshot.mode, 'observe');
  assert.equal(firstInput.snapshot.source, 'demo');
  console.log('Automatic recording included the opening observation before control.');
  await click('演示对局');
  await changeLanguage('en-US');
  await click('Back to match');
  await shown('.broadcasts li');
  assert.equal(await evaluate("document.querySelector('.match-map-meta .map-name')?.textContent"), 'Demo map');
  assert.ok(await evaluate("document.querySelector('.command-board').innerText.includes('Hold fire')"));
  assert.equal(await mode(), 'control');
  assert.equal((await recordedClip()).file, firstClip.file);
  await click('Demo match');
  await changeLanguage('zh-CN');
  await click('返回对战');
  assert.equal(await mode(), 'control');
  assert.equal((await recordedClip()).file, firstClip.file);
  console.log('Live language changes kept the same recording and bot control.');
  await click('仅观察');
  await until('manual observation overrides automatic control', async () => await mode() === 'observe');
  console.log('Default automatic control, saved preference and manual observation passed.');
  assert.equal((await read('/v1/status'))?.source, 'demo');
  await shown('.broadcasts li');
  const alignedBroadcasts = selector => evaluate(`[...document.querySelectorAll('${selector} li')].every(row => {
    const time = row.querySelector('time,button').getBoundingClientRect();
    const kind = row.querySelector('span').getBoundingClientRect();
    const icon = row.querySelector('svg').getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(row.lastChild);
    const text = range.getClientRects()[0];
    const mid = rect => rect.top + rect.height / 2;
    return Math.abs(mid(time) - mid(kind)) < 1 && Math.abs(mid(icon) - mid(kind)) < 1 &&
      Math.abs(mid(text) - mid(kind)) <= 2;
  })`);
  assert.ok(await alignedBroadcasts('.broadcasts'));
  const sightings = await evaluate(`[...document.querySelectorAll('.broadcasts li')]
    .map(row => row.textContent).filter(text => text.includes('发现敌方'))`);
  assert.ok(sightings.every(text => !text.includes('发现发现')));
  assert.equal(sightings.filter(text => text.includes('海啸坦克')).length, 1);
  assert.ok(sightings.some(text => text.includes('海啸坦克 ×1、帝国武士 ×1、帝国建造场 ×1')));
  assert.ok(sightings.every(text => !text.includes('瞬息发电机')));
  // Replay digit and sign changes on copies so React's live demo feed is untouched.
  const resourcePositions = await evaluate(`(() => {
    const standalone = document.querySelector('.battle-stage .field-resources').cloneNode(true);
    const dock = document.createElement('section');
    dock.className = 'dock-bottom';
    dock.style.width = '1692px';
    const bar = document.querySelector('.battle-bar').cloneNode(true);
    const metrics = standalone.cloneNode(true);
    metrics.firstElementChild.remove();
    bar.querySelector('.agent-actions').before(metrics);
    dock.append(bar);
    document.querySelector('.battle-stage').append(standalone, dock);
    try {
      return [standalone, metrics].map(row => {
        const positions = (credits, seconds, net, power, units) => {
          row.querySelector('#credits').textContent = credits;
          row.querySelector('.credit-window').textContent = '近 ' + seconds + ' 秒净变化';
          row.querySelector('.credit-change').textContent = net;
          row.querySelector('#power').firstChild.textContent = power;
          row.querySelector('#unit-count').textContent = units;
          return [...row.querySelectorAll('dt, dd')].map(node => {
            const { x, y, width } = node.getBoundingClientRect();
            if (!width || node.scrollWidth > node.clientWidth + 1) throw Error('Resource clipped: ' + node.textContent);
            return [x, y];
          });
        };
        return [positions('999', 9, '-999', '50', '9'), positions('10,000', 60, '+12,345', '1,000', '100')];
      });
    } finally {
      standalone.remove();
      dock.remove();
    }
  })()`);
  for (const [before, after] of resourcePositions) assert.deepEqual(before, after, 'Resource readings shifted');
  await disableSound();
  assert.equal(await evaluate("document.querySelector('.battle-nav nav [aria-current=page]').innerText"), '指挥中心');
  // The initial rows group units by type. The bot replaces them with named squads on its first updates.
  await until('second squad on the board', () => evaluate(`window.ra3.getUnitRoster().then(roster =>
    roster.squads.some(squad => squad.name === document.querySelector('.group-rows button:nth-child(2) strong')?.textContent))`));
  await evaluate("document.querySelector('.group-rows button:nth-child(2)').click()");
  await until('group selection on map', () => evaluate(`
    !!document.querySelector('.group-rows button:nth-child(2)[aria-pressed=true]') &&
    document.querySelector('.map-group[aria-pressed=true]')?.firstChild.textContent === '2'`));
  await shown('.field-advisor .advisor-empty');
  const checkOff = async () => {
    await shown('.command-board[data-advisor=off] .field-advisor');
    assert.ok(await evaluate(`!document.querySelector('.field-chat, .field-suggestions, .field-composer, .advisor-form, .advisor-grip') &&
      document.querySelector('.field-advisor').getBoundingClientRect().height < 90`));
  };
  await checkOff();
  const checkGroupPixels = async () => {
    const centers = await evaluate(`[...document.querySelectorAll('.map-group:not([hidden])')].map(({ style }) =>
      [style.left, style.top].map(value => parseFloat(value) * window.devicePixelRatio))`);
    assert.ok(centers.length, 'Expected visible group markers');
    for (const pixel of centers.flat()) {
      // CSSOM serializes fractional CSS pixels with limited precision.
      assert.ok(Math.abs(pixel - Math.round(pixel)) < 0.01, 'Group marker between device pixels at ' + pixel);
    }
  };
  await checkGroupPixels();
  const selectModel = async id => {
    await shown('.advisor-switch select:enabled');
    await evaluate(`(() => {
      const select = document.querySelector('.advisor-switch select');
      select.value = ${JSON.stringify(id)};
      select.dispatchEvent(new Event('change', {bubbles:true}));
    })()`);
    await until('selected advisor model', () => evaluate(`window.ra3.getAdvisor().then(state =>
      state.active === ${JSON.stringify(id)} && document.querySelector('.advisor-switch select:enabled')?.value === state.active)`));
    assert.equal(JSON.parse(await readFile(join(config, 'advisor.json'), 'utf8')).active, id);
    assert.ok(await evaluate(`!!document.querySelector('.battle-nav nav [aria-current=page]') &&
      !document.querySelector('.advisor-form, .advisor-settings, [aria-label="配置战局参谋"]')`));
    if (id === 'off') await checkOff();
    else await shown('.field-composer textarea:enabled');
  };
  let firstModel;
  const questions = [];
  const model = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      questions.push(JSON.parse(JSON.parse(body).messages.at(-1).content));
      // Even an answer matching the exact command grammar must remain read-only.
      const content = JSON.stringify({ answer: '让 1 组坚守阵地', evidence: ['army'] });
      res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }));
    });
  });
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  try {
    const config = { protocol: 'chat-completions', model: 'demo-advisor', output: 'json',
      endpoint: 'http://127.0.0.1:' + model.address().port + '/chat/completions' };
    const save = model => evaluate(`window.ra3.requestAdvisor({type:'save', config:${JSON.stringify(model)}}).then(r => r.ok && r.state.active)`);
    firstModel = await save(config);
    const secondModel = await save({ ...config, model: 'demo-backup' });
    assert.ok(firstModel && secondModel && firstModel !== secondModel);
    await shown('.advisor-switch select');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.advisor-switch option')].map(o => o.value)"),
      ['off', firstModel, secondModel]);
    await selectModel('off');
    await selectModel(secondModel);
    await selectModel(firstModel);
    assert.equal(await evaluate("document.querySelector('.field-composer .group-index').textContent"), '2');
    await click('敌方动向');
    await until('validated model reply', () => evaluate(`
      document.querySelector('.chat-line:last-child details')?.parentElement.querySelector('p').textContent === '让 1 组坚守阵地'`));
    assert.deepEqual(questions.map(q => q.question), ['敌方动向']);
    assert.ok(questions[0].evidence.some(e => e.id === 'enemy'));
    assert.equal(await evaluate("!!document.querySelector('.field-confirm, .field-suggestions button:enabled')"), false);
    await selectModel('off');
    await selectModel(firstModel);
    assert.ok(await evaluate("!document.querySelector('.chat-line details')"));
    console.log('In-match model selection, persisted off, read-only answer and cooldown passed on loopback.');
  } finally {
    model.close();
    model.closeAllConnections();
  }
  await evaluate(`(() => {
    const input = document.querySelector('.field-composer textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '跨页草稿');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const checkDraft = async () => {
    await shown('.field-composer textarea');
    assert.equal(await evaluate("document.querySelector('.field-composer textarea').value"), '跨页草稿');
  };
  await click('战场数据');
  await shown('.field-data [aria-label="我方单位"] .unit-group-trigger');
  await shown('.field-enemies .unit-group-trigger');
  const checkPortraits = () => until('loaded field portraits', () => evaluate(`(() => {
    const slots = [...document.querySelectorAll('.field-data .unit-group-trigger .object-portrait')];
    return slots.length > 0 && slots.every(slot => slot.querySelector('img')?.naturalWidth > 0);
  })()`));
  await checkPortraits();
  assert.equal(await evaluate("document.querySelector('.field-enemies .units h2 .number').textContent"), '2');
  await click('建筑');
  await shown('.field-data [aria-label="我方建筑"] .unit-group-trigger');
  await checkPortraits();
  const buildings = await evaluate("document.querySelector('.field-enemies').textContent");
  assert.match(buildings, /帝国建造场/);
  assert.doesNotMatch(buildings, /瞬息发电机/);
  await click('运行日志');
  await click('采集');
  assert.ok(await evaluate("!!document.querySelector('.runtime-log .squad-report') && !document.querySelector('.squad-report button')"));
  await shown('.runtime-lines [data-kind="sample"]');
  assert.equal(await evaluate(`document.querySelectorAll('.runtime-lines [data-kind]:not([data-kind="sample"])').length`), 0);
  await click('指挥中心');
  await checkDraft();
  assert.equal(await mode(), 'observe');
  console.log('Sidebar, group selection, advisor draft, visible enemy data and log filter passed.');
  const verifyDemo = async () => {
    assert.equal(await evaluate("window.ra3.getFeed().then(f => f.status?.source)"), 'demo');
    assert.equal((await read('/v1/status'))?.source, 'demo');
  };
  await verifyDemo();
  await selectModel('off');
  await evaluate("document.querySelector('.group-rows button').click()");
  await click('坚守阵地');
  await shown('.field-confirm button:disabled');
  assert.ok(await evaluate(`(() => {
    const button = document.querySelector('.field-groups .field-confirm button');
    const {x,y,width,height} = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  })()`), 'Manual order confirmation should be visible with the advisor off');
  assert.equal((await read('/sound'))?.backgroundEnabled, false);
  await click('启用自动指挥');
  await until('control enabled', async () => await mode() === 'control');
  await checkSound(true);
  console.log('Bot startup, manual sound override and sound on entering control passed.');
  await shown('.field-confirm button:enabled[data-tone=primary]');
  await verifyDemo();
  await click('确认下达');
  await until('manual receipt', () => evaluate(
    "document.querySelector('.order-receipt')?.textContent.includes('「坚守阵地」已受理 1/1')"));
  await click('关闭指令回执');
  await checkOff();
  await selectModel(firstModel);
  await click('运行日志');
  await click('指令');
  await until('manual command in the log', () => evaluate(
    "document.querySelector('.runtime-lines')?.textContent.includes('手动')"));
  await click('指挥中心');
  await click('停止开火');
  await shown('.field-confirm');
  await click('仅观察');
  await until('proposal withdrawn', () => evaluate(
    "window.ra3.getAgentStatus().then(s => s.mode === 'observe' && !document.querySelector('.field-confirm'))"));
  await verifyDemo();
  await click('启用自动指挥');
  await until('control restored', async () => await mode() === 'control');
  console.log('Observation guard, manual handoff, receipt, log and proposal withdrawal passed.');
  assert.equal(await evaluate("window.ra3.requestBot({type:'record', id:'allied-baseline',matchId:'wrong'}).then(r=>r.ok)"), false);
  assert.deepEqual(await recordedClip(), firstClip);
  assert.equal(await mode(), 'control');
  await click('结束录制');
  await shown('.match-record[aria-pressed=false]');
  await delay(650);
  assert.equal(await evaluate('window.ra3.getBotLibrary().then(s => !!s.recording)'), false);
  assert.equal(await mode(), 'control');
  await click('开始录制');
  const secondClip = await recordedClip();
  assert.notEqual(secondClip.file, firstClip.file);
  assert.equal(secondClip.matchId, firstClip.matchId);
  console.log('Started two independent recordings without interrupting automatic control.');

  // The same home selected via the environment must wake the --user-data-dir
  // instance. A second launch must not consume --bot or restart the session.
  const savedBots = await readFile(robots, 'utf8');
  await promisify(execFile)(executable, [...desktopArgs, '--bot=' + script], {
    env: { ...process.env, RA3_AGENT_HOME: sandbox }, timeout: 8000, windowsHide: true,
  });
  assert.equal(await readFile(robots, 'utf8'), savedBots);
  assert.equal(await evaluate('window.ra3.getBotLibrary().then(s => s.activeId)'), 'allied-baseline');
  assert.deepEqual(await recordedClip(), secondClip);
  assert.equal(await mode(), 'control');
  console.log('Duplicate launch exited without changing the active bot, control or recording.');

  await verifyDemo();
  const observed = await read('/v1/snapshot');
  assert.equal(observed.matchId, secondClip.matchId);
  assert.ok(observed.sequence > 0);
  const conflict = await fetch(address + '/v1/control', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'acquire', matchId: observed.matchId }),
    redirect: 'error', signal: AbortSignal.timeout(2000),
  });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).reason, 'control_busy');
  await until('the next observed demo snapshot', async () => {
    const next = await read('/v1/snapshot');
    return next?.matchId === observed.matchId && next.sequence > observed.sequence;
  });
  assert.equal(await mode(), 'control');
  assert.deepEqual(await recordedClip(), secondClip);
  console.log('Electron kept control and recording while a second client observed and was denied control.');
  assert.ok((await evaluate("window.ra3.requestBot({type:'select', id:'hello-bot'})")).ok);
  await click('对战中心');
  await checkHome();
  await click('机器人');
  await shown('.bot-active-hint button:enabled');
  await checkBotTools(false);
  await evaluate("document.querySelector('.bot-active-hint button').click()");
  await until('active robot selected', () => evaluate(
    "document.querySelector('.bot-heading h2')?.textContent === " + JSON.stringify(label)));
  assert.ok(await evaluate(
    "window.ra3.getBotLibrary().then(s => s.selectedId === s.activeId && s.activeId === 'allied-baseline')"));
  await checkBotTools(false);
  assert.equal(await mode(), 'control');
  assert.equal(await evaluate('window.ra3.getBotLibrary().then(s => s.recording?.file)'), secondClip.file);
  await click('返回对战');
  await checkDraft();
  await click('打开地图');
  await shown('.command-board[data-expanded=true] .match-map-viewport');
  await checkGroupPixels();
  await shown('.match-map-stage canvas');
  assert.ok(await evaluate(`(() => {
    const layer = document.querySelector('canvas.map-overlay');
    if (!layer || !layer.getContext('2d') || layer.tabIndex !== 0) return false;
    layer.focus();
    return document.activeElement === layer;
  })()`));
  await shown('.match-map-object strong');
  assert.ok(await evaluate(`(() => {
    const layer = document.querySelector('canvas.map-overlay');
    const name = document.querySelector('.match-map-object strong').textContent;
    return name.length > 0 && layer.getAttribute('aria-label').includes(name);
  })()`));
  await evaluate("document.querySelector('canvas.map-overlay').blur()");
  await click('暂停');
  await until('paused from map', async () => await mode() === 'paused');
  await click('收起地图');
  await click('对战中心');
  await click('机器人');
  await checkBotTools(false);
  await click('返回对战');
  assert.equal(await mode(), 'paused');
  console.log('Allied setup, map pause and recording across navigation passed.');
  await until('stale controls', () => evaluate(`
    !!document.querySelector('.stale-note') && document.querySelector('.field-composer textarea')?.disabled &&
    !document.querySelector('.map-group, .field-confirm, .group-actions button:enabled, .field-data .unit-action-button, .field-data .building-trigger')`), 45000);
  assert.ok(await evaluate("!document.querySelector('.broadcasts').textContent.includes('不再可见')"));
  console.log('Visible enemies grouped and lost sight messages suppressed.');
  const finished = await until('history before the next game', async () => {
    const ended = await evaluate(`(async () => {
      const feed = await window.ra3.getFeed();
      if (feed.status?.gamePhase !== 'menu') return;
      const library = await window.ra3.getBotLibrary();
      return library.activeId === 'allied-baseline' && !library.recording;
    })()`);
    const rows = await readHistory();
    if (ended && rows.length) return rows;
  }, 20000);
  assert.equal(finished.length, 1);
  assert.equal(finished[0].id, firstClip.matchId);
  assert.equal(finished[0].interrupted, false);
  assert.deepEqual(finished[0].clips, [firstClip, secondClip]);
  assert.ok(await evaluate(`window.ra3.requestBot({type:'view-recording',file:${JSON.stringify(secondClip.file)}})
    .then(r => r.ok && r.frames.length > 0 && r.frames.every(f => f.matchId === ${JSON.stringify(firstClip.matchId)}))`));
  console.log('Finished match saved and played from history at the menu with the bot still running.');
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
  await until('fresh match resumes automatic control', async () => await mode() === 'control');
  const nextClip = await recordedClip();
  assert.notEqual(nextClip.matchId, firstClip.matchId);
  assert.equal(nextClip.matchId, phases.at(-1)[1]);
  const archived = clip => clip.file + '.br';
  const expected = [archived(firstClip), archived(secondClip), nextClip.file].sort();
  await until('two verified archives and one active recording', async () =>
    (await readdir(recordings)).sort().join() === expected.join());
  const rows = brotliDecompressSync(await readFile(join(recordings, archived(secondClip)))).toString('utf8');
  const steps = rows.trim().split('\n').map(line => JSON.parse(line)).filter(row => row.snapshot);
  assert.equal(steps.filter(row => row.snapshot.terrain).length, 1);
  assert.equal(steps[0].snapshot.terrain.name, '演示地图');
  assert.ok(steps.some(row => row.reuseTerrain && row.snapshot.capabilities.moveTo));
  const end = JSON.parse(rows.trim().split('\n').at(-1));
  assert.equal(end.type, 'match_end');
  assert.equal(end.matchId, firstClip.matchId);
  console.log('Manual stop and match exit compressed both clips while the next match recorded separately.');
  await shown('.field-composer textarea:enabled');
  assert.equal(await evaluate("document.querySelector('.field-composer textarea').value"), '');
  assert.equal(await evaluate("document.querySelectorAll('.chat-line, .field-confirm').length"), 0);
  const records = await readFile(historyFile, 'utf8');
  assert.equal(await evaluate("localStorage.getItem('desktop-observations')"), 'untouched');
  assert.equal(JSON.parse(records)[0].id, phases[first][1]);
  assert.equal(JSON.parse(records)[0].bot, label);
  assert.deepEqual(JSON.parse(records)[0].clips, [firstClip, secondClip]);
  assert.ok(JSON.parse(records).every(row => !row.events?.length));
  assert.doesNotMatch(records, /发现敌方|不再可见|瞬息发电机/);
  assert.doesNotMatch(records, /跨页草稿/);
  console.log('Demo menu, loading, stale controls, exit, saved summary and clean new match passed.');
  await click('对战中心');
  await click('对战记录');
  await checkHistory();
  await click('回放 1');
  await shown('.bot-review input[type=range]');
  assert.ok(await evaluate("!document.querySelector('.bot-review').innerText.includes('当前策略预测')"));
  assert.equal(await mode(), 'control');
  await shown('.desktop-replay [data-page=replay] .review-map');
  assert.ok(await evaluate("!document.querySelector('.app-sidebar, .battle-bar')"));
  await click('返回对战');
  await click('停止机器人');
  await until('bot stopped without closing demo', () => evaluate(
    "window.ra3.getBotLibrary().then(s => s.ownedLauncher === 'demo' && !s.activeId)"));
  await until('manual match', () => evaluate("document.querySelector('.battle-bar')?.innerText.includes('手动对局')"));
  await shown('.field-composer textarea:enabled');
  assert.equal(await evaluate("!!document.querySelector('.group-actions button:enabled, .field-confirm')"), false);
  await click('战场数据');
  await click('单位');
  await shown('.field-data [aria-label="我方单位"] .unit-group-trigger');
  await evaluate(`document.querySelector('.field-data [aria-label="我方单位"] .unit-group-trigger').click()`);
  await click('操作');
  await shown('.unit-control .unit-action-button:enabled');
  await verifyDemo();
  const before = await read('/v1/snapshot');
  const activeProtocol = before.player.protocols.find(p => p.state === 'active');
  const passenger = before.units.find(unit => unit.containment);
  const switchable = before.units.find(unit => unit.control?.alternate === false && !unit.containment);
  const barracks = before.buildings.find(building => building.instanceId === 'demo-barracks-east');
  assert.ok(activeProtocol && passenger && switchable && barracks);
  const changeMode = { unitId: switchable.control.instanceId, action: { type: 'set_mode', alternate: true } };
  let minimumSequence = before.sequence;
  for (const [method, body] of [
    ['orderUnit', changeMode],
    ['orderUnit', changeMode],
    ['orderUnit', { unitId: passenger.control.instanceId, action: { type: 'unload' } }],
    ['orderBuilding', { buildingId: barracks.instanceId, action: { type: 'train', typeId: 'Peacekeeper', count: 5 } }],
    ['orderPlayer', { action: { type: 'activate_protocol', protocolId: activeProtocol.id } }],
  ]) {
    const request = JSON.stringify({ matchId: before.matchId, ...body });
    const result = await evaluate(`window.ra3.${method}(${request})`);
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(result.receipt.status, 'applied');
    assert.ok(result.receipt.sequence > minimumSequence);
    minimumSequence = result.receipt.sequence;
  }
  const after = await read('/v1/snapshot');
  assert.equal(after.matchId, before.matchId);
  assert.ok(after.sequence >= minimumSequence);
  assert.equal(after.units.find(u => u.control?.instanceId === changeMode.unitId).control.alternate, true);
  assert.ok(!after.units.find(u => u.control?.instanceId === passenger.control.instanceId).containment);
  assert.ok(after.buildings.find(b => b.instanceId === barracks.instanceId).production.length >= 5);
  assert.equal(after.player.protocols.find(p => p.id === activeProtocol.id).state, 'cooling_down');
  console.log('Demo unit, building and player orders passed through IPC, HTTP, receipts and fresh snapshots.');
  await click('指挥中心');
  assert.ok(await evaluate(`(async () => {
    const s = await window.ra3.getAgentStatus();
    if (!s.matchId || !s.canObserve || s.bot || s.canControl || s.mode !== 'paused') return false;
    for (const mode of ['observe', 'control']) {
      if ((await window.ra3.setAgentMode(mode, s.matchId)).mode !== 'paused') return false;
    }
    return !/仅观察|自动指挥|内置小队/.test(document.querySelector('.battle-bar').innerText);
  })()`));
  assert.equal((await read('/sound'))?.backgroundEnabled, true);
  await disableSound();
  await click('选择机器人');
  await checkHome();
  assert.equal(await autoControl(), true);
  assert.equal(await autoRecord(), true);
  await click('启动后自动录制');
  assert.equal(await autoRecord(), false);
  await click('启动后自动指挥');
  assert.equal(await autoControl(), false);
  await click('启动观察');
  await until('running bot before exit', () => evaluate(
    "window.ra3.getBotLibrary().then(s => s.activeId === 'allied-baseline')"));
  await until('observation decision', () => evaluate(
    "window.ra3.getAgentStatus().then(s => s.bot?.sequence !== undefined && s.canControl)"));
  await delay(500);
  assert.equal(await mode(), 'observe');
  assert.equal(await evaluate('window.ra3.getBotLibrary().then(s => !!s.recording)'), false);
  assert.deepEqual((await readdir(recordings)).sort(), [firstClip, secondClip, nextClip].map(archived).sort());
  console.log('Automatic control resumed on the next match and stayed off after unchecking.');
  await checkSound(true);
  await click('运行日志');
  await verifyDemo();
  if (nativeAvailable) {
    await click('结束演示');
    await waitForMode('native');
    await until('saved native mode', () => evaluate("localStorage.getItem('desktop-demo') === 'false'"));
  } else {
    await click('停止机器人');
    await click('对战中心');
  }
  await shown('#battle-bot:enabled');
  assert.equal(await evaluate("window.ra3.getBotLibrary().then(s => !!s.activeId)"), false);
  const latest = await until('history saved on exit', async () => {
    const [row] = await readHistory();
    if (!nativeAvailable || row.id === nextClip.matchId) return row;
  });
  assert.equal(latest.interrupted, false);
  await checkHome();
  assert.equal(await autoControl(), false);
  assert.equal(await autoRecord(), false);
  const replayMetrics = () => evaluate(`(() => {
    const input = document.querySelector('.review-progress input');
    return [input.max, input.value, document.querySelectorAll('.review-intel .broadcasts li').length];
  })()`);
  await click('设置');
  await changeLanguage('en-US');
  await click('Match History');
  await click('Replay 1');
  await shown('.bot-review input[type=range][aria-label="Replay progress"]');
  await click('Next frame');
  await until('English replay advances a frame', () => evaluate("document.querySelector('.review-progress input').valueAsNumber > 0"));
  await shown('.review-intel .broadcasts li button');
  const englishReplay = await replayMetrics();
  await click('Back to Match History');
  await click('Settings');
  await changeLanguage('zh-CN');
  await click('对战记录');
  await shown('.history-page input[type=search]');
  assert.ok(await evaluate("!document.querySelector('.history-row details, .history-row ol')"));
  assert.ok(await evaluate(`[...document.querySelectorAll('.history-summary strong')]
    .some(bot => bot.innerText === ${JSON.stringify(label)})`));
  await shown('.history-clips button:enabled');
  assert.equal(await evaluate("document.querySelectorAll('.history-clips button').length"), nativeAvailable ? 3 : 2);
  if (nativeAvailable) {
    assert.deepEqual(latest.clips, [nextClip]);
    await click('回放');
    await shown('.bot-review input[type=range]');
    await click('返回对战记录');
  }
  await click('回放 1');
  await shown('.bot-review input[type=range]');
  await shown('.bot-review button:enabled');
  await click('下一帧');
  assert.ok(await evaluate("document.querySelector('.bot-review input[type=range]').valueAsNumber > 0"));
  await shown('.review-map canvas.replay-overlay[role=img][aria-label]');
  await until('painted replay marker', () => evaluate(`(() => {
    // Locate a painted friendly marker, independent of map scaling or device pixel ratio.
    const overlay = document.querySelector('canvas.replay-overlay');
    const viewport = document.querySelector('.replay-viewport');
    const box = overlay.getBoundingClientRect();
    const rgb = getComputedStyle(document.querySelector('.review-legend i')).backgroundColor.match(/[0-9]+/g).map(Number);
    if (!overlay.width || !overlay.height) return false;
    const { data, width, height } = overlay.getContext('2d').getImageData(0, 0, overlay.width, overlay.height);
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] !== 255 || data[i] !== rgb[0] || data[i + 1] !== rgb[1] || data[i + 2] !== rgb[2]) continue;
      viewport.dispatchEvent(new PointerEvent('pointermove', {
        bubbles:true, pointerType:'mouse',
        clientX:box.left + (i / 4 % width + .5) * box.width / width,
        clientY:box.top + (Math.floor(i / 4 / width) + .5) * box.height / height
      }));
      return true;
    }
    return false;
  })()`));
  await shown('.review-tooltip[role=tooltip] strong');
  assert.ok(await evaluate(`(() => {
    const name = document.querySelector('.review-tooltip strong').innerText.trim();
    const info = document.querySelector('.review-tooltip span')?.innerText.trim();
    const description = document.querySelector('canvas.replay-overlay').getAttribute('aria-description');
    return !!name && !!info && description.split('\\n').some(row => row.includes(name) && row.includes(info));
  })()`));
  await evaluate("document.querySelector('.replay-viewport').dispatchEvent(new PointerEvent('pointerout',{bubbles:true,relatedTarget:document.body}))");
  await until('replay tooltip cleared', () => evaluate("!document.querySelector('.review-tooltip')"));
  await shown('.review-intel .broadcasts li button');
  assert.ok(await alignedBroadcasts('.review-intel .broadcasts'));
  assert.deepEqual(await replayMetrics(), englishReplay);
  assert.equal(await evaluate("document.querySelectorAll('.review-trends .trend-plot').length"), 3);
  const position = await evaluate("document.querySelector('.review-progress input').value");
  await click('决策详情');
  await shown('.review-analysis');
  assert.equal(await evaluate("document.querySelector('.review-progress input').value"), position);
  assert.ok(await evaluate(`(() => {
    const map = document.querySelector('.review-map').getBoundingClientRect();
    const controls = document.querySelector('.review-transport').getBoundingClientRect();
    return !document.querySelector('.app-sidebar') && map.left < 50 && map.width > innerWidth * 0.5 &&
      map.height > innerHeight * 0.5 && controls.bottom <= innerHeight + 1;
  })()`));
  await click('战场播报');
  await click('上一帧');
  await until('seek to the first frame', () => evaluate(`
    document.querySelector('.review-progress input').valueAsNumber === 0 &&
    document.querySelector('.review-transport [aria-label=上一帧]').disabled`));
  socket.send(JSON.stringify({ id: ++nextId, method: 'Page.bringToFront' }));
  await evaluate('new Promise(resolve => requestAnimationFrame(() => resolve(true)))');
  await click('播放');
  await until('replay enters playback', () => evaluate(
    "document.querySelector('.review-transport [data-tone=primary]').innerText.trim() === '暂停'"));
  await until('playback advances', () => evaluate(`new Promise(resolve => requestAnimationFrame(() =>
    resolve(document.querySelector('.review-progress input').valueAsNumber > 0)))`));
  await click('暂停');
  await evaluate("document.querySelector('.review-intel .broadcasts li:last-child button').click()");
  assert.equal(await evaluate("document.querySelector('.review-progress input').value"), '0');
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
  await shown('.app-sidebar [aria-current=page][aria-label=对战记录]');
  assert.equal(await evaluate('document.activeElement.innerText.trim()'), '回放 1');
  await click('回放 2');
  await shown('.bot-review input[type=range]');
  assert.equal(await evaluate("document.querySelector('.bot-review input[type=range]').value"), '0');
  await click('决策详情');
  await shown('.review-analysis');
  assert.ok(await evaluate("document.querySelector('.review-analysis').innerText.includes('原始决策')"));
  assert.ok(await evaluate("!document.querySelector('.review-analysis').innerText.includes('当前策略预测')"));
  await click('返回对战记录');
  await checkHistory();
  assert.equal(await evaluate('document.activeElement.innerText.trim()'), '回放 2');
  assert.equal(await evaluate("window.ra3.getBotLibrary().then(s=>s.selectedId)"), 'allied-baseline');
  assert.equal(await evaluate("window.ra3.getBotLibrary().then(s=>s.activeId)"), null);
  assert.equal(await evaluate(`window.ra3.requestBot({type:'replay',id:'allied-baseline',file:'${firstClip.file}'}).then(r=>r.ok)`), false);
  assert.equal(await evaluate("window.ra3.requestBot({type:'view-recording',file:'../robots.json'}).then(r=>r.ok)"), false);
  console.log('Direct history playback, aligned broadcast rows, frame navigation and focus restoration passed.');
  await click('对战中心');
  await checkHome();
  console.log('Home stays focused on setup and match history remains accessible from the sidebar.');
  await click('设置');
  if (nativeAvailable) {
    await shown('.demo-switch:enabled[aria-checked=false]');
    await evaluate("document.querySelector('.demo-switch').click()");
    await waitForMode('demo');
    await click('对战中心');
    await until('idle demo match', async () => (await read('/v1/status'))?.gamePhase === 'in_match');
    await checkHome();
    assert.ok(await evaluate(`window.ra3.requestAdvisor({type:'select', id:${JSON.stringify(firstModel)}}).then(r => r.ok)`));
    await delay(400);
    assert.equal(await evaluate("window.ra3.getAdvisor().then(s => s.view)"), null);
    await click('设置');
    await shown('.demo-switch:enabled[aria-checked=true]');
    await evaluate("document.querySelector('.demo-switch').click()");
    await waitForMode('native');
    assert.deepEqual((await readHistory())[0], latest);
  } else {
    await shown('.demo-switch:disabled[aria-checked=true]');
  }
  console.log('Independent bot stop, mode switching and idle demo history passed.');
} finally {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ id: 999999, method: 'Browser.close' }));
    await Promise.race([children[0].done, delay(6000, undefined, { ref: false })]);
    socket.close();
  }
  for (const { child } of children.toReversed()) if (child.exitCode === null) child.kill();
  await Promise.allSettled(children.map(({ done }) => done));
  await rm(sandbox, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}
assert.equal(children[0].child.exitCode, 0);
assert.equal(await read('/v1/status'), null, 'Quitting Electron must close its own Bridge');
