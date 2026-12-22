import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, statSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const port = 38133;
const address = 'http://127.0.0.1:' + port;
const cli = resolve('framework/runner/dist/cli.cjs');
const binary = 'ra3-agent-launcher' + (process.platform === 'win32' ? '.exe' : '');

function launcherPath(path) {
  if (path) return statSync(path).isDirectory() ? resolve(path, 'resources', 'launcher', binary) : resolve(path);
  const builds = ['release', 'debug'].map(profile => resolve('apps/launcher/target', profile, binary));
  return builds.find(existsSync);
}

// Refuse even a non-HTTP listener, and wait for our own child to bind before reading the port.
const probe = createServer();
probe.listen({ host: '127.0.0.1', port, exclusive: true });
await once(probe, 'listening');
await new Promise(resolve => probe.close(resolve));
const launcher = launcherPath(process.argv[2]);
assert.ok(
  launcher && existsSync(launcher),
  'Build the Launcher or supply its path or the unpacked RA3-Agent directory.',
);
assert.ok(existsSync(cli), 'Build the Bot Runner first.');

const sandbox = await mkdtemp(join(tmpdir(), 'ra3-control-demo-'));
const script = join(sandbox, 'control.cjs');
const children = [];
function start(name, file, args) {
  const child = spawn(file, args, {
    cwd: sandbox,
    env: { ...process.env, RA3_AGENT_HOME: sandbox },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const run = { name, child, stderr: '', closed: false };
  children.push(run);
  child.on('error', error => {
    run.error = error;
  });
  child.stderr.setEncoding('utf8').on('data', text => {
    run.stderr = (run.stderr + text).slice(-4000);
  });
  createInterface({ input: child.stdout }).on('line', line => {
    if (file === launcher) {
      if (line.includes('listening at ' + address)) run.listening = true;
      return;
    }
    try {
      const row = JSON.parse(line);
      if (row.mode) run.status = row;
      if (row.intent) run.order = row;
    } catch (error) {
      run.error = error;
    }
  });
  run.done = new Promise(resolve =>
    child.once('close', () => {
      run.closed = true;
      resolve();
    }),
  );
  return run;
}

function running(run) {
  if (run.error) throw run.error;
  if (run.closed || run.child.exitCode !== null || run.child.signalCode) {
    throw new Error(run.name + ' exited unexpectedly. ' + run.stderr);
  }
  return run;
}

async function until(label, check) {
  const deadline = performance.now() + 15000;
  while (performance.now() < deadline) {
    running(children[0]);
    const value = await check();
    if (value) return value;
    await delay(100);
  }
  throw new Error('Timed out waiting for ' + label);
}

async function expectExit(run, reason, lease) {
  let renewAt = performance.now() + 1000;
  await until(run.name + ' to exit with ' + reason, async () => {
    if (lease && performance.now() >= renewAt) {
      assert.deepEqual(await request('control', { action: 'renew', ...lease }), lease);
      renewAt = performance.now() + 1000;
    }
    return run.closed;
  });
  assert.ok(run.child.exitCode > 0, run.name + ' should exit with a nonzero code. ' + run.stderr);
  assert.ok(run.stderr.includes(reason), run.name + ' should report ' + reason + '. ' + run.stderr);
}

async function request(path, body, status = 200, token) {
  running(children[0]);
  const headers = { 'Content-Type': 'application/json' };
  if (token !== undefined) headers['X-RA3-Control'] = token;
  const response = await fetch(address + '/v1/' + path, {
    method: body ? 'POST' : 'GET',
    headers,
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(3000),
  });
  const text = await response.text();
  assert.equal(response.status, status, path + ' returned ' + response.status + ' ' + text.slice(0, 200));
  return text ? JSON.parse(text) : undefined;
}

async function stop({ child, done, closed }) {
  if (closed) return;
  child.kill();
  const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
  await done;
  clearTimeout(timer);
}

try {
  const bridge = start('Launcher', launcher, ['--demo']);
  await until('the isolated Launcher', () => bridge.listening);
  const matchId = await until('a fresh demo match', async () => {
    const status = await request('status');
    assert.equal(status.source, 'demo');
    return status.gamePhase === 'in_match' && status.snapshotState === 'fresh' && status.matchId;
  });
  const unitId = 'starting-0';
  await writeFile(
    script,
    `
    module.exports = class {
      static apiVersion = 1;
      onStep(frame) {
        if (frame.source !== 'demo' || frame.matchId !== ${JSON.stringify(matchId)}) throw Error('Unexpected match');
        if (frame.mode === 'control' && frame.units.some(u => u.id === '${unitId}' && u.available && u.stance === 'guard')) {
          return { type: 'hold_ground', unitId: '${unitId}' };
        }
      }
    };
  `,
  );

  const controller = name => start(name, process.execPath, [cli, script, '--control']);
  const a = controller('Controller A');
  await until(
    'A to confirm its demo order',
    () =>
      running(a).status?.mode === 'control' &&
      a.order?.intent.matchId === matchId &&
      a.order.update.state === 'confirmed',
  );
  await expectExit(controller('Controller B'), 'control_busy');
  const observer = start('Observer', process.execPath, [cli, script]);
  const observing = () =>
    running(observer).status?.mode === 'observe' &&
    observer.status.matchId === matchId &&
    observer.status.bot?.sequence;
  await until('an independent observer', observing);
  running(a);

  const order = { matchId, unitId, action: { type: 'set_stance', stance: 'hold_fire' } };
  const denied = async token => {
    assert.deepEqual(await request('unit-command', order, 409, token), { reason: 'control_lost' });
  };
  await denied();
  await denied('');
  const conflict = await request('control', { action: 'acquire', matchId }, 409);
  assert.equal(conflict.reason, 'control_busy');
  assert.ok(conflict.conflictId);
  await denied(conflict.conflictId);
  const takeover = { action: 'take_over', matchId, conflictId: conflict.conflictId };
  const lease = await request('control', takeover);
  assert.equal(lease.matchId, matchId);
  assert.ok(lease.leaseId);
  assert.deepEqual(await request('control', takeover, 409), { reason: 'control_lost' });
  const receipt = await request('unit-command', order, 200, lease.leaseId);
  assert.ok(Number.isSafeInteger(receipt.sequence) && receipt.sequence > 0);
  await expectExit(a, 'control_lost', lease);
  await request('control', { action: 'release', ...lease }, 204);
  assert.deepEqual(await request('control', takeover, 409), { reason: 'control_lost' });
  order.action.stance = 'guard';
  await denied(lease.leaseId);
  const snapshot = await request('snapshot');
  assert.equal(snapshot.matchId, matchId);
  assert.equal(snapshot.units.find(unit => unit.control?.instanceId === unitId)?.control.stance, 'hold_fire');
  await until('observer to follow the takeover', () => observing() >= receipt.sequence);
  assert.equal(observer.order, undefined);

  const crashed = controller('Controller C');
  await until(
    'C to start controlling',
    () => running(crashed).status?.mode === 'control' && crashed.status.bot?.sequence,
  );
  crashed.child.kill('SIGKILL');
  await crashed.done;
  const blocked = await request('control', { action: 'acquire', matchId }, 409);
  assert.equal(blocked.reason, 'control_busy');
  await delay(5200);
  const recovered = await request('control', { action: 'acquire', matchId });
  assert.notEqual(recovered.leaseId, lease.leaseId);
  await request('control', { action: 'release', ...recovered }, 204);
  console.log(
    'Demo verified exclusive control, independent observation, explicit takeover, released-token rejection and recovery after a crash.',
  );
} finally {
  await Promise.all(children.slice(1).map(stop));
  if (children[0]) await stop(children[0]);
  await rm(sandbox, { recursive: true, force: true });
}
