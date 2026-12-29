import { metadataBanner } from '../framework/scripts/bot-metadata.mjs';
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
import { checkExamples, checkExchange } from '../framework/scripts/check-bridge-contract.mjs';

checkExamples();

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

async function until(label, check, timeout = 15000) {
  const deadline = performance.now() + timeout;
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
  const data = text ? JSON.parse(text) : undefined;
  checkExchange('/v1/' + path, body, headers, response, data);
  return data;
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
  const map = await request('map');
  assert.equal(map.matchId, matchId);
  const { terrain } = map;
  const heightAt = (x, y) => terrain.elevations[(y / terrain.step) * terrain.columns + x / terrain.step];
  assert.ok(heightAt(2850, 2850) <= terrain.waterHeight);
  assert.ok(heightAt(3350, 2850) > terrain.waterHeight);
  await writeFile(
    script,
    metadataBanner({id:'control',name:'Control',version:'1.0.0',description:'Control demo',apiVersion:2}) + `
    module.exports = class {
      static apiVersion = 2;
      onStep(frame) {
        if (frame.source !== 'demo' || frame.matchId !== ${JSON.stringify(matchId)}) throw Error('Unexpected match');
        if (frame.mode === 'control' && frame.capabilities.moveTo && frame.terrain?.name === ${JSON.stringify(terrain.name)}
          && frame.units.some(u => u.id === '${unitId}' && u.available && u.stance === 'guard')) {
          return { type: 'set_stance', stance: 'hold_ground', unitId: '${unitId}' };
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
  const wing = 'starting-2';
  const grouped = (order, members = [wing]) => ({ matchId, unitId, action: { type: 'group', members, order } });
  const stopGroup = grouped({ type: 'stop' });
  const building = {
    matchId,
    buildingId: 'demo-barracks-east',
    action: { type: 'train', count: 1, typeId: 'Peacekeeper' },
  };
  const player = { matchId, action: { type: 'activate_protocol', protocolId: 0x0a255943 } };
  const denied = async token => {
    for (const [path, body] of [
      ['unit-command', order],
      ['unit-command', stopGroup],
      ['building-command', building],
      ['player-command', player],
    ]) {
      assert.deepEqual(await request(path, body, 409, token), { reason: 'control_lost' });
    }
  };
  for (const path of ['move', 'native-unit-command', 'production', 'hud-action']) {
    await request(path, order, 404);
  }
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
  assert.deepEqual(await request('control', { action: 'renew', ...lease }), lease);
  assert.deepEqual(await request('control', takeover, 409), { reason: 'control_lost' });
  await denied(lease.leaseId.replaceAll('-', ''));
  for (const [path, body] of [
    ['control', ['release', matchId, lease.leaseId]],
    ['control', { action: 'release', matchId, leaseId: lease.leaseId.replaceAll('-', '') }],
    ['unit-command', [matchId, unitId, order.action]],
    ['unit-command', { ...order, matchId: matchId.replaceAll('-', '') }],
    ['unit-command', { ...order, action: ['set_stance', 'hold_fire'] }],
    ['unit-command', { ...order, action: { type: 'set_stance', stance: { hold_fire: null } } }],
    ['unit-command', { ...order, action: { type: 'move', target: [3200, 2800] } }],
    ['unit-command', { ...order, action: { type: 'move', target: { x: -1, y: 1 } } }],
    ['unit-command', { ...order, action: { type: 'use_ability', abilityId: 'return', target: ['none'] } }],
    ['unit-command', grouped({ type: 'stop' }, [])],
    ['unit-command', grouped({ type: 'stop' }, [wing, wing])],
    ['unit-command', grouped({ type: 'stop' }, Array.from({ length: 32 }, (_, i) => 'member-' + i))],
    ['unit-command', grouped({ type: 'move', mode: 'reverse', target: { x: 3200, y: 2800 } })],
    ['unit-command', grouped({ type: 'scatter', unitId })],
    ['unit-command', grouped(stopGroup.action)],
    ['building-command', { ...building, action: { ...building.action, typeId: '' } }],
    ['building-command', { ...building, action: { ...building.action, count: 2 } }],
    [
      'building-command',
      { ...building, action: { type: 'place', typeId: 'yard', position: { x: 1, y: 1, z: 65537 } } },
    ],
    ['building-command', { ...building, action: { type: 'pause', itemId: matchId.replaceAll('-', '') } }],
    ['player-command', { ...player, action: ['activate_protocol', player.action.protocolId] }],
  ]) {
    assert.deepEqual(await request(path, body, 400, lease.leaseId), { reason: 'invalid_request' });
  }
  const position = { x: 3700, y: 2800, z: 22 };
  for (const [path, body] of [
    [
      'unit-command',
      { ...order, action: { type: 'use_ability', abilityId: 'deploy', target: { type: 'position', ...position } } },
    ],
    ['building-command', { ...building, action: { type: 'place', typeId: '0x8ECE261C', position } }],
    ['player-command', { matchId, action: { type: 'select_protocol', protocolId: 3714862171 } }],
  ]) {
    assert.deepEqual(await request(path, body, 501, lease.leaseId), { reason: 'unsupported_source' });
  }
  const attack = { type: 'attack', playerId: 5, targetType: 'unit', targetId: 'enemy-infantry' };
  for (const targetId of [attack.targetId, 'missing']) {
    const outOfReach = { ...order, action: { ...attack, targetId } };
    assert.deepEqual(await request('unit-command', outOfReach, 422, lease.leaseId), { reason: 'target_unavailable' });
  }
  const contained = { matchId, unitId: 'starting-1', action: attack };
  assert.deepEqual(await request('unit-command', contained, 409, lease.leaseId), { reason: 'unit_contained' });
  const move = { type: 'move', target: { x: position.x, y: position.y } };
  assert.deepEqual(await request('unit-command', {
    ...order, action: { ...move, target: { x: 2850, y: 2850 } },
  }, 400, lease.leaseId), { reason: 'invalid_point' });
  await request('unit-command', { ...order, action: move }, 200, lease.leaseId);
  await request('unit-command', { ...order, action: attack }, 200, lease.leaseId);
  const tactical = (action, actor = unitId) =>
    request('unit-command', { matchId, unitId: actor, action }, 200, lease.leaseId);
  const target = { x: 3350, y: 2850 };
  for (const mode of ['attack', 'assault', 'force', 'reverse']) {
    await tactical({ type: 'move', mode, target }, 'starting-3');
  }
  const step = { type: 'move', unitId, target };
  await tactical({
    type: 'route', mode: 'waypoints',
    steps: [{ ...attack, unitId }, step, { ...step, mode: 'attack', target: move.target }],
  });
  await tactical({ type: 'route', mode: 'patrol', steps: [{ ...step, target: move.target }] });
  await tactical({ type: 'stop' });
  await tactical({ type: 'scatter' });
  await tactical({ type: 'route', mode: 'plan', steps: [step, { ...step, unitId: 'starting-2' }] });
  await tactical({ type: 'formation', members: ['starting-2'], columns: 2, angle: 0, target });
  const group = (await request('snapshot')).units;
  assert.equal(group.find(u => u.control?.instanceId === unitId).position.y, 2820);
  assert.equal(group.find(u => u.control?.instanceId === 'starting-2').position.y, 2880);

  const actors = sample => [unitId, wing].map(id => sample.units.find(u => u.control?.instanceId === id));
  const tankHealth = sample => sample.enemies.find(e => e.playerId === 5)
    .units.find(u => u.observationId === 'enemy-tank-0').health.current;
  const groupMove = { type: 'move', target };
  const groupAttack = { ...attack, targetId: 'enemy-tank-0' };
  const full = [wing, ...Array.from({ length: 30 }, (_, i) => 'missing-' + i)];
  for (const [body, status, reason] of [
    [grouped(groupMove, full), 409, 'unit_unavailable'],
    [grouped(groupMove, [wing, 'starting-1']), 409, 'unit_contained'],
    [grouped({ type: 'move', target: { x: 2850, y: 2850 } }), 400, 'invalid_point'],
    [grouped({ ...groupAttack, targetId: 'missing' }), 422, 'target_unavailable'],
    [grouped({ ...groupAttack, targetType: 'building' }), 501, 'unsupported_source'],
  ]) {
    assert.deepEqual(await request('unit-command', body, status, lease.leaseId), { reason });
  }
  const beforeGroup = await request('snapshot');
  assert.deepEqual(actors(beforeGroup).map(u => u.position.y), [2820, 2880]);
  let sequence = beforeGroup.sequence;
  const issueGroup = async action => {
    const receipt = await request('unit-command', grouped(action), 200, lease.leaseId);
    assert.equal(receipt.status, 'applied');
    assert.ok(Number.isSafeInteger(receipt.sequence) && receipt.sequence > sequence);
    const sample = await request('snapshot');
    assert.equal(sample.matchId, matchId);
    assert.equal(sample.freshness, 'fresh');
    assert.ok(sample.sequence >= receipt.sequence);
    sequence = sample.sequence;
    return sample;
  };
  for (const action of [groupMove, { ...move, mode: 'attack' }]) {
    for (const { position } of actors(await issueGroup(action))) {
      assert.deepEqual({ x: position.x, y: position.y }, action.target);
    }
  }
  // Only the leader and the wing are in range. A bad extra member cannot deal partial damage.
  assert.deepEqual(await request('unit-command', grouped(groupAttack, [wing, 'starting-6']), 422, lease.leaseId),
    { reason: 'target_unavailable' });
  assert.equal(tankHealth(await request('snapshot')), 315);
  assert.equal(tankHealth(await issueGroup(groupAttack)), 235);
  const stanced = await issueGroup({ type: 'set_stance', stance: 'aggressive' });
  assert.deepEqual(actors(stanced).map(u => u.control.stance), ['aggressive', 'aggressive']);
  const stopped = await issueGroup({ type: 'stop' });
  assert.deepEqual(actors(stopped).map(u => u.position), actors(stanced).map(u => u.position));
  for (const { position } of actors(await issueGroup({ type: 'scatter' }))) {
    assert.ok(Math.abs(Math.hypot(position.x - move.target.x, position.y - move.target.y) - 100) < 0.001);
  }

  await request('building-command', { ...building, action: { type: 'rally', target } }, 200, lease.leaseId);
  const receipt = await request('unit-command', order, 200, lease.leaseId);
  assert.equal(receipt.status, 'applied');
  assert.ok(Number.isSafeInteger(receipt.sequence) && receipt.sequence > 0);
  const training = await request('building-command', building, 200, lease.leaseId);
  const sample = await request('snapshot');
  const itemId = sample.buildings.find(b => b.instanceId === building.buildingId).production[0].id;
  for (const type of ['pause', 'resume', 'cancel']) {
    await request('building-command', { ...building, action: { type, itemId } }, 200, lease.leaseId);
  }
  const activation = await request('player-command', player, 200, lease.leaseId);
  assert.equal(training.status, 'applied');
  assert.equal(activation.status, 'applied');
  assert.ok(receipt.sequence < training.sequence && training.sequence < activation.sequence);
  assert.deepEqual(await request('player-command', player, 409, lease.leaseId), { reason: 'protocol_unavailable' });
  await expectExit(a, 'control_lost', lease);
  await request('control', { action: 'release', ...lease }, 204);
  assert.deepEqual(await request('control', takeover, 409), { reason: 'control_lost' });
  order.action.stance = 'guard';
  await denied(lease.leaseId);
  const snapshot = await request('snapshot');
  assert.equal(snapshot.matchId, matchId);
  assert.equal(tankHealth(snapshot), 235);
  assert.equal(snapshot.units.find(unit => unit.control?.instanceId === unitId)?.control.stance, 'hold_fire');
  assert.equal(
    snapshot.enemies.find(e => e.playerId === attack.playerId).units.find(u => u.observationId === attack.targetId)
      .health.current,
    102,
  );
  assert.deepEqual(snapshot.buildings.find(b => b.instanceId === building.buildingId).production, []);
  await until('observer to follow the takeover', () => observing() >= activation.sequence);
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
  await stop(observer);
  await until('the demo snapshot to expire', async () => (await request('status')).snapshotState === 'stale', 35000);
  const stale = await request('snapshot');
  assert.equal(stale.matchId, matchId);
  assert.equal(stale.freshness, 'stale');
  const staleLease = await request('control', { action: 'acquire', matchId });
  assert.deepEqual(await request('unit-command', stopGroup, 409, staleLease.leaseId), { reason: 'snapshot_unavailable' });
  assert.equal((await request('snapshot')).sequence, stale.sequence);
  await request('control', { action: 'release', ...staleLease }, 204);
  console.log(
    'Demo verified OpenAPI requests and responses, six group orders, all-member validation, stale snapshots, exclusive control, independent observation, explicit takeover, released-token rejection and recovery after a crash.',
  );
} finally {
  await Promise.all(children.slice(1).map(stop));
  if (children[0]) await stop(children[0]);
  await rm(sandbox, { recursive: true, force: true });
}
