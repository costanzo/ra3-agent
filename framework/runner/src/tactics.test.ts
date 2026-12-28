import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createWorld,
  moveTo,
  patrol,
  plan,
  waypoints,
  destinationReason,
  unitActionReason,
  type Action,
} from '../../sdk/src';
import { snapshotForBot, toIntent, validAction } from '../../runtime/src/bot/actions';
import { Scenario } from '../../runtime/src/bot/scenario';
import { CommandExecutor } from '../../runtime/src/core/command-executor';
import type { ReadyFrame, Submission } from '../../runtime/src/core/contracts';

const a = { x: 220, y: 280 },
  b = { x: 430, y: 360 };
const soldiers = ['u', 'v'].map(id => ({
  id,
  position: { x: 90, y: 90 },
  kind: 'peacekeeper' as const,
  available: true,
  stance: 'guard' as const,
}));
function ready(): ReadyFrame {
  return {
    matchId: 'm',
    canControl: true,
    canBuild: false,
    canTrain: true,
    world: {
      source: 'demo',
      matchId: 'm',
      sequence: 1,
      capturedAt: 250,
      soldiers: new Map(soldiers.map(s => [s.id, s])),
      visibleEnemies: [],
      navigationGrid: { originX: 0, originY: 0, rows: Array(6).fill('......') },
      production: {
        credits: 5000,
        remainingQueueCost: 0,
        complete: true,
        producers: new Map([['p', { id: 'p', options: new Map([['peacekeeper', 200]]), queue: [] }]]),
      },
    },
  };
}

test('route grammar rejects mixed owners, nested commands, invalid modes and excessive orders', () => {
  const move = moveTo('u', a, 'attack');
  const attack = { type: 'attack', playerId: 2, targetId: 'enemy', targetType: 'unit' } as const;
  const mixed = waypoints('u', [move, attack]);
  assert.ok(validAction(mixed));
  assert.equal(validAction({ ...mixed, mode: 'patrol' }), false);
  assert.throws(() => plan([]), RangeError);
  assert.throws(() => plan(Array(32).fill(move)), RangeError);
  assert.throws(() => plan([{ ...move, mode: '' as never }]), RangeError);
  assert.throws(() => plan([move, moveTo('v', b)], 'waypoints'), RangeError);
  assert.ok(!validAction({ ...mixed, steps: [mixed] } as unknown as Action));
  assert.ok(validAction(plan(Array(31).fill(move))));
  assert.equal(destinationReason(b, a, { target: a, state: 'moving', mode: 'attack' }, 'force'), undefined);
  assert.equal(destinationReason(b, a, { target: a, state: 'moving', mode: 'attack' }, 'attack'), 'already_moving');
});

test('group commands respect takeover, stale actors, reservations and submitted-only feedback', async () => {
  const frame = ready();
  const source = snapshotForBot({ frame, mode: 'control' });
  const route = plan([moveTo('u', a, 'assault'), moveTo('v', b), moveTo('u', b, 'force')]);
  const group = { type: 'formation' as const, unitId: 'u', members: ['v'], angle: 0, columns: 2, target: a };
  const manual = snapshotForBot({ frame, mode: 'control', manualUnits: new Set(['v']) });
  const changed = ready();
  const missing = { ...changed, world: { ...changed.world, soldiers: new Map([['u', soldiers[0]]]) } };
  for (const action of [route, group]) {
    assert.equal(toIntent(action, manual, frame, 'test'), undefined);
    assert.equal(toIntent(action, source, missing, 'test'), undefined);
    const intent = toIntent(action, source, frame, 'test')!;
    assert.ok(intent);
    const states: string[] = [];
    const deferred = Promise.resolve<Submission>({ kind: 'submitted', sequence: 2 });
    const executor = new CommandExecutor(
      () => deferred,
      () => frame.world,
      () => 100,
      (_, outcome) => states.push(outcome.state),
    );
    assert.ok(executor.dispatch(intent, frame));
    assert.deepEqual(executor.reservations(), new Set(['unit:u', 'unit:v']));
    await deferred;
    assert.deepEqual(states, ['sending', 'submitted']);
    assert.equal(executor.reservations().size, 0);
  }
  assert.equal(unitActionReason(source, moveTo('u', a, 'reverse')), 'reverse_unavailable');
  assert.ok(toIntent({ type: 'rally', buildingId: 'p', target: a }, source, frame, 'test'));
  assert.ok(
    !toIntent(
      { type: 'rally', buildingId: 'p', target: a },
      snapshotForBot({ frame, mode: 'control', manualBuildings: new Set(['p']) }),
      frame,
      'test',
    ),
  );
});

test('offline SDK advances per actor, closes patrols, and allows stop, scatter and formation', () => {
  const game = new Scenario();
  game.units = [...soldiers];
  const input = game.advance('m', 1);
  const world = createWorld(input);
  const unit = world.self.units.first!;
  assert.ok(unit.available);
  const route = unit.patrol([a, b], 'attack')!;
  assert.deepEqual(route, patrol('u', [a, b], 'attack'));
  assert.equal(game.blocked(input, route), undefined);
  game.apply(route, 1);
  for (const [i, point] of [a, b, soldiers[0].position, a].entries())
    assert.deepEqual(game.advance('m', 2 + i).units[0].position, point);
  game.apply(unit.stop()!, 5);
  assert.deepEqual(game.advance('m', 6).units[0].position, a);
  game.apply(plan([moveTo('u', b), moveTo('v', a), moveTo('v', b)]), 6);
  assert.deepEqual(
    game.advance('m', 7).units.map(u => u.position),
    [b, a],
  );
  game.apply(unit.formation(['v'], a, 2)!, 7);
  assert.deepEqual(
    game.advance('m', 8).units.map(u => u.position),
    [
      { x: 220, y: 250 },
      { x: 220, y: 310 },
    ],
  );
  game.apply(unit.scatter()!, 8);
  assert.notDeepEqual(game.advance('m', 9).units[0].position, { x: 220, y: 250 });
  assert.equal(game.blocked(input, unit.waypoints([{ type: 'move', target: a }])!), undefined);
});

test('offline rally applies only to new production', () => {
  const game = new Scenario();
  game.apply({ type: 'place', buildingId: 'yard', kind: 'barracks', position: { x: 1200, y: 1300, z: 210 } }, 1);
  const frame = game.advance('m', 2);
  const rally = [...createWorld(frame).self.buildings].find(b => b.id === 'b0')!.rally(a)!;
  assert.ok(rally);
  assert.equal(game.blocked(frame, rally), undefined);
  game.apply(rally, 2);
  game.apply({ type: 'train', buildingId: 'b0', kind: 'peacekeeper', count: 1 }, 2);
  assert.deepEqual(game.advance('m', 4).units[0].position, a);
  game.apply({ ...rally, target: b }, 4);
  assert.deepEqual(game.advance('m', 5).units[0].position, a);
});
