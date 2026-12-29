import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  attackProfile,
  coreFor,
  deployCore,
  createWorld,
  gameCatalog,
  gameObject,
  type Action,
  type GameObjectDefinition,
} from '@ra3-agent/sdk';
import { readFrame, sendIntent } from '../../runtime/src/adapters/bridge-adapter';
import { snapshotForBot, toIntent, validAction } from '../../runtime/src/bot/actions';
import { CommandExecutor } from '../../runtime/src/core/command-executor';
import { AgentRuntime } from '../../runtime/src/core/runtime';
import { BotManager } from '../../runtime/src/bot/manager';
import type { Intent } from '../../runtime/src/core/contracts';
import type { Feed, MatchMap, Snapshot as Sample } from '../../runtime/src/feed';

const position = { x: 100, y: 200, z: 0 };
const site = { ...position, x: 400 };
const health = { current: 90, max: 100 };
const matchId = 'catalog';
const producers = gameCatalog.objects.filter(o => o.products?.length);
const plane = 'AlliedFighterAircraft';

function producer(definition: GameObjectDefinition, instanceId = '10'): NonNullable<Sample['buildings']>[number] {
  return {
    name: definition.name,
    instanceId,
    typeId: definition.id,
    position,
    health,
    production: [],
    nativeControl: { canSell: true, repairing: false },
    trainable: definition.products!.map(typeId => {
      const item = gameObject(typeId)!;
      return { typeId, name: item.name, cost: item.cost!, structure: item.category === 'building' };
    }),
  };
}

function native(building = gameObject('airfield')!) {
  const feed: Extract<Feed, { connection: 'connected' }> = {
    connection: 'connected',
    snapshotReason: null,
    sound: null,
    status: {
      gamePhase: 'in_match',
      matchId,
      source: 'native',
      buildSupport: 'supported',
      gameBuild: null,
      snapshotState: 'fresh',
    },
    snapshot: {
      matchId,
      sequence: 1,
      capturedAt: new Date(1000).toISOString(),
      freshness: 'fresh',
      player: { id: 1, faction: building.faction === 'neutral' ? 'allies' : building.faction, credits: 100000 },
      units: [],
      unitCount: 0,
      buildings: [producer(building)],
      buildingCount: 1,
    },
  };
  return feed;
}

function capture(feed: Feed, manual = new Set<string>(), matchMap?: MatchMap) {
  const frame = readFrame(feed, 1000, true, matchMap);
  assert.ok(frame.world);
  const snapshot = snapshotForBot({ frame, mode: 'control', manualUnits: manual, manualBuildings: manual });
  const world = createWorld(snapshot);
  const intent = (action?: Action) => {
    assert.ok(action && validAction(action), JSON.stringify(action));
    const order = toIntent(action, snapshot, frame, 'catalog');
    assert.ok(order, JSON.stringify(action));
    return order;
  };
  return { frame, snapshot, world, intent, building: world.self.buildings.first! };
}

async function send(feed: Feed, order: Intent, expected?: unknown, matchMap?: MatchMap) {
  const sent: unknown[] = [];
  const result = await sendIntent(
    {
      feed,
      matchMap,
      orderUnit: async request => {
        sent.push(request);
        return { ok: true, receipt: { status: 'submitted', sequence: 2 } };
      },
      orderBuilding: async request => {
        sent.push(request);
        return { ok: true, receipt: { status: 'submitted', sequence: 2 } };
      },
    },
    order,
    1000,
    true,
  );
  assert.deepEqual(sent, expected ? [expected] : []);
  assert.equal(result.kind === 'submitted', !!expected);
}

test('all catalog production options reach the Bridge with their producer-specific template ID', async () => {
  const ids = new Set<string>();
  const totals = new Map<string, number>();
  for (const def of producers) {
    const feed = native(def);
    const { building, intent } = capture(feed);
    for (const typeId of def.products!) {
      const item = gameObject(typeId)!;
      const structure = item.category === 'building';
      const action = structure ? building.construct(item.template, site) : building.train(item.template);
      assert.ok(action, item.template);
      assert.deepEqual(action, structure ? building.construct(typeId, site) : building.train(typeId));
      assert.equal(building.canTrain(item.kind), !structure);
      assert.equal(building.canConstruct(item.kind, site), structure);
      await send(feed, intent(action), {
        matchId,
        buildingId: '10',
        action: structure ? { type: 'build', typeId } : { type: 'train', typeId, count: 1 },
      });
      if (structure) {
        const ready = structuredClone(feed);
        ready.snapshot!.buildings![0].production = [
          { typeId, name: item.name, state: 'ready_to_place', progress: 100 },
        ];
        const current = capture(ready);
        // A bot may reuse a location carrying SDK-only fields, such as an ore node's angle.
        const location = { ...site, angle: 1 };
        await send(ready, current.intent(current.building.construct(item.kind, location)), {
          matchId,
          buildingId: '10',
          action: { type: 'place', typeId, position: site },
        });
      }
      ids.add(typeId);
      totals.set(def.faction, (totals.get(def.faction) ?? 0) + 1);
    }
  }
  assert.ok(producers.length >= 15 && ids.size >= 109);
  assert.ok(totals.get('allies')! >= 36 && totals.get('soviet')! >= 54 && totals.get('japan')! >= 33);
});

test('tech restrictions survive on a yard and both capabilities of the Empire yard share one queue', () => {
  const feed = native(gameObject('JapanConstructionYard'));
  const yard = feed.snapshot!.buildings![0];
  const wall = yard.trainable!.find(item => item.structure)!;
  const core = yard.trainable!.find(item => !item.structure)!;
  wall.disabledReason = '科技未解锁';
  const current = capture(feed).building;
  assert.equal(current.yard?.disabledReasons?.JapanWallPiece, '科技未解锁');
  assert.equal(current.construct(wall.typeId, site), undefined);
  assert.ok(current.canTrain(core.typeId));
  delete wall.disabledReason;
  yard.production = [{ name: core.name, typeId: core.typeId, state: 'producing', progress: 35 }];
  const busy = capture(feed).building;
  assert.equal(busy.canConstruct(wall.typeId, site), false);
  assert.equal(busy.canTrain(core.typeId), false);
});

test('specific yard selectors retain faction and variant identity alongside the common selector', () => {
  const feed = native();
  const bases = producers.filter(b => b.yard);
  feed.snapshot!.buildings = bases.map((b, i) => ({ ...producer(b, String(10 + i)), typeId: b.variants?.[0] ?? b.id }));
  feed.snapshot!.buildingCount = bases.length;
  const rows = capture(feed).world.self.buildings;
  assert.equal(rows.ofType('construction_yard').count, 3);
  for (const def of bases) {
    assert.equal(rows.ofType(def.template).count, 1);
    assert.equal(rows.excludeType(def.id).count, 2);
  }
});

test('production checks availability at decision, binding and submission', async () => {
  const feed = native();
  const { building, snapshot, intent, frame } = capture(feed);
  const train = building.train(plane)!;
  const order = intent(train);
  assert.equal(building.train('0xFFFFFFFF'), undefined);
  assert.equal(validAction({ ...train, kind: '0xFFFFFFFF' } as unknown as Action), false);
  const manual = capture(feed, new Set(['10']));
  assert.equal(manual.building.train(plane), undefined);
  assert.equal(toIntent(train, manual.snapshot, frame, 'manual'), undefined);
  assert.equal(toIntent(train, { ...snapshot, capturedAt: -1 }, frame, 'expired'), undefined);
  assert.equal(toIntent(train, { ...snapshot, matchId: 'old' }, frame, 'old'), undefined);
  for (const reason of ['disabled', 'busy', 'poor', 'missing']) {
    const next = structuredClone(feed);
    const b = next.snapshot!.buildings![0];
    if (reason === 'poor') next.snapshot!.player.credits = 1;
    if (reason === 'busy')
      b.production = [{ typeId: gameObject(plane)!.id, name: plane, state: 'producing', progress: 50 }];
    if (reason === 'disabled') b.trainable!.find(o => o.typeId === gameObject(plane)!.id)!.disabledReason = '需要科技';
    if (reason === 'missing') b.trainable = [];
    const changed = capture(next);
    if (reason === 'disabled')
      assert.equal(changed.snapshot.producers[0].disabledReasons?.AlliedFighterAircraft, '需要科技');
    assert.equal(changed.building.train(plane), undefined);
    assert.equal(toIntent(train, snapshot, changed.frame, reason), undefined);
    await send(next, order);
  }
  feed.snapshot!.freshness = 'stale';
  await send(feed, order);
  feed.status.matchId = 'changed';
  await send(feed, order);
});

function airBattle() {
  const feed = native();
  const sample = feed.snapshot!;
  sample.units = [plane, 'AlliedSupportAircraft', 'ifv', 'AlliedMCV'].map((type, i) => {
    const def = gameObject(type)!;
    return {
      name: def.name,
      typeId: def.id,
      position,
      health,
      nativeId: 30 + i,
      weaponMode: '维修',
      nativeControl: { stance: 'guard', abilities: [...def.abilities!] },
    };
  });
  sample.unitCount = sample.units.length;
  sample.enemies = [
    {
      playerId: 2,
      unitCount: 1,
      units: [
        {
          name: 'tank',
          typeId: '0x07B91527',
          position,
          health,
          observationId: '50',
          targetId: 50,
          targetKind: 'vehicle',
          localVisibility: 'visible',
        },
      ],
    },
  ];
  return feed;
}

test('observed weapons follow visible objects without granting attack or toggle controls', () => {
  const feed = native();
  const sample = feed.snapshot!;
  const hammer = {
    typeId: '0x94B3590B',
    name: '铁锤坦克',
    position,
    health,
    weaponMode: '吸血光束',
    veterancy: 3,
    shrunk: true,
  } as const;
  sample.units = [{ ...hammer, nativeId: 40, nativeControl: { stance: 'guard' } }];
  sample.unitCount = 1;
  sample.allies = [
    {
      player: { id: 3, credits: null },
      unitCount: 1,
      units: [{ ...hammer, observationId: '50', veterancy: 0, shrunk: false, weaponMode: '主炮' }],
    },
  ];
  const turret = {
    typeId: '0x89AE48EA',
    name: '防卫者 VX',
    position,
    health,
    production: null,
    weaponMode: '防空',
    veterancy: 0,
    shrunk: false,
  } as const;
  sample.enemies = [
    {
      playerId: 2,
      unitCount: 3,
      units: [
        { ...hammer, observationId: '60', localVisibility: 'visible' },
        { ...hammer, observationId: '61', localVisibility: 'hidden' },
        { ...hammer, observationId: '62', localVisibility: 'visible', containment: 'transported' },
      ],
      buildings: [
        { ...turret, instanceId: '70', localVisibility: 'visible' },
        { ...turret, instanceId: '71', localVisibility: 'unknown' },
      ],
    },
  ];
  const { snapshot, world } = capture(feed);
  const actor = snapshot.actors![0];
  assert.equal(actor.directAttack, false);
  assert.equal(actor.alternateMode, undefined);
  assert.equal(snapshot.enemies.length, 1);
  assert.equal(world.enemies.units.count, 1);
  for (const unit of [actor, world.self.units.first!, snapshot.enemies[0], world.enemies.units.first!]) {
    assert.equal(unit.veterancy, 3);
    assert.equal(unit.weaponMode, '吸血光束');
    assert.equal(unit.shrunk, true);
  }
  assert.equal(world.self.units.first!.canAttack(snapshot.enemies[0]), false);
  assert.equal(world.allies.units.first!.veterancy, 0);
  assert.equal(world.allies.units.first!.shrunk, false);
  assert.equal(world.enemies.buildings.count, 1);
  assert.equal(world.enemies.buildings.first!.weaponMode, '防空');
  assert.equal(world.enemies.buildings.first!.veterancy, 0);
  assert.equal(world.enemies.buildings.first!.available, false);
  const empty = createWorld({ ...snapshot, observedUnits: [] });
  assert.equal(empty.self.units.count, 0);
  assert.equal(empty.enemies.units.count, 0);
});

test('observed weapons distinguish a firing garrison from passengers with NO_ATTACK', () => {
  const feed = native();
  const infantry = { typeId: '0x9C5D3BB8', name: '标枪导弹兵', position, health, weaponMode: '常规导弹' };
  feed.snapshot!.units = [
    { ...infantry, nativeId: 11, containment: 'garrisoned', noAttack: false },
    { ...infantry, nativeId: 12, containment: 'garrisoned', noAttack: true },
    { ...infantry, nativeId: 13, containment: 'transported', noAttack: true },
    { ...infantry, nativeId: 14, noAttack: true, nativeControl: { directAttack: true } },
  ];
  feed.snapshot!.unitCount = 4;
  const { world, snapshot } = capture(feed);
  const [garrison, turret, ifv, disabled] = world.self.units.items;
  assert.equal(garrison.containment, 'garrisoned');
  assert.equal(garrison.noAttack, false);
  assert.equal(attackProfile(garrison)?.range, 175 * 1.75);
  assert.equal(attackProfile(garrison)?.orderRange, 0);
  assert.equal(attackProfile(garrison, { domain: 'air' }), undefined);
  assert.equal(turret.containment, 'garrisoned');
  assert.equal(ifv.containment, 'transported');
  for (const unit of [turret, ifv, disabled]) {
    assert.equal(unit.noAttack, true);
    assert.equal(attackProfile(unit), undefined);
  }
  assert.equal(snapshot.actors![0].directAttack, false);
  assert.equal(snapshot.units[0].directAttack, false);
});

function navalBattle(template: string) {
  const feed = airBattle();
  const sample = feed.snapshot!;
  const def = gameObject(template)!;
  assert.ok(def.faction !== 'neutral');
  sample.player.faction = def.faction;
  sample.units = [
    {
      nativeId: 30,
      name: def.name,
      typeId: def.id,
      health,
      position,
      overWater: true,
      airborne: false,
      nativeControl: {
        abilities: [...(def.abilities ?? [])],
        ...(def.mode && { mode: { alternate: false, nextLabel: def.mode.alternate } }),
      },
    },
  ];
  sample.unitCount = 1;
  Object.assign(sample.enemies![0].units[0], {
    typeId: '0x8D0A384A',
    name: '阿库拉潜艇',
    overWater: true,
    airborne: false,
    submerged: false,
  });
  return feed;
}

test('naval powers and rapid launch require native control and grant no direct attack', async () => {
  for (const [template, abilityId] of [
    ['SovietAntiNavyShipTech2', 'super_torpedoes'],
    ['JapanAntiAirShip', 'transform'],
    ['JapanAntiVehicleShip', 'torpedo_spread'],
    ['SovietAntiNavyShipTech1', 'tesla_nova'],
  ]) {
    const feed = navalBattle(template);
    const { world, intent } = capture(feed);
    const unit = world.self.units.first!;
    assert.equal(unit.attack(world.enemies.units.first!), undefined);
    assert.equal(unit.useAbility(abilityId, { type: 'position', ...position }), undefined);
    const order = intent(unit.useAbility(abilityId));
    await send(feed, order, {
      matchId,
      unitId: '30',
      action: { type: 'use_ability', abilityId, target: { type: 'none' } },
    });
    if (abilityId === 'tesla_nova') feed.snapshot!.units[0].overWater = false;
    else feed.snapshot!.units[0].nativeControl!.abilities = [];
    await send(feed, order);
  }
  const feed = navalBattle('SovietAntiStructureShip');
  const { world, intent } = capture(feed);
  await send(feed, intent(world.self.units.first!.setMode(true)), {
    matchId,
    unitId: '30',
    action: { type: 'set_mode', alternate: true },
  });
});

test('naval kamikaze rejects unconfirmed, submerged, airborne or lost targets at every step', async () => {
  const feed = navalBattle('JapanNavyScoutShip');
  const { world, intent, snapshot } = capture(feed);
  const target = { type: 'unit', playerId: 2, targetId: '50' } as const;
  const unit = world.self.units.first!;
  assert.equal(unit.useAbility('kamikaze', { ...target, playerId: 1 }), undefined);
  const action = unit.useAbility('kamikaze', target)!;
  const order = intent(action);
  await send(feed, order, {
    matchId,
    unitId: '30',
    action: { type: 'use_ability', abilityId: 'kamikaze', target: { type: 'unit', targetId: '50' } },
  });
  for (const change of [
    { localVisibility: 'hidden' },
    { observationId: '51' },
    { targetKind: 'infantry' },
    { submerged: true },
    { submerged: undefined },
    { airborne: true },
    { airborne: undefined },
    { typeId: '0xB142DEC6', weaponMode: '天翼形态', airborne: true },
    { typeId: '0xB142DEC6', weaponMode: '海翼形态', submerged: undefined },
    { typeId: '0xC3986ED4', weaponMode: '战机形态', airborne: undefined },
    { overWater: false },
    { overWater: undefined },
    { typeId: '0x07B91527' },
    { health: null },
  ]) {
    const next = structuredClone(feed);
    Object.assign(next.snapshot!.enemies![0].units[0], change);
    const current = capture(next);
    assert.equal(current.world.self.units.first!.useAbility('kamikaze', target), undefined);
    assert.equal(toIntent(action, snapshot, current.frame, 'lost surface target'), undefined);
    await send(next, order);
  }
  Object.assign(feed.snapshot!.enemies![0].units[0], { typeId: '0x1A2CA9AB', submerged: undefined });
  assert.ok(capture(feed).world.self.units.first!.useAbility('kamikaze', target));
  assert.equal(capture(feed, new Set(['30'])).world.self.units.first!.useAbility('kamikaze', target), undefined);
});

test('naval ramming uses only water locations on the current map', async () => {
  const feed = navalBattle('JapanAntiStructureShip');
  const target = { type: 'position', ...position } as const;
  const matchMap = {
    matchId,
    terrain: {
      name: 'coast',
      width: 500,
      height: 500,
      rows: 2,
      columns: 2,
      step: 500,
      waterHeight: 0,
      elevations: [-10, 10, -10, 10],
    },
  };
  const { world, intent } = capture(feed, undefined, matchMap);
  const unit = world.self.units.first!;
  assert.equal(unit.useAbility('ramming_speed', { ...target, x: 400 }), undefined);
  assert.equal(capture(feed).world.self.units.first!.useAbility('ramming_speed', target), undefined);
  const order = intent(unit.useAbility('ramming_speed', target));
  await send(
    feed,
    order,
    {
      matchId,
      unitId: '30',
      action: { type: 'use_ability', abilityId: 'ramming_speed', target },
    },
    matchMap,
  );
  await send(feed, order);
});

test('native abilities require a controlled actor, advertised skill and compatible live target', async () => {
  const feed = airBattle();
  const { world, intent, snapshot } = capture(feed);
  const { units } = world.self;
  const fighter = units.ofType(plane).available.first!;
  const cryo = units.ofType('AlliedSupportAircraft').first!;
  const target = { type: 'unit', playerId: 2, targetId: '50' } as const;
  assert.equal(units.ofType('ifv').available.count, 0);
  assert.equal(fighter.canAttack(world.enemies.units.first!), false);
  assert.equal(fighter.useAbility('return', target), undefined);
  assert.equal(fighter.useAbility('unknown'), undefined);
  assert.equal(cryo.useAbility('shrink_ray', { ...target, playerId: 1 }), undefined);
  assert.equal(units.ofType('AlliedMCV').first!.useAbility('deploy', { ...site, type: 'position' }), undefined);
  assert.equal(structuredClone(fighter).id, '30');
  const back = fighter.useAbility('return')!;
  await send(feed, intent(back), {
    matchId,
    unitId: '30',
    action: { type: 'use_ability', abilityId: 'return', target: { type: 'none' } },
  });
  await send(feed, intent(fighter.setStance('hold_fire')), {
    matchId,
    unitId: '30',
    action: { type: 'set_stance', stance: 'hold_fire' },
  });
  const shrink = cryo.useAbility('shrink_ray', target)!;
  const order = intent(shrink);
  await send(feed, order, {
    matchId,
    unitId: '31',
    action: { type: 'use_ability', abilityId: 'shrink_ray', target: { type: 'unit', targetId: '50' } },
  });
  const manual = capture(feed, new Set(['30']));
  assert.equal(manual.world.self.units.ofType(plane).first!.useAbility('return'), undefined);
  assert.equal(toIntent(back, manual.snapshot, manual.frame, 'manual'), undefined);
  feed.snapshot!.units[0].nativeControl!.abilities = [];
  feed.snapshot!.enemies![0].units[0].localVisibility = 'hidden';
  const after = capture(feed);
  assert.equal(toIntent(back, snapshot, after.frame, 'lost skill'), undefined);
  assert.equal(toIntent(shrink, snapshot, after.frame, 'hidden'), undefined);
  await send(feed, order);
  const legacy = createWorld({ ...snapshot, actors: undefined, maintenance: undefined });
  assert.equal(legacy.self.units.ofType(plane).available.count, 0);
  assert.equal(legacy.self.buildings.first!.sell(), undefined);
});

test('only a subsequent repairing observation confirms maintenance, sale and ability stay submitted', async () => {
  const feed = airBattle();
  const { building, world, frame, intent } = capture(feed);
  assert.equal(building.repair(false), undefined);
  assert.equal(capture(feed, new Set(['10'])).building.sell(), undefined);
  for (const action of [
    building.repair(),
    building.sell(),
    world.self.units.ofType(plane).first!.useAbility('return'),
  ]) {
    const order = intent(action);
    if (action?.type === 'repair' || action?.type === 'sell') {
      await send(feed, order, {
        matchId,
        buildingId: '10',
        action: action.type === 'sell' ? { type: 'sell' } : { type: 'repair', enabled: true },
      });
    }
    let current = frame.world;
    const states: string[] = [];
    const executor = new CommandExecutor(
      async () => ({ kind: 'submitted' }),
      () => current,
      () => 1000,
      (_, update) => states.push(update.state),
    );
    assert.ok(executor.dispatch(order, frame));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(states, ['sending', 'submitted']);
    const next = structuredClone(feed);
    next.snapshot!.sequence++;
    next.snapshot!.buildings![0].nativeControl!.repairing = true;
    current = capture(next).frame.world;
    executor.reconcile();
    assert.equal(states.at(-1), action?.type === 'repair' ? 'confirmed' : 'submitted');
    assert.equal(executor.productionBusy, false);
  }
});

function interception() {
  const feed = airBattle();
  const sample = feed.snapshot!;
  sample.units[0].nativeControl!.directAttack = true;
  const enemy = sample.enemies![0].units[0];
  enemy.targetKind = 'aircraft';
  enemy.typeId = gameObject('vindicator')!.id;
  return feed;
}

test('Apollo uses the actor API without joining the bomber roster, and only records submission', async () => {
  const feed = interception();
  const { world, snapshot, frame, intent } = capture(feed);
  assert.equal(snapshot.aircraft, undefined);
  assert.ok(frame.directAttack);
  assert.equal(frame.directBuildingAttack, false);
  const fighter = world.self.units.ofType(plane).available.first!;
  const enemy = world.enemies.units.first!;
  assert.equal(enemy.targetKind, 'aircraft');
  assert.ok(enemy.airborne && enemy.targetable);
  assert.ok(fighter.canAttack(enemy));
  const attack = fighter.attack(enemy)!;
  assert.deepEqual(attack, { type: 'attack', targetType: 'unit', unitId: '30', targetId: '50', playerId: 2 });
  const order = intent(attack);
  await send(feed, order, {
    matchId,
    unitId: '30',
    action: { type: 'attack', targetId: '50', playerId: 2, targetType: 'unit' },
  });
  const states: string[] = [];
  const executor = new CommandExecutor(
    async () => ({ kind: 'submitted' }),
    () => frame.world,
    () => 1000,
    (_, update) => states.push(update.state),
  );
  assert.ok(executor.dispatch(order, frame));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(states, ['sending', 'submitted']);
  const takeover = capture(feed, new Set(['30']));
  assert.equal(takeover.world.self.units.ofType(plane).first!.attack(enemy), undefined);
  assert.equal(toIntent(attack, takeover.snapshot, frame, 'manual'), undefined);
  const legacy = createWorld({ ...snapshot, actors: undefined });
  assert.equal(legacy.self.units.ofType(plane).first!.attack(enemy), undefined);
  const withBomber = structuredClone(feed);
  withBomber.snapshot!.units.push({ ...feed.snapshot!.units[0], nativeId: 41, typeId: gameObject('vindicator')!.id });
  withBomber.snapshot!.unitCount++;
  withBomber.snapshot!.enemies![0].buildings = [
    { ...producer(gameObject('airfield')!, '42'), localVisibility: 'visible' },
  ];
  const mixed = capture(withBomber);
  const bomber = mixed.world.self.units.ofType('vindicator').first!;
  const building = mixed.world.enemies.buildings.first!;
  assert.equal(mixed.snapshot.aircraft?.length, 1);
  assert.ok(bomber.canAttack(building));
  assert.equal(bomber.canAttack(enemy), false);
  assert.equal(mixed.world.self.units.ofType(plane).first!.canAttack(building), false);
});

test('Apollo requires a live, identified air target at each host boundary', async () => {
  const feed = interception();
  const { world, intent, snapshot } = capture(feed);
  const enemy = world.enemies.units.first!;
  const action = world.self.units.ofType(plane).first!.attack(enemy)!;
  const order = intent(action);
  for (const reason of [
    'ground',
    'hidden',
    'lost',
    'unknown',
    'wrong ID',
    'out of range',
    'ability',
    'dead',
    'demo',
    'contained',
  ]) {
    const next = structuredClone(feed);
    const fighter = next.snapshot!.units[0];
    const target = next.snapshot!.enemies![0].units[0];
    if (reason === 'ground') target.targetKind = 'vehicle';
    if (reason === 'hidden') target.localVisibility = 'hidden';
    if (reason === 'lost') next.snapshot!.enemies = [];
    if (reason === 'unknown') delete target.targetKind;
    if (reason === 'wrong ID') target.targetId = 40;
    if (reason === 'out of range') target.position = { ...position, x: position.x + 16385 };
    if (reason === 'ability') delete fighter.nativeControl!.directAttack;
    if (reason === 'dead') target.health = { ...health, current: 0 };
    if (reason === 'demo') next.status.source = 'demo';
    if (reason === 'contained') fighter.containment = 'transported';
    const changed = capture(next);
    assert.equal(changed.world.self.units.ofType(plane).first!.attack(enemy), undefined, reason);
    assert.equal(toIntent(action, snapshot, changed.frame, reason), undefined, reason);
    await send(next, order);
  }
  const changed = interception();
  changed.snapshot!.units[0].typeId = gameObject('vindicator')!.id;
  changed.snapshot!.enemies![0].units[0].targetKind = 'vehicle';
  assert.equal(toIntent(action, snapshot, capture(changed).frame, 'new actor'), undefined);
});

test('air-only attacks track transforming vehicles, Burst Drones and Rocket Angels', async () => {
  for (const [typeId, mode] of [
    ['0xC3986ED4', '战机形态'],
    ['0x6E8C5FFF', '直升机形态'],
    ['0xB142DEC6', '天翼形态'],
    ['0x12E7D7A4', undefined],
    ['0xD81C1012', undefined],
  ] as const) {
    const feed = interception();
    const target = feed.snapshot!.enemies![0].units[0];
    target.targetKind = typeId === '0xD81C1012' ? 'infantry' : 'vehicle';
    target.typeId = typeId;
    target.weaponMode = mode;
    const { world, intent, snapshot } = capture(feed);
    assert.equal(world.enemies.units.first!.airborne, true);
    const action = world.self.units.ofType(plane).first!.attack(world.enemies.units.first!)!;
    const order = intent(action);
    await send(feed, order, {
      matchId,
      unitId: '30',
      action: { type: 'attack', targetId: '50', playerId: 2, targetType: 'unit' },
    });
    if (!mode) continue;
    target.weaponMode = '地面形态';
    assert.equal(toIntent(action, snapshot, capture(feed).frame, 'landed'), undefined);
    await send(feed, order);
  }
});

test('a miner deploying an outpost never gets an MCV yard order', () => {
  const feed = airBattle();
  const miner = gameObject('AlliedMiner_Naval')!;
  feed.snapshot!.units[3].typeId = miner.id;
  const unit = capture(feed).world.self.units.ofType(miner.id).first!;
  assert.equal(unit.deploy(), undefined);
  assert.ok(unit.useAbility('deploy', { type: 'position', ...site }));
});

test('Allied naval MCV binds its deployment position and respects existing yards, control and completeness', async () => {
  const feed = airBattle();
  const mcv = 'AlliedMCV_Naval';
  feed.snapshot!.units[3].typeId = gameObject(mcv)!.id;
  const { world, intent, snapshot } = capture(feed);
  const unit = world.self.units.ofType(mcv).first!;
  const action = unit.deploy()!;
  assert.deepEqual(action, { type: 'deploy', unitId: '33' });
  assert.equal(unit.useAbility('deploy', { type: 'position', ...position }), undefined);
  assert.equal(
    capture(feed, new Set(['33']))
      .world.self.units.ofType(mcv)
      .first!.deploy(),
    undefined,
  );
  const order = intent(action);
  await send(feed, order, {
    matchId,
    unitId: '33',
    action: { type: 'use_ability', abilityId: 'deploy', target: { type: 'position', ...position } },
  });
  for (const reason of ['moved', 'ability', 'yard', 'incomplete', 'wrong faction']) {
    const next = structuredClone(feed);
    const sample = next.snapshot!;
    if (reason === 'moved') sample.units[3].position = site;
    if (reason === 'ability') sample.units[3].nativeControl!.abilities = [];
    if (reason === 'yard') sample.buildings = [producer(gameObject('AlliedConstructionYard')!)];
    if (reason === 'incomplete') sample.buildingCount = 2;
    if (reason === 'wrong faction') sample.player.faction = 'japan';
    const changed = capture(next);
    assert.equal(toIntent(action, snapshot, changed.frame, reason), undefined, reason);
    await send(next, order);
  }
});

test('disguise accepts identified local, allied and visible enemy infantry only', async () => {
  const feed = airBattle();
  const spy = gameObject('AlliedInfiltrationInfantry')!;
  const sample = feed.snapshot!;
  const infantry = {
    name: 'rifle',
    typeId: gameObject('peacekeeper')!.id,
    position,
    health,
    targetKind: 'infantry' as const,
  };
  sample.units.push(
    {
      name: spy.name,
      typeId: spy.id,
      position,
      health,
      nativeId: 34,
      nativeControl: { abilities: [...spy.abilities!] },
    },
    { ...infantry, nativeId: 35, observationId: '35', targetId: 35 },
  );
  sample.unitCount = sample.units.length;
  sample.allies = [
    { player: { id: 3, credits: null }, units: [{ ...infantry, targetId: 36, observationId: '36' }], unitCount: 1 },
  ];
  Object.assign(sample.enemies![0].units[0], infantry);
  const { world, intent, snapshot } = capture(feed);
  const agent = world.self.units.ofType(spy.template).first!;
  const cryo = world.self.units.ofType('AlliedSupportAircraft').first!;
  const target = { type: 'unit', playerId: 3, targetId: '36' } as const;
  assert.equal(agent.useAbility('disguise', { ...target, playerId: 1 }), undefined);
  assert.equal(agent.useAbility('disguise', { ...target, playerId: 1, targetId: '34' }), undefined);
  assert.equal(cryo.useAbility('shrink_ray', target), undefined);
  for (const [playerId, targetId] of [
    [1, '35'],
    [2, '50'],
    [3, '36'],
  ] as const) {
    const order = intent(agent.useAbility('disguise', { ...target, playerId, targetId }));
    await send(feed, order, {
      matchId,
      unitId: '34',
      action: { type: 'use_ability', abilityId: 'disguise', target: { type: 'unit', targetId } },
    });
  }
  const action = agent.useAbility('disguise', target)!;
  const order = intent(action);
  for (const reason of ['wrong ID', 'dead', 'missing', 'contained', 'vehicle', 'no allies']) {
    const next = structuredClone(feed);
    const ally = next.snapshot!.allies![0].units[0];
    if (reason === 'wrong ID') ally.targetId = 123;
    if (reason === 'dead') ally.health = { ...health, current: 0 };
    if (reason === 'missing') delete ally.targetKind;
    if (reason === 'contained') ally.containment = 'garrisoned';
    if (reason === 'vehicle') ally.targetKind = 'vehicle';
    if (reason === 'no allies') next.snapshot!.allies = null;
    const changed = capture(next);
    assert.equal(changed.world.self.units.ofType(spy.id).first!.useAbility('disguise', target), undefined, reason);
    assert.equal(toIntent(action, snapshot, changed.frame, reason), undefined, reason);
    await send(next, order);
  }
});

const cores = gameCatalog.objects.filter(d => d.deploysInto);
function mobile(template: string) {
  const def = gameObject(template)!;
  const feed = native(gameObject('JapanConstructionYard'));
  const sample = feed.snapshot!;
  assert.notEqual(def.faction, 'neutral');
  sample.player.faction = def.faction === 'neutral' ? 'japan' : def.faction;
  sample.units = [
    {
      typeId: def.id,
      name: def.name,
      nativeId: 42,
      position,
      health,
      weaponMode: '移动形态',
      nativeControl: { abilities: [...def.abilities!] },
    },
  ];
  sample.unitCount = 1;
  if (!def.deploysInto) {
    sample.buildings = def.faction === 'soviet' ? [producer(gameObject('SovietCrane')!)] : [];
    sample.buildingCount = sample.buildings.length;
  }
  return feed;
}

const deployRequest = {
  matchId,
  unitId: '42',
  action: { type: 'use_ability', abilityId: 'deploy', target: { type: 'position', ...position } },
};

test('all ten mobile cores can be trained and bind deploy_core to their own position', async () => {
  assert.equal(cores.length, 10);
  assert.equal(coreFor('JapanWallPiece'), undefined);
  assert.equal(coreFor('JapanConstructionYard'), undefined);
  assert.equal(coreFor('JapanPowerPlantEgg'), undefined);
  for (const def of cores) {
    const target = gameObject(def.deploysInto)!;
    assert.equal(coreFor(target.template)?.id, def.id);
    for (const id of [target.id, ...(target.variants ?? [])]) assert.equal(coreFor(id)?.kind, def.kind);
    const feed = mobile(def.id);
    const { building, snapshot, world, intent } = capture(feed);
    const unit = world.self.units.first!;
    assert.equal(snapshot.deployment, undefined);
    assert.ok(building.train(def.id));
    assert.equal(building.construct(target.id, position), undefined);
    assert.equal(unit.deploy(), undefined);
    assert.equal(unit.useAbility('deploy', { type: 'position', ...site }), undefined);
    const action = unit.deployCore()!;
    assert.deepEqual(action, { type: 'deploy_core', unitId: '42' });
    assert.deepEqual(action, deployCore(snapshot, '42'));
    const order = intent(action);
    assert.deepEqual(order.action, {
      type: 'deploy_core',
      typeId: def.id,
      buildingTypeId: target.id,
      position,
      playerId: 1,
    });
    await send(feed, order, deployRequest);
    const forged = { ...order, action: { ...order.action, buildingTypeId: '0x00000000' } } as Intent;
    await send(feed, forged);
    const bypass = {
      ...order,
      action: { type: 'use_ability', abilityId: 'deploy', target: { type: 'position', ...site } },
    } as Intent;
    await send(feed, bypass);
  }
});

test('core deployment rechecks identity, capability, control, completeness and movement', async () => {
  const feed = mobile('JapanPowerPlantEgg');
  const { frame, snapshot, world, intent } = capture(feed);
  const action = world.self.units.first!.deployCore()!;
  const order = intent(action);
  for (const extra of [{ position: site }, { target: site }, { buildingTypeId: 'made-up' }]) {
    const forged = { ...action, ...extra };
    assert.equal(validAction(forged), false);
    assert.equal(toIntent(forged, snapshot, frame, 'forged'), undefined);
  }
  const manual = capture(feed, new Set(['42']));
  assert.equal(manual.world.self.units.first!.deployCore(), undefined);
  assert.equal(toIntent(action, manual.snapshot, frame, 'manual'), undefined);
  assert.equal(toIntent(action, { ...snapshot, matchId: 'old' }, frame, 'old'), undefined);
  assert.equal(deployCore({ ...snapshot, actors: undefined }, '42'), undefined);
  for (const reason of [
    'demo',
    'ability',
    'deploying',
    'no handle',
    'dead',
    'contained',
    'position',
    'negative',
    'faction',
    'player',
    'incomplete',
    'partial',
    'unknown peer',
    'changed',
    'moved',
    'reused',
    'invalid',
    'unknown',
  ]) {
    const next = structuredClone(feed);
    const sample = next.snapshot!;
    const unit = sample.units[0];
    if (reason === 'demo') next.status.source = 'demo';
    if (reason === 'ability') unit.nativeControl!.abilities = [];
    if (reason === 'deploying' || reason === 'no handle') unit.weaponMode = '部署中';
    if (reason === 'no handle') delete unit.nativeControl;
    if (reason === 'negative') unit.position = { ...position, x: -1 };
    if (reason === 'dead') unit.health = { ...health, current: 0 };
    if (reason === 'contained') unit.containment = 'transported';
    if (reason === 'position') unit.position = { ...position, z: NaN };
    if (reason === 'faction') sample.player.faction = 'allies';
    if (reason === 'player') sample.player.id = 3;
    if (reason === 'incomplete') sample.buildingCount = 2;
    if (reason === 'partial') sample.unitCount = 2;
    if (reason === 'unknown peer') {
      sample.units.push({ name: 'other', typeId: 'other', position, health });
      sample.unitCount = 2;
    }
    if (reason === 'changed') unit.typeId = gameObject('JapanRefineryEgg')!.id;
    if (reason === 'moved') unit.position = site;
    if (reason === 'reused') unit.observationId = '52';
    if (reason === 'invalid') unit.nativeId = 0xffffffff;
    if (reason === 'unknown') delete sample.buildingCount;
    const current = capture(next);
    assert.equal(toIntent(action, snapshot, current.frame, reason), undefined, reason);
    if (reason === 'deploying' || reason === 'no handle') assert.equal(current.world.self.units.first!.deploying, true);
    await send(next, order);
  }
  const near = structuredClone(feed);
  near.snapshot!.units[0].position = { ...position, x: 105 };
  const adjusted = toIntent(action, snapshot, capture(near).frame, 'near');
  assert.ok(adjusted && adjusted.action.type === 'deploy_core');
  assert.equal(adjusted.action.position.x, 105);
  await send(near, order);
});

test('naval core keeps its observed Z, rejects known land and out-of-map destinations at submission', async () => {
  const feed = mobile('JapanNavalYardEgg');
  const { snapshot, world, intent } = capture(feed);
  const action = world.self.units.first!.deployCore()!;
  const order = intent(action);
  for (const [width, z, allowed] of [
    [500, -50, true],
    [500, 10, false],
    [50, -50, false],
  ] as const) {
    const terrain = {
      name: 'test',
      width,
      height: 500,
      rows: 2,
      columns: 2,
      step: 500,
      elevations: [z, z, z, z],
      waterHeight: 0,
    };
    const matchMap = { matchId, terrain };
    const frame = readFrame(feed, 1000, true, matchMap);
    assert.ok(frame.world);
    assert.equal(!!deployCore({ ...snapshot, terrain }, '42'), allowed);
    assert.equal(!!toIntent(action, snapshot, frame, 'water'), allowed);
    const result = await sendIntent(
      {
        feed,
        matchMap,
        orderBuilding: async () => assert.fail(),
        orderUnit: async request => {
          assert.deepEqual(request, deployRequest);
          return { ok: true, receipt: { status: 'submitted', sequence: 2 } };
        },
      },
      order,
      1000,
      true,
    );
    assert.equal(result.kind === 'submitted', allowed);
  }
});

test('deployment distinguishes six MCVs, both Soviet outpost vehicles and construction cranes', async () => {
  const mcvs = gameCatalog.objects.filter(d => d.deploysYard);
  assert.equal(mcvs.length, 6);
  for (const def of [...mcvs, gameObject('SovietSurveyor')!, gameObject('SovietSurveyor_Naval')!]) {
    const feed = mobile(def.template);
    const { snapshot, world, intent } = capture(feed);
    const unit = world.self.units.first!;
    assert.equal(unit.deployCore(), undefined);
    const outpost = unit.useAbility('deploy', { type: 'position', ...position });
    assert.equal(!!outpost, !def.deploysYard);
    assert.equal(!!unit.deploy(), !!def.deploysYard);
    const action = outpost ?? unit.deploy()!;
    const order = intent(action);
    await send(feed, order, deployRequest);
    feed.snapshot!.units[0].weaponMode = '部署中';
    assert.equal(toIntent(action, snapshot, capture(feed).frame, 'deploying'), undefined);
    await send(feed, order);
  }
});

test('a new matching building near a disappeared core confirms deployment only on complete local evidence', async () => {
  const feed = mobile('JapanWarFactoryEgg');
  const sample = feed.snapshot!;
  const factory = gameObject('JapanWarFactory')!;
  sample.buildings!.push(producer(factory, '9'));
  sample.buildingCount = 2;
  const { world, frame, intent } = capture(feed);
  const order = intent(world.self.units.first!.deployCore());
  let current = frame.world;
  let now = 0;
  const states: string[] = [];
  const executor = new CommandExecutor(
    async () => ({ kind: 'submitted' }),
    () => current,
    () => now,
    (_, update) => states.push(update.state),
  );
  assert.ok(executor.dispatch(order, frame));
  await Promise.resolve();
  now = 4000;
  let seq = 1;
  for (const reason of [
    'gone',
    'same ID',
    'wrong type',
    'far',
    'missing ID',
    'dead',
    'still present',
    'partial',
    'unknown unit',
    'different player',
    'wrong ownership',
    'valid',
  ]) {
    const next = structuredClone(feed);
    const data = next.snapshot!;
    data.sequence = ++seq;
    if (reason !== 'still present') data.units = [];
    if (reason === 'unknown unit') data.units = [{ name: 'unidentified', typeId: 'other', position, health }];
    data.unitCount = reason === 'partial' ? 2 : data.units.length;
    if (reason === 'different player') data.player.id = 3;
    const added = producer(factory, '123');
    added.typeId = factory.variants![0];
    if (reason === 'same ID') added.instanceId = '9';
    if (reason === 'wrong type') added.typeId = gameObject('JapanBarracks')!.id;
    if (reason === 'far') added.position = site;
    if (reason === 'missing ID') delete added.instanceId;
    if (reason === 'dead') added.health = { ...health, current: 0 };
    if (reason !== 'gone') data.buildings!.push(added);
    data.buildingCount = data.buildings!.length;
    current = capture(next).frame.world;
    if (reason === 'wrong ownership')
      current = {
        ...current,
        buildings: current.buildings?.map(b => (b.id === '123' ? { ...b, ownership: 'ally' } : b)),
      };
    executor.reconcile();
    assert.equal(states.at(-1), reason === 'valid' ? 'confirmed' : 'submitted', reason);
  }
});

test('native overflow identities distinguish a hidden core from a replacement without granting extra control', async () => {
  const feed = mobile('JapanPowerPlantEgg');
  const sample = feed.snapshot!;
  const core = sample.units[0];
  const identity = (id: number) => ({
    observationId: String(id),
    typeId: core.typeId,
    name: core.name,
    faction: 'japan' as const,
  });
  const others = Array.from({ length: 100 }, (_, i) => identity(200 + i));
  sample.units.push(...others.slice(0, 99).map(u => ({ ...core, nativeId: Number(u.observationId) })));
  sample.unitCount = 101;
  sample.unitRoster = [identity(42), ...others];
  const { snapshot, world, frame, intent } = capture(feed);
  assert.equal(world.self.unitsComplete, false);
  assert.equal(world.self.unitIdentities?.length, 101);
  assert.equal(world.self.units.count, 100);
  assert.equal(deployCore(snapshot, '299'), undefined);
  const order = intent(deployCore(snapshot, '42'));
  for (const replacement of [identity(42), identity(0), { ...identity(42), typeId: 'other' }]) {
    const bad = structuredClone(feed);
    if (replacement.typeId === 'other') bad.snapshot!.unitRoster![0] = replacement;
    else bad.snapshot!.unitRoster![100] = replacement;
    const invalid = capture(bad);
    assert.equal(invalid.world.self.unitIdentities, undefined);
    assert.equal(deployCore(invalid.snapshot, '42'), undefined);
    await send(bad, order);
  }
  let current = frame.world;
  const states: string[] = [];
  const executor = new CommandExecutor(
    async () => ({ kind: 'submitted' }),
    () => current,
    () => 1000,
    (_, update) => states.push(update.state),
  );
  assert.ok(executor.dispatch(order, frame));
  await Promise.resolve();
  sample.buildings!.push({
    name: '电厂',
    instanceId: '500',
    typeId: gameObject('JapanPowerPlant')!.id,
    position,
    health,
    production: null,
  });
  sample.buildingCount = 2;
  sample.units = others.map(u => ({ ...core, nativeId: Number(u.observationId) }));
  sample.sequence++;
  current = capture(feed).frame.world;
  executor.reconcile();
  assert.equal(states.at(-1), 'submitted');
  sample.unitRoster[0] = identity(501);
  sample.sequence++;
  current = capture(feed).frame.world;
  executor.reconcile();
  assert.equal(states.at(-1), 'confirmed');
});

test('an external core Bot previews, claims, sends one order and blocks repeats after timeout', async () => {
  const feed = mobile('JapanPowerPlantEgg');
  let now = 1000;
  const sent: Intent[] = [];
  const createBot = () =>
    new BotManager('core', {
      async step({ snapshot }) {
        const action = createWorld(snapshot).self.units.first?.deployCore();
        return { type: 'decision', actions: action ? [action, action] : [], logs: [], elapsedMs: 0 };
      },
      end() {},
    });
  const agent = new AgentRuntime(
    createBot,
    async order => {
      sent.push(order);
      return { kind: 'submitted' };
    },
    () => {},
    () => now,
  );
  const tick = async () => {
    feed.snapshot!.sequence++;
    feed.snapshot!.capturedAt = new Date(now).toISOString();
    const frame = readFrame(feed, now, true);
    agent.receive(frame);
    await new Promise(resolve => setImmediate(resolve));
  };
  try {
    await tick();
    assert.equal(sent.length, 0);
    assert.equal(agent.status.bot?.trace?.candidates[0].selected, true);
    assert.equal(agent.status.bot?.trace?.candidates[1].reason, '重复指令');
    agent.setMode('control', matchId);
    await tick();
    assert.equal(sent[0]?.action.type, 'deploy_core');
    now += 12100;
    await tick();
    await tick();
    assert.equal(sent.length, 1);
  } finally {
    agent.close();
  }
});
