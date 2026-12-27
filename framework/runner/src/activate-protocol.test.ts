import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  activateProtocol,
  alliedProtocols,
  canActivateProtocol,
  createWorld,
  protocolDetails,
  selectProtocol,
} from '@ra3-agent/sdk';
import { readFrame, sendIntent } from '../../runtime/src/adapters/bridge-adapter';
import { snapshotForBot, toIntent, validAction } from '../../runtime/src/bot/actions';
import { Scheduler } from '../../runtime/src/bot/scheduler';
import { describe, describeAgent } from '../../runtime/src/command-labels';
import { CommandExecutor, CommandGate } from '../../runtime/src/core/command-executor';
import { UnitRoleManager } from '../../runtime/src/core/managers/unit-role-manager';
import type { Feed, HudOrder, Protocol } from '../../runtime/src/feed';

const matchId = 'demo-protocol';
const scan: Protocol = { id: 0x0a255943, name: '侦察扫描', state: 'active' };
const passive: Protocol = { id: 0xdd6c4c5b, name: '先进航空学', state: 'passive' };
const cooldown: Protocol = { ...scan, state: 'cooling_down', cooldownSeconds: 12 };
const action = { type: 'activate_protocol', protocolId: scan.id } as const;
const unexpected = async () => assert.fail('unexpected order');

function demo(protocols: Protocol[] = [scan, passive]) {
  const feed: Extract<Feed, { connection: 'connected' }> = {
    connection: 'connected',
    sound: null,
    snapshotReason: null,
    status: {
      source: 'demo',
      buildSupport: 'supported',
      gameBuild: 'demo-ra3',
      gamePhase: 'in_match',
      matchId,
      snapshotState: 'fresh',
    },
    snapshot: {
      matchId,
      sequence: 1,
      capturedAt: new Date(1000).toISOString(),
      freshness: 'fresh',
      player: { id: 1, credits: 1000, faction: 'allies', protocolPoints: 0, protocols },
      unitCount: 0,
      units: [],
    },
  };
  return feed;
}

function capture(feed: Feed) {
  const frame = readFrame(feed, 1000, false);
  assert.ok(frame.world);
  const units = new UnitRoleManager(() => []).forTask('external-bot', frame.world);
  const view = (blocked: ReadonlySet<string>) => snapshotForBot({ frame, mode: 'control', units }, blocked, new Set());
  const snapshot = view(new Set());
  const intent = toIntent(action, snapshot, frame, 'scan');
  return { frame, view, snapshot, intent };
}

function client(feed: Feed, orderHud?: Parameters<typeof sendIntent>[0]['orderHud']) {
  return { feed, orderHud, orderProduction: unexpected, orderUnit: unexpected, orderNativeUnit: unexpected };
}

test('Demo exposes the selected, ready active protocol separately from purchases', () => {
  const { snapshot, intent, frame, view } = capture(demo());
  assert.equal(scan.id, alliedProtocols.surveillanceSweep);
  assert.equal(passive.id, alliedProtocols.advancedAeronautics);
  assert.deepEqual(createWorld(snapshot).self.activatableProtocols, [scan.id]);
  const details = protocolDetails(snapshot, scan.id);
  assert.equal(details.definition?.name, scan.name);
  assert.deepEqual(details.selected, scan);
  assert.equal(details.canSelect, false);
  assert.equal(details.canActivate, true);
  assert.equal(selectProtocol(snapshot, scan.id), undefined);
  assert.equal(activateProtocol(snapshot, passive.id), undefined);
  assert.deepEqual(activateProtocol(snapshot, scan.id), action);
  assert.ok(intent && validAction(action));
  assert.equal(describe(action), '释放协议 侦察扫描');
  assert.equal(describeAgent(intent, null).action, '释放侦察扫描');
  const blocked = view(new Set(['protocol']));
  assert.equal(activateProtocol(blocked, scan.id), undefined);
  assert.equal(toIntent(action, blocked, frame, 'blocked'), undefined);
  const candidates = new Scheduler().choose([action, action], ['1', '2'], [], 1000);
  assert.equal(candidates[1].reason, '重复指令');
});

test('targeted actions, old recordings, invalid states and native activation fail closed', async () => {
  const { snapshot, frame, intent } = capture(demo());
  assert.ok(intent);
  for (const extra of [
    { target: { x: 1, y: 2 } },
    { position: {} },
    { unitId: '10' },
    { buildingId: '10' },
    { button: {} },
  ]) {
    assert.equal(validAction({ ...action, ...extra }), false);
    assert.equal(toIntent({ ...action, ...extra }, snapshot, frame, 'extra'), undefined);
  }
  for (const protocolId of [0, NaN, 0x100000000, 1.5]) assert.equal(validAction({ ...action, protocolId }), false);
  assert.equal(canActivateProtocol({ ...snapshot, activatableProtocols: undefined }, scan.id), false);
  assert.equal(canActivateProtocol({ ...snapshot, source: 'native' }, scan.id), false);
  assert.equal(toIntent(action, { ...snapshot, matchId: 'old' }, frame, 'old'), undefined);
  assert.equal(toIntent(action, { ...snapshot, capturedAt: -1 }, frame, 'expired'), undefined);
  const native = demo();
  native.status.source = 'native';
  const unsupported = demo();
  unsupported.status.buildSupport = 'unsupported';
  const unreadable = demo();
  delete unreadable.snapshot!.player.protocols;
  for (const next of [
    native,
    unsupported,
    unreadable,
    demo([]),
    demo([scan, scan]),
    demo([cooldown]),
    demo([{ ...scan, cooldownSeconds: 2 }]),
    demo([{ ...scan, state: 'superseded' }]),
    demo([{ ...scan, state: 'passive' }]),
    demo([{ ...passive, state: 'active' }]),
    demo([{ ...scan, id: 12345 }]),
  ]) {
    const changed = capture(next);
    assert.ok(!changed.snapshot.activatableProtocols?.length);
    assert.equal(toIntent(action, snapshot, changed.frame, 'changed'), undefined);
    assert.equal((await sendIntent(client(next, unexpected), intent, 1000, true)).kind, 'unavailable');
  }
  assert.equal((await sendIntent(client(demo()), intent, 1000, false)).kind, 'unavailable');
  assert.equal((await sendIntent(client(demo(), unexpected), intent, 4000, false)).kind, 'busy');
  const lost = client(demo(), async () => ({ ok: false, reason: 'control_lost' }));
  assert.equal((await sendIntent(lost, intent, 1000, false)).kind, 'unavailable');
});

test('only the matching Demo cooldown at or after the receipt confirms activation', async () => {
  const feed = demo();
  const { intent, frame, view } = capture(feed);
  assert.ok(intent);
  const sent: HudOrder[] = [];
  const bridge = client(feed, async order => {
    sent.push(order);
    return { ok: true, receipt: { sequence: 3 } };
  });
  let world = frame.world;
  const states: string[] = [];
  const executor = new CommandExecutor(
    order => sendIntent(bridge, order, 1000, false),
    () => world,
    () => assert.fail('command failure'),
    () => {},
    () => 1000,
    (_, update) => states.push(update.state),
  );
  assert.ok(executor.dispatch('external-bot', intent, frame));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, [{ matchId, action }]);
  assert.deepEqual(view(executor.externalReservations()).activatableProtocols, []);
  for (const patch of [
    { protocols: [cooldown] },
    { protocols: [scan] },
    { protocols: [{ ...cooldown, id: 11 }] },
    { protocols: [{ ...cooldown, cooldownSeconds: 0 }] },
    { protocols: [{ ...cooldown, cooldownSeconds: undefined }] },
    { protocols: [cooldown], source: 'native' as const },
    { protocols: [cooldown], matchId: 'other' },
  ]) {
    world = { ...frame.world, sequence: world.sequence + 1, ...patch };
    executor.reconcile();
    assert.deepEqual(states, ['sending', 'submitted']);
  }
  world = { ...frame.world, sequence: world.sequence + 1, protocols: [cooldown] };
  executor.reconcile();
  assert.deepEqual(states, ['sending', 'submitted', 'confirmed']);
  assert.equal(executor.externalReservations().has('protocol'), false);
});

test('manual HUD control takes priority and a cooldown cannot replace a lost activation receipt', async () => {
  const gate = new CommandGate();
  const manual = gate.manual(async () => true, false);
  assert.equal(gate.agent(unexpected), undefined);
  assert.ok(await manual);
  const { intent, frame } = capture(demo());
  assert.ok(intent);
  let world = frame.world;
  let now = 1000;
  const states: string[] = [];
  const executor = new CommandExecutor(
    async () => ({ kind: 'unknown', reason: 'request_failed' }),
    () => world,
    () => {},
    () => {},
    () => now,
    (_, update) => states.push(update.state),
  );
  assert.ok(executor.dispatch('external-bot', intent, frame));
  await Promise.resolve();
  world = { ...world, sequence: 2, protocols: [cooldown] };
  executor.reconcile();
  now += 4000;
  executor.reconcile();
  assert.ok(!states.includes('confirmed'));
  assert.equal(states.at(-1), 'unknown');
  assert.ok(executor.externalReservations().has('protocol'));
});
