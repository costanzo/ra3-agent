import { flatTerrain, recorded, observedEnemies } from './fixtures';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import {
  AlliedSquads,
  attackProfile,
  attackReason,
  ContactMemory,
  GroupManager,
  createWorld,
  moveTo,
  plan,
  scout,
  SquadManager,
  unitActionReason,
  type Action,
  type Snapshot,
} from '@ra3-agent/sdk';
import { readFrame, sendIntent } from '../../runtime/src/adapters/bridge-adapter';
import { snapshotForBot, toIntent, validAction } from '../../runtime/src/bot/actions';
import { BotProcess } from '../../runtime/src/bot/process';
import type { Decision } from '../../runtime/src/bot/protocol';
import { CommandExecutor } from '../../runtime/src/core/command-executor';
import type { Feed, MatchMap, Snapshot as BridgeSnapshot } from '../../runtime/src/feed';

const position = { x: 10, y: 10, z: 12 };
const health = { current: 80, max: 100 };
const actor = {
  typeId: 'Peacekeeper',
  name: 'PK',
  position,
  health,
  control: { instanceId: 'one', stance: 'guard' },
} as const;
const enemy = {
  typeId: 'Peacekeeper',
  name: 'PK',
  position,
  health,
  observationId: 'seen',
  localVisibility: 'visible',
  targetKind: 'infantry',
} as const;
const attack = { type: 'attack', targetType: 'unit', unitId: 'one', playerId: 2, targetId: 'seen' } as const;
const opponents = (units: NonNullable<BridgeSnapshot['enemies']>[number]['units']) => [
  { playerId: 2, units, unitCount: units.length, buildings: [], buildingCount: 0 },
];
const yard = { name: 'Base', typeId: 'AlliedConstructionYard', position, health, production: null };
const coast = flatTerrain(600, 300, 50);
coast.elevations[3] = -10; // Water around (150, 0), with a dry route around it.
const goal = { x: 475.5, y: 195 };
function capture(overrides: Partial<BridgeSnapshot> = {}, native = false, terrain?: MatchMap['terrain']) {
  const input: BridgeSnapshot = {
    capturedAt: new Date(1000).toISOString(),
    matchId: 'first',
    sequence: 1,
    freshness: 'fresh',
    player: { id: 0, credits: 5000, faction: 'allies' },
    units: [actor],
    unitCount: 1,
    enemies: opponents([enemy]),
    buildings: [yard],
    buildingCount: 1,
    ...overrides,
  };
  const feed: Feed = {
    connection: 'connected',
    status: {
      matchId: input.matchId,
      gamePhase: 'in_match',
      source: native ? 'native' : 'demo',
      gameBuild: null,
      buildSupport: 'supported',
      snapshotState: 'fresh',
    },
    sound: null,
    snapshot: input,
    snapshotReason: null,
  };
  const frame = readFrame(feed, 1000, native, terrain && { matchId: input.matchId, terrain });
  assert.ok(frame.world);
  const snapshot = snapshotForBot({ frame, mode: 'control' });
  return { frame, snapshot, feed };
}

test('world unit and squad orders use real destinations, discard Z and reject illegal input', async () => {
  const { snapshot, frame, feed } = capture({}, false, coast);
  const world = createWorld(snapshot);
  const available = world.self.units.available.first!;
  const target = { ...goal, z: 80, slot: 2 };
  const order = available.moveTo(target);
  assert.deepEqual(order, { type: 'move', unitId: 'one', target: goal });
  assert.deepEqual(structuredClone(available).position, available.position);
  assert.equal(validAction(order), true);
  for (const retired of [
    { type: 'move', unitId: 'one', direction: 'right' },
    { type: 'hold_ground', unitId: 'one' },
    { type: 'attack', unitId: 'one', playerId: 2, targetId: 'seen' },
    { type: 'train', buildingId: 'yard', kind: 'javelin' },
  ]) {
    assert.equal(validAction(retired as unknown as Action), false);
    assert.equal(toIntent(retired as unknown as Action, snapshot, frame, 'old'), undefined);
  }
  assert.equal(validAction({ ...order, direction: 'left' } as unknown as Action), false);
  assert.equal(validAction(moveTo(available.control, { x: Infinity, y: 0 })), false);
  assert.equal(unitActionReason(capture().snapshot, order), 'move_to_unsupported');
  const stale = readFrame(feed, 1000, false, { matchId: 'previous', terrain: coast });
  assert.ok(stale.world);
  assert.equal(snapshotForBot({ frame: stale, mode: 'control' }).capabilities.moveTo, false);
  assert.equal(toIntent(order, snapshot, stale, 'missing'), undefined);
  assert.ok(toIntent(moveTo('one', { x: 600, y: 300 }), snapshot, frame, 'edge'));
  for (const x of [-1, 601]) {
    assert.equal(toIntent(moveTo('one', { x, y: 10 }), snapshot, frame, 'invalid'), undefined);
  }
  assert.equal(toIntent(order, snapshot, capture({}, false, flatTerrain(100, 100)).frame, 'changed'), undefined);
  const manager = new SquadManager().create('team', [{ id: 'lead', kind: 'peacekeeper', count: 1 }]);
  manager.onFrame(world);
  manager.reinforce('team');
  const [{ task, ...member }] = manager.moveTo('team', target, snapshot);
  assert.equal(task?.priority, 52);
  assert.deepEqual(member, order);
  assert.deepEqual(
    manager.movement('team', snapshot, () => ({ state: 'unreachable' })),
    [],
  );
  const native = capture({ units: [{ ...actor, nativeControl: { stance: 'guard' }, nativeId: 42 }] }, true, coast);
  const reject = async (): Promise<never> => {
    throw Error('unexpected send');
  };
  const intent = toIntent(order, snapshot, frame, 'test')!;
  assert.ok('unitId' in intent);
  assert.deepEqual(await sendIntent({ feed, orderUnit: reject, orderBuilding: reject }, intent, 1000, false), {
    kind: 'busy',
    reason: 'snapshot_changed',
  });
  const result = await sendIntent(
    {
      feed: native.feed,
      matchMap: { matchId: native.frame.matchId, terrain: coast },
      orderBuilding: reject,
      async orderUnit(request) {
        assert.deepEqual(request, { matchId: 'first', unitId: '42', action: { type: 'move', target: goal } });
        return { ok: true, receipt: { status: 'submitted', sequence: 2 } } as const;
      },
    },
    { ...intent, unitId: '42' },
    1000,
    true,
  );
  assert.equal(result.kind, 'submitted');
});

test('demo checks each mover against water, while native orders only require a target inside the map', async () => {
  const air = {
    ...actor,
    typeId: 'Vindicator',
    targetKind: 'aircraft' as const,
    control: { ...actor.control, instanceId: 'plane' },
  };
  const sample = { units: [actor, air], unitCount: 2 };
  const demo = capture(sample, false, coast);
  const dry = capture(sample, false, flatTerrain(600, 300));
  const native = capture({ units: [{ ...actor, nativeControl: { stance: 'guard' }, nativeId: 42 }] }, true, coast);
  const water = { x: 150, y: 10 };
  const outside = { x: 601, y: 10 };
  const orders = (id: string, target: typeof water) => [
    moveTo(id, target),
    plan([moveTo(id, goal), moveTo(id, target)]),
  ];
  for (const order of orders('one', water)) {
    assert.equal(unitActionReason(demo.snapshot, order), 'invalid_point');
    assert.equal(toIntent(order, demo.snapshot, demo.frame, 'water'), undefined);
    assert.ok(toIntent(order, dry.snapshot, dry.frame, 'dry'));
    assert.equal(toIntent(order, dry.snapshot, demo.frame, 'changed'), undefined);
  }
  for (const [id, { snapshot, frame }] of [
    ['plane', demo],
    ['42', native],
  ] as const) {
    for (const order of orders(id, water)) assert.ok(toIntent(order, snapshot, frame, 'water'));
    for (const order of orders(id, outside)) assert.equal(toIntent(order, snapshot, frame, 'outside'), undefined);
  }
  // The first slot is in water and the second on land, even though the center is dry.
  const group = {
    type: 'formation' as const,
    unitId: 'one',
    members: ['plane'],
    columns: 2,
    angle: 0,
    target: { x: 150, y: 40 },
  };
  assert.equal(unitActionReason(demo.snapshot, group), 'invalid_formation');
  assert.equal(toIntent(group, dry.snapshot, demo.frame, 'changed'), undefined);
  assert.ok(toIntent({ ...group, unitId: 'plane', members: ['one'] }, demo.snapshot, demo.frame, 'air'));
  const mixed = plan([moveTo('one', goal), moveTo('plane', water)]);
  const intent = toIntent(mixed, demo.snapshot, demo.frame, 'mixed');
  assert.ok(intent);
  const result = await sendIntent(
    {
      feed: demo.feed,
      matchMap: { matchId: demo.frame.matchId, terrain: coast },
      orderBuilding: async () => assert.fail('unexpected building order'),
      async orderUnit(request) {
        assert.equal(request.action.type, 'route');
        return { ok: true, receipt: { status: 'applied', sequence: 2 } } as const;
      },
    },
    intent,
    1000,
    false,
  );
  assert.equal(result.kind, 'submitted');
});

test('group attack checks every shooter, sends a single Bridge request and throttles every attacker', async () => {
  const second = { ...actor, control: { ...actor.control, instanceId: 'two' } };
  const { frame, snapshot, feed } = capture({ units: [actor, second], unitCount: 2 });
  const groups = new GroupManager();
  groups.onFrame(createWorld(snapshot));
  const group = groups.create(1, ['one', 'two'])!;
  const action = group.attack(snapshot.enemies[0])!;
  const order = { type: 'attack', playerId: 2, targetType: 'unit', targetId: 'seen' };
  assert.deepEqual(action, { type: 'group', unitId: 'one', members: ['two'], order });
  const changed = capture({ units: [actor, { ...second, position: { ...position, x: 500 } }], unitCount: 2 });
  assert.equal(toIntent(action, snapshot, changed.frame, 'test'), undefined);
  groups.onFrame(createWorld(changed.snapshot));
  assert.equal(group.attack(snapshot.enemies[0]), undefined);
  const intent = toIntent(action, snapshot, frame, 'test')!;
  let sent = 0;
  const submit = () =>
    sendIntent(
      {
        feed,
        orderBuilding: async () => assert.fail('unexpected building order'),
        async orderUnit(request) {
          sent++;
          assert.deepEqual(request, {
            matchId: 'first',
            unitId: 'one',
            action: { type: 'group', members: ['two'], order },
          });
          return { ok: true, receipt: { status: 'applied', sequence: 2 } } as const;
        },
      },
      intent,
      1000,
      false,
    );
  const receipt = submit();
  let now = 1000;
  const executor = new CommandExecutor(
    () => receipt,
    () => frame.world,
    () => now,
  );
  assert.ok(executor.dispatch(intent, frame));
  assert.equal((await receipt).kind, 'submitted');
  assert.equal(sent, 1);
  const next = { ...frame, world: { ...frame.world, sequence: 2 } };
  const single = toIntent({ ...attack, unitId: 'two' }, snapshot, next, 'single')!;
  assert.equal(executor.available(single, next), false);
  now += 2000;
  assert.equal(executor.available(single, next), true);
});

test('a moving scout keeps its waypoint until arrival and skips a failed destination', () => {
  const { snapshot } = capture({}, false, coast);
  const dog = { ...snapshot.units[0], kind: 'attack_dog' as const };
  const next = { x: 300, y: 230 };
  for (const state of ['arrived', 'failed'] as const) {
    const patrol = scout([goal, next]);
    const step = (unit: typeof dog) => patrol.onStep({ ...snapshot, units: [unit] });
    assert.deepEqual(step(dog), moveTo(dog, goal));
    assert.equal(step({ ...dog, movement: { target: goal, state: 'moving' } }), undefined);
    assert.deepEqual(step({ ...dog, movement: { target: goal, state: 'stuck' } }), moveTo(dog, goal));
    assert.equal(
      step({ ...dog, position: state === 'arrived' ? goal : position, movement: { target: goal, state } }),
      undefined,
    );
    assert.deepEqual(step(dog), moveTo(dog, next));
  }
});

function journey(outcome: 'submitted' | 'unknown' = 'submitted') {
  const { frame } = capture({}, false, coast);
  let world = frame.world;
  const states: string[] = [];
  const host = new CommandExecutor(
    async () => ({ kind: outcome }),
    () => world,
    () => world.capturedAt,
    (_, update) => states.push(update.state),
  );
  const advance = (ms: number, x = 10, y = 10) => {
    const soldier = world.soldiers.get('one')!;
    world = {
      ...world,
      sequence: world.sequence + 1,
      capturedAt: world.capturedAt + ms,
      soldiers: new Map([
        ['one', { ...soldier, position: { x, y } }],
        ['two', { ...soldier, id: 'two', position }],
      ]),
    };
    host.reconcile();
  };
  const send = async (unitId = 'one', target = goal) => {
    const sent = host.dispatch(
      {
        matchId: world.matchId,
        sequence: world.sequence,
        label: 'move',
        unitId,
        action: { type: 'move', target },
      },
      { ...frame, world },
    );
    await Promise.resolve();
    return sent;
  };
  return { host, advance, send, states, state: () => host.moves.snapshot().get('one')?.state };
}

test('detours confirm motion, release the lane, deduplicate and track arrival independently', async () => {
  const { host, advance, send, states, state } = journey();
  assert.ok(await send());
  assert.equal(state(), 'submitted');
  advance(100, 1);
  assert.equal(state(), 'moving');
  assert.equal(states.at(-1), 'confirmed');
  assert.equal(await send('one', { ...goal, x: goal.x + 5 }), false);
  assert.ok(await send('two'));
  advance(1200, goal.x - 16, goal.y);
  assert.equal(state(), 'arrived');
  assert.equal(host.moves.snapshot().get('two')?.state, 'submitted');
  host.reset();
  assert.equal(host.moves.snapshot().size, 0);
});

test('stalled movement permits one fresh retry, a different destination or takeover', async () => {
  const { host, advance, send, state } = journey();
  assert.ok(await send());
  advance(100, 40);
  advance(4900, 48);
  assert.equal(state(), 'moving');
  advance(100, 40);
  assert.equal(state(), 'stuck');
  assert.ok(await send());
  advance(5000, 40);
  assert.equal(state(), 'failed');
  assert.equal(await send(), false);
  assert.ok(await send('one', { x: 250, y: 50 }));
  host.moves.interrupt('one');
  advance(100, 50);
  assert.equal(state(), 'interrupted');
  assert.ok(await send());
  host.moves.observe(capture({ matchId: 'next' }, false, coast).frame.world);
  assert.equal(state(), undefined);
});

test('only acknowledged destinations can retry after an initial timeout', async () => {
  for (const outcome of ['submitted', 'unknown'] as const) {
    const { host, advance, send, state } = journey(outcome);
    assert.ok(await send());
    advance(5000);
    assert.equal(state(), outcome === 'submitted' ? 'stuck' : 'failed');
    assert.equal(host.reservations().has('unit:one'), outcome === 'unknown');
    assert.equal(await send(), outcome === 'submitted');
    advance(5000);
    assert.equal(await send(), false);
  }
});

test('target visibility, life, owner and range are checked on both frames and again at dispatch', async () => {
  const { frame, snapshot } = capture();
  const intent = toIntent(attack, snapshot, frame, 'test');
  assert.ok(intent);
  assert.equal(validAction({ ...attack, playerId: -1 }), false);
  assert.equal(validAction({ type: 'move', unitId: 'one', direction: ['up'] } as unknown as Action), false);
  assert.equal(toIntent({ ...attack, playerId: 3 }, snapshot, frame, 'test'), undefined);
  assert.equal(unitActionReason(capture({}, true).snapshot, attack), 'direct_attack_unsupported');
  const reject = async (): Promise<never> => {
    throw Error('unexpected send');
  };
  for (const target of [
    { ...enemy, localVisibility: 'hidden' as const },
    { ...enemy, health: { ...health, current: 0 } },
    { ...enemy, position: { ...position, x: 300 } },
  ]) {
    const changed = capture({ enemies: opponents([target]) });
    assert.equal(toIntent(attack, snapshot, changed.frame, 'test'), undefined);
    assert.equal(toIntent(attack, changed.snapshot, frame, 'test'), undefined);
    const result = await sendIntent(
      { feed: changed.feed, orderUnit: reject, orderBuilding: reject },
      intent,
      1000,
      false,
    );
    assert.equal(result.kind, 'busy');
  }
  const dog = capture({
    units: [{ ...actor, typeId: 'AttackDog' }],
    enemies: opponents([{ ...enemy, targetKind: 'vehicle' }]),
  });
  assert.equal(unitActionReason(dog.snapshot, attack), 'target_incompatible');
});

const shooter = { ...actor, typeId: '0x139CBC97', nativeId: 42, nativeControl: { directAttack: true } };
const miner = { ...enemy, observationId: '51', targetId: 51, targetKind: 'vehicle' as const, typeId: '0x92CDE50F' };
const site = { ...yard, instanceId: '52', localVisibility: 'visible' as const };
const opponent = { ...opponents([miner])[0], buildings: [site], buildingCount: 1 };
const duel = { units: [shooter], enemies: [opponent] };
const shot = { ...attack, unitId: '42', targetId: '51' };
const siege = { ...shot, targetType: 'building' as const, targetId: '52' };

test('Guardian promotions affect the current weapon, with no second damage bonus at heroic rank', () => {
  for (const veterancy of [undefined, 0, 1, 2, 3] as const) {
    const tank = { kind: 'guardian' as const, veterancy, position, directAttack: true };
    const cannon = attackProfile(tank)!;
    assert.equal(cannon.damage, veterancy ? 75 : 60);
    assert.equal(cannon.rateOfFireMultiplier, veterancy === 3 ? 1.2 : 1);
    assert.equal(attackProfile({ ...tank, alternateMode: true })?.damage, 0);
    for (const alternateMode of [false, true]) {
      const unit = { ...tank, alternateMode };
      const range = (alternateMode ? 300 : 150) * (veterancy === 3 ? 1.25 : 1);
      assert.equal(attackProfile(unit)?.range, range);
      assert.equal(attackProfile(unit)?.orderRange, range);
      const at = (d: number) => attackReason(unit, { ...miner, position: { ...position, x: position.x + d } });
      assert.equal(at(range), undefined);
      assert.equal(at(range + 0.01), 'target_out_of_range');
      assert.equal(attackReason(unit, { ...miner, airborne: true }), 'target_incompatible');
    }
  }
});

test('shrink ray reduces the promoted weapon and wears off with the observed state', () => {
  const tank = { kind: 'guardian', veterancy: 3, shrunk: true } as const;
  const gun = attackProfile(tank)!;
  assert.equal(gun.range, 93.75);
  assert.equal(gun.orderRange, 93.75);
  assert.equal(gun.damage, 18.75);
  assert.equal(gun.rateOfFireMultiplier, 2.2);
  assert.equal(attackProfile({ ...tank, alternateMode: true })?.range, 187.5);
  const at = (shrunk: boolean) =>
    capture(
      {
        units: [{ ...shooter, typeId: '0x07B91527', veterancy: 3, shrunk, nativeControl: { directAttack: true } }],
        enemies: opponents([{ ...miner, position: { ...position, x: position.x + 100 } }]),
      },
      true,
    );
  const small = at(true),
    normal = at(false);
  assert.equal(unitActionReason(small.snapshot, shot), 'target_out_of_range');
  assert.equal(toIntent(shot, normal.snapshot, small.frame, 'test'), undefined);
  assert.equal(unitActionReason(normal.snapshot, shot), undefined);
});

test('weapon reach, minimum lock distance and approach limits are separate', () => {
  const soldier = { kind: 'javelin' as const, directAttack: true, position };
  const air = { ...miner, airborne: true };
  assert.equal(attackProfile(soldier)?.range, 175);
  assert.equal(attackProfile(soldier)?.orderRange, 195);
  assert.equal(attackProfile(soldier, air)?.range, 300);
  assert.equal(attackProfile({ ...soldier, veterancy: 3 })?.orderRange, 218.75);
  assert.equal(attackProfile({ ...soldier, veterancy: 3 }, air)?.orderRange, 375);
  for (const target of [miner, air]) {
    const locked = { ...soldier, alternateMode: true };
    assert.equal(attackProfile(locked, target)?.damage, 40);
    for (const veterancy of [0, 3] as const) {
      const max = veterancy === 3 ? 312.5 : 250;
      const at = (d: number) =>
        attackReason({ ...locked, veterancy }, { ...target, position: { ...position, x: position.x + d } });
      assert.equal(at(49.99), 'target_out_of_range');
      assert.equal(at(50), undefined);
      assert.equal(at(max), undefined);
      assert.equal(at(max + 0.01), 'target_out_of_range');
    }
  }
  assert.equal(attackProfile({ kind: 'peacekeeper', alternateMode: true }), undefined);
  assert.equal(attackProfile({ kind: 'attack_dog', veterancy: 3 })?.orderRange, 90);
  assert.equal(attackProfile({ kind: 'ifv', veterancy: 3 }, air)?.orderRange, 375);
  assert.equal(attackProfile({ typeId: '0x3C82B910', veterancy: 3 }, air)?.orderRange, 16384);
  assert.equal(attackProfile({ kind: 'vindicator', veterancy: 3 })?.orderRange, 16384);
});

test('host rechecks the observed weapon and rank without granting toggle permission from a label', () => {
  const at = (distance: number, alternate?: boolean, veterancy?: 0 | 1 | 2 | 3, weaponMode = '目标指示器') =>
    capture(
      {
        units: [
          {
            ...shooter,
            typeId: '0x07B91527',
            weaponMode,
            veterancy,
            nativeControl: {
              directAttack: true,
              mode: alternate === undefined ? undefined : { alternate, nextLabel: alternate ? '主炮' : '目标指示器' },
            },
          },
        ],
        enemies: opponents([{ ...miner, position: { ...position, x: position.x + distance } }]),
      },
      true,
    );
  const current = at(375, true, 3);
  const { snapshot } = current;
  assert.equal(snapshot.actors?.[0].veterancy, 3);
  assert.equal(snapshot.vehicles?.[0].veterancy, 3);
  const world = createWorld(snapshot);
  assert.ok(world.self.units.first?.canAttack(snapshot.enemies[0]));
  assert.ok(toIntent(shot, snapshot, current.frame, 'test'));
  for (const changed of [at(375, false, 3), at(375, true, 2), at(375, true), at(375.1, true, 3)]) {
    assert.equal(unitActionReason(changed.snapshot, shot), 'target_out_of_range');
    assert.equal(toIntent(shot, snapshot, changed.frame, 'test'), undefined);
  }
  const observed = at(300).snapshot;
  assert.equal(unitActionReason(observed, shot), undefined);
  assert.equal(unitActionReason(observed, { type: 'set_mode', unitId: '42', alternate: false }), 'mode_unavailable');
  assert.equal(toIntent(shot, at(100).snapshot, at(100, undefined, 0, '主炮').frame, 'test'), undefined);
});

test('native attacks require both actor and target handles and send a typed native order', async () => {
  const { frame, snapshot, feed } = capture(duel, true);
  assert.equal(snapshot.capabilities.directAttack, true);
  assert.equal(snapshot.capabilities.directBuildingAttack, true);
  assert.equal(unitActionReason({ ...snapshot, manualUnits: ['42'] }, shot), 'unit_unavailable');
  assert.equal(
    unitActionReason(capture().snapshot, { ...attack, targetType: 'building' }),
    'direct_attack_unsupported',
  );
  assert.equal(validAction({ ...shot, targetType: 'any' } as unknown as Action), false);
  const reject = async (): Promise<never> => {
    throw Error('unexpected send');
  };
  for (const action of [shot, siege]) {
    const intent = toIntent(action, snapshot, frame, 'test');
    assert.ok(intent);
    const result = await sendIntent(
      {
        feed,
        orderBuilding: reject,
        async orderUnit(request) {
          assert.deepEqual(request, {
            matchId: 'first',
            unitId: '42',
            action: {
              type: 'attack',
              playerId: 2,
              targetId: action.targetId,
              targetType: action === siege ? 'building' : 'unit',
            },
          });
          return { ok: true, receipt: { status: 'submitted', sequence: 2 } };
        },
      },
      intent,
      1000,
      true,
    );
    assert.equal(result.kind, 'submitted');
    for (const changes of [
      {
        units: [
          { ...shooter, nativeControl: {} },
          { ...shooter, nativeId: 43 },
        ],
      },
      { units: [{ ...shooter, health: null }] },
      { units: [{ ...shooter, containment: 'transported' as const }] },
      { units: [{ ...shooter, typeId: '0xDDFC28DE' }] },
      { units: [{ ...shooter, position: { ...position, x: 136 } }] },
      { enemies: [{ ...opponent, playerId: 3 }] },
      {
        enemies: [
          {
            ...opponent,
            units: [{ ...miner, localVisibility: 'hidden' as const }],
            buildings: [{ ...site, localVisibility: 'hidden' as const }],
          },
        ],
      },
      {
        enemies: [
          {
            ...opponent,
            units: [{ ...miner, health: null }],
            buildings: [{ ...site, health: { ...health, current: 0 } }],
          },
        ],
      },
      { enemies: [{ ...opponent, units: [{ ...miner, targetId: 52 }], buildings: [] }] },
    ]) {
      const changed = capture({ ...duel, ...changes }, true);
      assert.equal(toIntent(action, snapshot, changed.frame, 'test'), undefined);
      assert.equal(toIntent(action, changed.snapshot, frame, 'test'), undefined);
      const invalid = await sendIntent(
        { feed: changed.feed, orderBuilding: reject, orderUnit: reject },
        intent,
        1000,
        true,
      );
      assert.notEqual(invalid.kind, 'submitted');
    }
  }
});

test('native id parsing is strict and roles have separate order limits', () => {
  const { snapshot } = capture(duel, true);
  for (const id of ['0', '42', '4294967295', '051', '-1', '1e3', '0x33', '51.0', '51 ']) {
    assert.equal(
      unitActionReason({ ...snapshot, enemies: [{ ...snapshot.enemies[0], id }] }, { ...shot, targetId: id }),
      'target_unavailable',
    );
  }
  for (const [kind, radius] of [
    ['peacekeeper', 125],
    ['javelin', 195],
    ['attack_dog', 90],
  ] as const) {
    const at = (d: number) =>
      unitActionReason(
        {
          ...snapshot,
          units: [{ ...snapshot.units[0], kind }],
          enemies: [
            {
              ...snapshot.enemies[0],
              typeId: '0x19AB11AF',
              targetKind: 'infantry',
              position: { ...position, x: position.x + d },
            },
          ],
        },
        shot,
      );
    assert.equal(at(radius), undefined);
    assert.equal(at(radius + 1), 'target_out_of_range');
  }
  assert.equal(unitActionReason(snapshot, { ...shot, targetType: 'building' }), 'target_unavailable');
  assert.equal(
    unitActionReason({ ...snapshot, buildings: [{ ...snapshot.buildings.at(-1)!, ownership: 'ally' }] }, siege),
    'target_unavailable',
  );
});

test('native attack receipts release the unit lane immediately and throttle only the same target', async () => {
  for (const kind of ['submitted', 'unknown'] as const) {
    const { snapshot, frame } = capture(duel, true);
    const terrain = {
      name: 'flat',
      width: 500,
      height: 500,
      step: 500,
      columns: 2,
      rows: 2,
      elevations: [1, 1, 1, 1],
      waterHeight: null,
    };
    frame.world = { ...frame.world, terrain };
    const intent = toIntent(shot, snapshot, frame, 'shoot')!;
    let now = 0;
    const states: string[] = [];
    const host = new CommandExecutor(
      async () => ({ kind }),
      () => frame.world,
      () => now,
      (_, update) => states.push(update.reason ?? update.state),
    );
    assert.ok(host.dispatch(intent, frame));
    await Promise.resolve();
    assert.deepEqual(states, ['sending', kind]);
    assert.equal(host.reservations().size, 0);
    const next = { ...frame, world: { ...frame.world, sequence: 2 } };
    const can = (a: Action) =>
      host.available(
        toIntent(a, { ...snapshot, terrain, capabilities: { ...snapshot.capabilities, moveTo: true } }, next, 'test')!,
        next,
      );
    assert.equal(can({ ...shot, targetType: 'unit' }), false);
    assert.equal(can(siege), true);
    assert.equal(can({ type: 'move', unitId: '42', target: { x: 150, y: 220 } }), true);
    now = 1500;
    assert.equal(can(shot), true);
  }
});

const mcv = {
  name: 'MCV',
  typeId: '0x28DA574E',
  nativeId: 17,
  position,
  health,
  nativeControl: { abilities: [{ id: 'deploy', label: '展开', target: 'position' as const }] },
};
const spawn = { units: [mcv], buildings: [], buildingCount: 0 };
const deploy = { type: 'deploy', unitId: '17' } as const;

function switchable(alternate: boolean) {
  return capture(
    {
      units: [
        {
          ...actor,
          typeId: '0x139CBC97',
          nativeId: 42,
          nativeControl: { stance: 'guard', mode: { alternate, nextLabel: alternate ? '霰弹枪' : '盾牌' } },
        },
      ],
    },
    true,
  );
}
const shield = { type: 'set_mode', unitId: '42', alternate: true } as const;

test('weapon mode requires native support, an unchanged switch and a boolean destination', async () => {
  const start = switchable(false),
    changed = switchable(true);
  const missing = capture({ units: [{ ...actor, nativeId: 42, nativeControl: { stance: 'guard' } }] }, true);
  assert.equal(validAction(shield), true);
  assert.equal(validAction({ ...shield, alternate: 1 } as unknown as Action), false);
  assert.equal(unitActionReason(missing.snapshot, shield), 'mode_unavailable');
  assert.equal(unitActionReason({ ...start.snapshot, source: 'demo' }, shield), 'mode_unavailable');
  assert.equal(unitActionReason(changed.snapshot, shield), 'mode_already_set');
  assert.equal(toIntent(shield, start.snapshot, missing.frame, 'shield'), undefined);
  assert.equal(toIntent(shield, start.snapshot, changed.frame, 'shield'), undefined);
  const intent = toIntent(shield, start.snapshot, start.frame, 'shield');
  assert.ok(intent);
  const reject = async (): Promise<never> => {
    throw Error('unexpected send');
  };
  const client = { orderBuilding: reject, orderUnit: reject };
  for (const { feed } of [missing, changed]) {
    assert.notEqual((await sendIntent({ feed, ...client }, intent, 1000, true)).kind, 'submitted');
  }
  const sent = await sendIntent(
    {
      ...client,
      feed: start.feed,
      async orderUnit(request) {
        assert.deepEqual(request, { matchId: 'first', unitId: '42', action: { type: 'set_mode', alternate: true } });
        return { ok: true, receipt: { status: 'submitted', sequence: 2 } } as const;
      },
    },
    intent,
    1000,
    true,
  );
  assert.equal(sent.kind, 'submitted');
});

test('only an eligible MCV can deploy and the host binds the position', async () => {
  const { snapshot, frame, feed } = capture(spawn, true);
  const intent = toIntent(deploy, snapshot, frame, 'deploy');
  assert.ok(intent);
  assert.deepEqual(intent.action, { type: 'deploy', position });
  for (const unit of [
    { ...mcv, typeId: '0xE1E9179B' },
    { ...mcv, nativeControl: {} },
    { ...mcv, position: { ...position, y: 100 } },
  ]) {
    assert.equal(toIntent(deploy, snapshot, capture({ ...spawn, units: [unit] }, true).frame, 'test'), undefined);
  }
  assert.equal(unitActionReason(capture({ units: [mcv] }, true).snapshot, deploy), 'yard_exists');
  const reject = async (): Promise<never> => {
    throw Error('unexpected send');
  };
  const result = await sendIntent(
    {
      feed,
      orderBuilding: reject,
      async orderUnit(request) {
        assert.ok('action' in request);
        assert.deepEqual(request.action, {
          type: 'use_ability',
          abilityId: 'deploy',
          target: { type: 'position', ...position },
        });
        return { ok: true, receipt: { status: 'submitted', sequence: 2 } } as const;
      },
    },
    intent,
    1000,
    true,
  );
  assert.equal(result.kind, 'submitted');
});

test('stance, mode, attack and deployment need a subsequent effect, with an extended deployment timeout', async () => {
  const base = capture();
  const deployed = capture(
    {
      buildings: [
        {
          ...yard,
          typeId: '0x61A093F6',
          instanceId: 'yard',
          production: [],
          trainable: [{ typeId: '0x8ECE261C', name: 'ore', structure: true, cost: 2000 }],
        },
      ],
    },
    true,
  );
  const start = capture(spawn, true);
  const stance = { type: 'set_stance', unitId: 'one', stance: 'aggressive' } as const;
  for (const [from, action, to] of [
    [base, stance, capture({ units: [{ ...actor, control: { ...actor.control, stance: 'aggressive' } }] })],
    [switchable(false), shield, switchable(true)],
    [switchable(false), shield, undefined],
    [switchable(true), { ...shield, alternate: false }, switchable(false)],
    [base, attack, capture({ enemies: opponents([{ ...enemy, health: { ...health, current: 5 } }]) })],
    [start, deploy, deployed],
    [start, deploy, undefined],
  ] as const) {
    let now = 0,
      world = from.frame.world;
    const states: string[] = [];
    const commands = new CommandExecutor(
      async () => ({ kind: 'submitted' }),
      () => world,
      () => now,
      (_, update) => states.push(update.state),
    );
    const intent = toIntent(action, from.snapshot, from.frame, 'test');
    assert.ok(intent && commands.dispatch(intent, from.frame));
    await Promise.resolve();
    world = { ...world, sequence: 2 };
    now = action.type === 'deploy' ? 4000 : 200;
    commands.reconcile();
    assert.deepEqual(states, ['sending', 'submitted']);
    if (to) world = { ...to.frame.world, sequence: 3 };
    else now = 12000;
    commands.reconcile();
    assert.equal(states.at(-1), to ? 'confirmed' : 'unknown');
  }
});

function team(size: number, sequence = 1): Snapshot {
  return capture(
    {
      sequence,
      unitCount: size,
      enemies: [],
      units: Array.from({ length: size }, (_, i) => ({
        ...actor,
        control: { instanceId: String(i), stance: 'hold_ground' },
      })),
    },
    false,
    flatTerrain(1500, 1500),
  ).snapshot;
}

test('squad ownership distinguishes busy, missing, manual, released and lost members', () => {
  const roles = [{ id: 'guard', kind: 'peacekeeper', count: 1 }] as const;
  const manager = new SquadManager().create('a', roles).create('b', roles);
  const update = (s: Snapshot) => manager.onFrame(createWorld(s));
  const s = team(2);
  update(s);
  manager.reinforce('a');
  assert.equal(manager.assign('b', 'guard', '0'), false);
  update({ ...s, units: s.units.map(u => ({ ...u, available: false })) });
  assert.equal(manager.owner('0'), 'a');
  update(capture({ unitCount: 3, units: [] }).snapshot);
  assert.equal(manager.owner('0'), 'a');
  update({ ...s, manualUnits: ['0'] });
  assert.equal(manager.owner('0'), undefined);
  assert.equal(manager.assign('b', 'guard', '0'), false);
  update(s);
  assert.equal(manager.assign('b', 'guard', '0'), true);
  assert.ok(manager.release('b', '0'));
  update(s);
  assert.equal(manager.reinforce('a')[0].unitId, '1');
  manager.allowRecruitment('0');
  update(team(1));
  assert.equal(manager.owner('1'), undefined);
  assert.equal(manager.reinforce('a')[0].unitId, '0');
  manager.rally('a', { x: 400, y: 10 });
  assert.equal(manager.movement('a', team(1))[0].task?.priority, 52);
  manager.retreat('a', { x: 10, y: 400 });
  assert.equal(manager.movement('a', team(1))[0].task?.priority, 90);
  assert.deepEqual(manager.movement('a', team(1, 2)), []);
  manager.disband('a');
  assert.equal(manager.owner('0'), undefined);
  update({ ...s, matchId: 'next' });
  assert.deepEqual(manager.memberships, []);
});

test('contact memory expires, never authorizes hidden targets and clears on discontinuities', () => {
  const first = capture().snapshot;
  const memory = new ContactMemory(500);
  memory.update(first);
  const lost = { ...first, enemies: [], capturedAt: 1200 };
  memory.update(lost);
  assert.equal(memory.sightings[0].lastSeenAt, 1000);
  assert.equal(unitActionReason(lost, attack), 'target_unavailable');
  memory.update({ ...lost, capturedAt: 1500 });
  assert.deepEqual(memory.sightings, []);
  for (const change of [{ matchId: 'second' }, { capturedAt: 4000 }, { capturedAt: 900 }]) {
    memory.update(first);
    memory.update({ ...lost, ...change });
    assert.deepEqual(memory.sightings, []);
  }
});

test('policy replans on new contacts, loss of vision, blocked routes, retreat and stop', () => {
  const manager = new SquadManager();
  let blocked = false,
    stop = false;
  const orders = new AlliedSquads(manager, {
    objective: () => ({ x: 1200, y: 10 }),
    route: () => (blocked ? { state: 'unreachable' } : { state: 'move', target: { x: 250, y: 50 } }),
    selectTarget: (_, visible) => visible[0] && { ...visible[0] },
    stopWhen: () => stop,
  });
  const run = (s: Snapshot) => {
    manager.onFrame(createWorld(s));
    return orders.onStep(s);
  };
  const first = team(6);
  assert.equal(run(first).filter(a => a.task?.source === 'assault/attack').length, 4);
  const contact = capture().snapshot.enemies[0];
  for (const id of ['a', 'b']) {
    const actions = run({ ...first, enemies: [{ ...contact, id }] });
    assert.ok(actions.length === 6 && actions.every(a => a.type === 'attack' && a.targetId === id));
  }
  blocked = true;
  assert.deepEqual(run(first), []);
  blocked = false;
  const remaining = team(3);
  const retreat = run({
    ...remaining,
    units: remaining.units.map(u => (u.id === '2' ? { ...u, position: { x: 900, y: 0 } } : u)),
  });
  assert.equal(retreat[0].task?.source, 'assault/retreat');
  stop = true;
  assert.deepEqual(run(first), []);
  assert.deepEqual(manager.memberships, []);
  assert.deepEqual(run(first), []);
  assert.deepEqual(orders.memory.sightings, []);
});

test('CLI replay never attacks a lost contact or moves through a blocked route', () => {
  const directory = mkdtempSync(resolve(tmpdir(), 'ra3-squads-'));
  try {
    const file = resolve(directory, 'match.jsonl');
    const initial = team(3);
    const contact = capture().snapshot.enemies[0];
    const channel = flatTerrain(500, 100);
    for (let i = 0; i < channel.rows; i++) channel.elevations[i * channel.columns + 2] = -10;
    const frames = [
      { enemies: [contact] },
      { enemies: [] },
      {
        enemies: [{ ...contact, id: 'new', position: { x: 400, y: 10 } }],
        terrain: channel,
      },
      { enemies: [{ ...contact, id: 'new' }] },
      { matchId: 'second', sequence: 1, enemies: [] },
    ];
    writeFileSync(
      file,
      frames
        .flatMap((changes, index) => {
          const snapshot = {
            ...initial,
            sequence: index + 1,
            capturedAt: 1000 + index * 100,
            ...changes,
            observedUnits: [...initial.observedUnits, ...observedEnemies(changes.enemies)],
          };
          const rows = recorded({ snapshot, results: [] });
          return snapshot.matchId === initial.matchId
            ? rows
            : [{ type: 'match_end', matchId: initial.matchId, reason: 'match_changed', results: [] }, ...rows];
        })
        .map(row => JSON.stringify(row))
        .join('\n'),
    );
    const output = execFileSync(
      process.execPath,
      [resolve('runner/dist/cli.cjs'), resolve('examples/allied-baseline/dist/bot.cjs'), '--replay', file],
      { encoding: 'utf8' },
    );
    const rows: Decision[] = output
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    assert.deepEqual(
      rows.map(r => r.actions.map(a => (a.type === 'attack' ? a.targetId : a.type))),
      [['seen', 'seen', 'seen'], [], [], ['new', 'new', 'new'], []],
    );
    assert.ok(rows[4].logs.some(line => line.includes('defense/hold')));
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test('external worker runs production alongside independent teams and resets for a new match', async () => {
  const s = team(4);
  for (const matchId of ['a', 'b']) {
    const worker = new BotProcess('examples/allied-baseline/dist/bot.cjs');
    try {
      const snapshot = {
        ...s,
        matchId,
        capabilities: { ...s.capabilities, canTrain: true },
        producers: [{ id: 'p', costs: { peacekeeper: 200 }, queue: [], available: true }],
        enemies: capture().snapshot.enemies,
      };
      const result = await worker.step({ snapshot, results: [] });
      assert.deepEqual(
        result.squads?.map(group => group.memberIds),
        [['0', '1'], ['2', '3'], []],
      );
      assert.equal(result.actions.filter(a => a.type === 'train').length, 1);
      assert.equal(result.actions.filter(a => a.type === 'attack').length, 4);
      const change = await worker.step({
        snapshot: {
          ...snapshot,
          sequence: 2,
          manualUnits: ['2'],
          units: snapshot.units.map(u => ({ ...u, available: u.id !== '2' })),
        },
        results: [],
      });
      assert.deepEqual(change.squads?.[1].memberIds, ['3']);
      assert.equal(
        change.actions.some(a => 'unitId' in a && a.unitId === '2'),
        false,
      );
    } finally {
      worker.end([], 'left_match');
    }
  }
});
