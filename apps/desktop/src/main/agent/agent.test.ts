import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Feed, Snapshot } from '../../feed';
import { readFrame, sendIntent } from './bridge-adapter';
import { assessCombat } from './combat-evaluator';
import { CommandGate, type Intent, type Submission } from './commands';
import { AgentRuntime } from './runtime';
import { decideSquad, selectSquad } from './squad';
import type { Frame, Soldier, WorldView } from './world';

function world(sequence: number, secondX = 25, matchId = 'one'): WorldView {
  const units: Soldier[] = [
    { id: 'lead', position: { x: 0, y: 0 }, stance: 'hold_ground', health: { current: 100, max: 100 } },
    { id: 'second', position: { x: secondX, y: 0 }, stance: 'hold_ground', health: { current: 100, max: 100 } },
  ];
  return { matchId, sequence, capturedAt: sequence * 500, soldiers: new Map(units.map(unit => [unit.id, unit])), visibleEnemies: [] };
}

function ready(sample: WorldView): Frame {
  return { matchId: sample.matchId, world: sample, canControl: true };
}

test('observation proposes a move, then active mode waits for its effect', async () => {
  const sent: Intent[] = [];
  let resolve!: (result: Submission) => void;
  const result = new Promise<Submission>(reply => { resolve = reply; });
  const runtime = new AgentRuntime(intent => { sent.push(intent); return result; }, () => {}, () => 0);
  runtime.receive(ready(world(1)));
  assert.equal(runtime.setMode('observe', 'one').nextAction, 'move');
  runtime.receive(ready(world(2)));
  assert.equal(sent.length, 0);
  runtime.setMode('control', 'one');
  runtime.receive(ready(world(2)));
  assert.equal(sent.length, 0);
  runtime.receive(ready(world(3)));
  runtime.receive(ready(world(4, 125)));
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].action, { type: 'move', direction: 'right' });
  assert.equal(runtime.status.command?.state, 'sending');
  resolve({ kind: 'submitted', sequence: 4 });
  await result;
  assert.equal(runtime.status.command?.state, 'observed');
  assert.equal(runtime.status.phase, 'hold');
});

test('manual takeover persists even after all members have been released', () => {
  const sent: Intent[] = [];
  const runtime = new AgentRuntime(intent => { sent.push(intent); return undefined; }, () => {});
  runtime.receive(ready(world(1)));
  assert.equal(runtime.setMode('observe', 'one').squadSize, 2);
  runtime.takeOver('one', 'second');
  runtime.takeOver('one', 'lead');
  runtime.receive(ready(world(2)));
  assert.equal(runtime.setMode('control', 'one').squadSize, 0);
  assert.equal(sent.length, 0);
  runtime.setMode('paused', null);
  assert.equal(runtime.setMode('observe', 'one').squadSize, 2);
});

test('stale data stops dispatch and a new match discards late feedback', async () => {
  let resolve!: (result: Submission) => void;
  const result = new Promise<Submission>(reply => { resolve = reply; });
  const sent: Intent[] = [];
  const runtime = new AgentRuntime(intent => { sent.push(intent); return result; }, () => {});
  runtime.receive(ready(world(1)));
  runtime.setMode('control', 'one');
  runtime.receive({ matchId: 'one', world: null, reason: 'stale' });
  assert.equal(runtime.status.canControl, false);
  assert.equal(sent.length, 1);
  runtime.receive({ matchId: null, world: null, reason: 'not_in_match' });
  runtime.receive(ready(world(1, 25, 'two')));
  resolve({ kind: 'submitted' });
  await result;
  assert.equal(runtime.status.mode, 'paused');
  assert.equal(runtime.status.command, null);
  assert.equal(runtime.setMode('control', 'one').mode, 'paused');
});

test('a command with unknown effect parks its unit until the squad restarts', async () => {
  let now = 0;
  const sent: Intent[] = [];
  const runtime = new AgentRuntime(intent => {
    sent.push(intent);
    return Promise.resolve({ kind: 'unknown' });
  }, () => {}, () => now);
  runtime.receive(ready(world(1)));
  runtime.setMode('control', 'one');
  await Promise.resolve();
  now = 3600;
  runtime.receive(ready(world(2)));
  runtime.receive(ready(world(3)));
  assert.equal(sent.length, 1);
  assert.equal(runtime.status.command?.state, 'unknown');
  runtime.setMode('paused', null);
  runtime.setMode('control', 'one');
  assert.equal(sent.length, 2);
});

test('local strength can trigger withdrawal with a hold-off before rallying again', () => {
  const start = world(1);
  const members = selectSquad(start);
  const front = world(2, 125);
  const enemies = Array.from({ length: 3 }, () => ({
    position: { x: 130, y: 0 }, health: { current: 100, max: 100 },
  }));
  const retreat = decideSquad({ ...front, visibleEnemies: enemies }, members, 0, new Set(), assessCombat);
  assert.equal(retreat.phase, 'retreat');
  assert.deepEqual(retreat.next?.action, { type: 'move', direction: 'left' });
  assert.equal(decideSquad(world(3), members, retreat.retreatUntil, new Set(), assessCombat).phase, 'retreat');
  assert.equal(decideSquad(world(12), members, retreat.retreatUntil, new Set(), assessCombat).phase, 'rally');
});

test('queued manual input gets the command slot before the agent', async () => {
  const gate = new CommandGate();
  let release!: (result: Submission) => void;
  const pending = new Promise<Submission>(resolve => { release = resolve; });
  const events: string[] = [];
  const auto = gate.agent(() => pending);
  const manual = gate.manual(async () => { events.push('manual'); return 'sent'; }, 'busy', () => events.push('takeover'));
  assert.equal(gate.agent(async () => ({ kind: 'submitted' })), undefined);
  assert.equal(await gate.manual(async () => 'unexpected', 'busy'), 'busy');
  release({ kind: 'submitted' });
  assert.deepEqual(await auto, { kind: 'submitted' });
  assert.equal(await manual, 'sent');
  assert.deepEqual(events, ['takeover', 'manual']);
});

test('Bridge adapter filters hidden enemies and rejects intents from superseded snapshots', async () => {
  const snapshot: Snapshot = {
    matchId: 'one', sequence: 2, capturedAt: new Date(500).toISOString(), freshness: 'fresh',
    player: { id: 1, credits: 500 }, unitCount: 1,
    units: [{ typeId: 'Peacekeeper', name: 'Peacekeeper', position: { x: 0, y: 0, z: 0 },
      control: { instanceId: 'second', stance: 'guard' } }],
    enemies: [{ playerId: 2, unitCount: 3, units: (['hidden', 'unknown', 'visible'] as const).map(localVisibility => ({
      typeId: 'tank', name: 'Tank', position: { x: 25, y: 0, z: 0 }, localVisibility,
    })) }],
  };
  const feed: Feed = {
    connection: 'connected', sound: null, snapshotReason: null, snapshot,
    status: { source: 'demo', gameBuild: 'demo-ra3', buildSupport: 'supported', gamePhase: 'in_match',
      snapshotState: 'fresh', matchId: 'one' },
  };
  const frame = readFrame(feed, 750, false);
  assert.ok(frame.world);
  assert.equal(frame.world.visibleEnemies.length, 1);
  assert.equal(frame.canControl, true);
  assert.equal(readFrame(feed, 3000, false).world, null);
  let calls = 0;
  const client = {
    feed,
    async orderUnit() { ++calls; return { ok: true, receipt: { sequence: 3 } } as const; },
    async orderNativeUnit() { throw new Error('wrong source'); },
  };
  const intent = { matchId: 'one', sequence: 1, unitId: 'second', action: { type: 'hold_ground' }, reason: 'holding' } as const;
  assert.deepEqual(await sendIntent(client, intent, 750, false), { kind: 'busy' });
  assert.equal(calls, 0);
  assert.deepEqual(await sendIntent(client, { ...intent, sequence: 2 }, 750, false), { kind: 'submitted', sequence: 3 });
});
