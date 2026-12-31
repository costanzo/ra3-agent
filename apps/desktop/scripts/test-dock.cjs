// Windows smoke test. Exercise real WebContentsView transfers without touching a game or Bridge.
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { mkdirSync } = require('node:fs');
const { resolve } = require('node:path');
const { PassThrough } = require('node:stream');
const { mock } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BaseWindow, Menu, screen } = require('electron');

const profile = resolve(__dirname, '../dist/tests/dock-profile');
mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);
const feed = {
  connection: 'connected',
  status: {
    gamePhase: 'in_match',
    source: 'native',
    matchId: 'test',
    buildSupport: 'supported',
    captureHealth: { pid: 1 },
  },
};

async function check() {
  if (process.platform !== 'win32') return console.log('Skipping Windows dock test.');
  Menu.setApplicationMenu(null);
  const { workArea, scaleFactor } = screen.getPrimaryDisplay();
  if (workArea.width < 1100 || workArea.height < 720) throw Error('Test needs a 1100 × 720 logical work area.');
  const pixels = [workArea.x, workArea.y, workArea.width, workArea.height, 710, 500].map(n =>
    Math.round(n * scaleFactor),
  );
  mock.method(require('node:child_process'), 'spawn', (path, args) => {
    assert.equal(path, 'fixture');
    assert.deepEqual(args, ['--dock-game', '1']);
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    stdin.on('data', () => setImmediate(() => stdout.write('window ' + pixels.join(' ') + ' 1\n')));
    stdin.on('end', () => stdout.end());
    return Object.assign(new EventEmitter(), { stdin, stdout, stderr: new PassThrough() });
  });
  const { GameDock } = require('../dist/tests/game-dock.cjs');
  const { focusDesktop } = require('../dist/tests/single-instance.cjs');
  let host;
  const dock = new GameDock(
    { show: false, width: 860, height: 560 },
    {},
    async () => 'fixture',
    win => {
      host = win;
      host.setOpacity(0);
      host.setFocusable(false);
      host.setIgnoreMouseEvents(true);
      host.setSkipTaskbar(true);
    },
  );
  const contents = host.webContents;
  // The transparent, non-focusable fixture otherwise stays behind other apps
  // after restore and Chromium suspends its normal window's animation frames.
  dock.normal.setAlwaysOnTop(true);
  host.showInactive();
  await contents.loadURL('data:text/html,<body>Ready</body>');
  // A hidden host can have a valid outer rectangle but no client area during the transfer.
  const getSize = BaseWindow.prototype.getContentSize;
  mock.method(BaseWindow.prototype, 'getContentSize', function () {
    return this.isVisible() ? getSize.call(this) : [0, 0];
  });
  async function checkFrame(docked) {
    for (let i = 0; i < 60 && (host !== dock.normal) !== docked; i++) await delay(50);
    assert.equal(host !== dock.normal, docked);
    assert.equal(host.webContents, contents);
    assert.equal(contents.getBackgroundThrottling(), !docked);
    const [width, height] = host.getContentSize();
    assert.ok(width > 0 && height > 0);
    assert.deepEqual(host.contentView.children[0].getBounds(), { x: 0, y: 0, width, height });
    const frame = await contents.executeJavaScript(
      'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve([innerWidth, innerHeight, document.visibilityState]))))',
    );
    assert.equal(frame[2], 'visible');
    assert.ok(Math.abs(frame[0] - width) <= 1 && Math.abs(frame[1] - height) <= 1, 'Renderer did not resize');
  }
  for (const minimized of [false, true]) {
    if (minimized) {
      host.minimize();
      await delay(350);
      assert.ok(host.isMinimized());
    }
    dock.action('enter', feed);
    await checkFrame(true);
    host.minimize();
    await delay(350);
    assert.ok(host.isMinimized());
    focusDesktop(host);
    await checkFrame(true);
    assert.ok(!host.isMinimized() && !dock.normal.isVisible());
    dock.action('leave', feed);
    await checkFrame(false);
  }
  console.log('Dock and return painted without focus or manual resize.');
}

setTimeout(() => {
  console.error('Timed out waiting for a visible frame');
  app.exit(1);
}, 15000);
app
  .whenReady()
  .then(check)
  .then(
    () => app.exit(0),
    error => {
      console.error(error);
      app.exit(1);
    },
  );
