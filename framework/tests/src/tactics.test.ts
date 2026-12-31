import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createWorld,
  moveTo,
  patrol,
  plan,
  waypoints,
  destinationReason,
  GroupManager,
  WorldDiffer,
  validGroup,
  unitActionReason,
  type Action,
} from '../../sdk/src';
import { snapshotForBot, toIntent, validAction } from '../../runtime/src/bot/actions';
import { Scenario } from '../../runtime/src/bot/scenario';
import { ManagerPipeline } from '../../sdk/src/manager-pipeline';
import { Scheduler } from '../../runtime/src/bot/scheduler';
import { describe, describeAgent } from '../../runtime/src/command-labels';
import { CommandExecutor } from '../../runtime/src/core/command-executor';
import type { ReadyFrame, Submission } from '../../runtime/src/core/contracts';
import { flatTerrain } from './fixtures';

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
      terrain: flatTerrain(600, 600),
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
  const selection = {
    type: 'group' as const,
    unitId: 'u',
    members: ['v'],
    order: { type: 'move' as const, target: a },
  };
  for (const action of [route, group, selection]) {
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

test('numbered groups retain mixed units across frames and revoke old handles on replacement and match changes', async () => {
  const pipeline = new ManagerPipeline();
  const groups = pipeline.get('groups');
  const diff = new WorldDiffer();
  await pipeline.start({ matchId: 'm', log: msg => assert.fail(msg) });
  const game = new Scenario();
  game.units = [...soldiers, { ...soldiers[0], id: 'w', kind: 'javelin' }];
  const step = async (sequence: number, manualUnits?: string[]) => {
    const world = createWorld({ ...game.advance('m', sequence), manualUnits });
    await pipeline.update(world, diff.update(world));
  };
  await step(1);
  for (const n of [-1, 1.5, 10]) assert.equal(groups.create(n, ['u', 'v']), undefined);
  const ids = ['u', 'v', 'w'];
  const team = groups.create(1, ids)!;
  ids.pop();
  assert.deepEqual(team.memberIds, ['u', 'v', 'w']);
  assert.equal(groups.create(1, ['u', 'missing']), undefined);
  assert.equal(groups.create(1, ['u', 'u']), undefined);
  assert.equal(groups.get(1), team);
  assert.deepEqual(team.attackMove(a), {
    type: 'group',
    unitId: 'u',
    members: ['v', 'w'],
    order: { type: 'move', target: a, mode: 'attack' },
  });
  game.units = game.units.map(unit => ({ ...unit, available: unit.id !== 'w' }));
  await step(2);
  assert.equal(team.stop(), undefined);
  assert.equal(team.memberIds.length, 3);
  game.units = game.units.map(unit => ({ ...unit, available: true }));
  await step(3, ['u']);
  assert.equal(groups.get(1), team);
  assert.deepEqual(team.stop(), { type: 'group', unitId: 'v', members: ['w'], order: { type: 'stop' } });
  const replacement = groups.create(1, ['w', 'v'])!;
  assert.equal(team.stop(), undefined);
  assert.ok(replacement.scatter());
  groups.onFrame(createWorld(game.advance('next', 1)));
  assert.equal(groups.get(1), undefined);
  assert.equal(replacement.scatter(), undefined);
  const last = groups.create(0, ['w', 'v'])!;
  assert.ok(last.stop());
  await pipeline.end();
  assert.equal(last.stop(), undefined);
});

test('group grammar excludes duplicate and nested actors and accepts at most 32 units', () => {
  const base = { type: 'group' as const, unitId: 'u', members: ['v'], order: { type: 'stop' as const } };
  const many = Array.from({ length: 31 }, (_, i) => 'unit' + i);
  assert.ok(validAction({ ...base, members: many }));
  for (const members of [[], ['u'], ['v', 'v'], [' '], [...many, 'too-many']])
    assert.equal(validGroup(base.unitId, { ...base, members }), false);
  for (const order of [
    base,
    null,
    { type: 'stop', unitId: 'other' },
    { type: 'move', target: a, mode: 'reverse' },
    { type: 'move', target: { x: NaN, y: 0 } },
    { type: 'move', direction: 'left' },
    { type: 'set_stance', stance: 'unknown' },
    { type: 'attack', targetType: 'unit', targetId: 'v', playerId: 1 },
    { type: 'route', steps: [] },
  ])
    assert.equal(validAction({ ...base, order } as Action), false);
  const rows = new Scheduler().choose(
    [base, base, { ...base, members: ['w'] }, { ...base, order: { type: 'scatter' } }],
    ['1', '2', '3', '4'],
    [],
    500,
  );
  assert.deepEqual(
    rows.filter(row => row.reason === '重复指令').map(row => row.id),
    ['2'],
  );
});

test('offline group orders change all selected units together and keep unrelated units untouched', () => {
  const game = new Scenario();
  game.units = [...soldiers, { ...soldiers[0], id: 'w' }];
  const groups = new GroupManager();
  const first = game.advance('m', 1);
  groups.onFrame(createWorld(first));
  const team = groups.create(9, ['u', 'v'])!;
  const command = team.attackMove(a)!;
  assert.equal(game.blocked(first, command), undefined);
  assert.ok(describe(command).includes('行进攻击'));
  assert.equal(
    describeAgent(toIntent(command, snapshotForBot({ frame: ready(), mode: 'control' }), ready(), 'test')!, null)
      .action,
    '编组行进攻击',
  );
  game.apply(command, 1);
  const second = game.advance('m', 2);
  assert.deepEqual(
    second.units.map(u => u.position),
    [a, a, soldiers[0].position],
  );
  groups.onFrame(createWorld(second));
  assert.equal(team.attackMove(a), undefined);
  game.apply(team.setStance('hold_ground')!, 2);
  assert.deepEqual(
    game.units.map(u => u.stance),
    ['hold_ground', 'hold_ground', 'guard'],
  );
  game.apply(team.moveTo(b)!, 3);
  game.apply(team.stop()!, 4);
  assert.ok(game.units.every(u => !u.movement));
  game.apply(team.scatter()!, 5);
  assert.ok(game.units.slice(0, 2).every(u => u.position !== b));
  game.units = game.units.slice(1);
  groups.onFrame(createWorld(game.advance('m', 6)));
  assert.equal(groups.get(9), undefined);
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
