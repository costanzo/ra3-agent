import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWorld, gameObject, type ProductionOption, type ProductionRequirements } from '@ra3-agent/sdk';
import { readFrame, sendIntent } from '../../runtime/src/adapters/bridge-adapter';
import { snapshotForBot, toIntent } from '../../runtime/src/bot/actions';
import type { Intent } from '../../runtime/src/core/contracts';
import { UnitRoleManager } from '../../runtime/src/core/managers/unit-role-manager';
import type { Feed, ProductionOrder, Snapshot as Sample } from '../../runtime/src/feed';

type Building = NonNullable<Sample['buildings']>[number];
type Option = NonNullable<Building['trainable']>[number];
const matchId = 'technology';
const buildingId = '101';
const site = { x: 400, y: 100, z: 0 };

function option(type: string): Option {
  const def = gameObject(type)!;
  return {
    typeId: def.id,
    name: def.name,
    cost: def.cost!,
    structure: def.category === 'building',
    requirements: { producerReady: true, missingStructures: [], upgrade: def.upgrade ? 'met' : 'not_required' },
  };
}

function native(producer: string, ...trainable: Option[]): Extract<Feed, { connection: 'connected' }> {
  const { id, name } = gameObject(producer)!;
  return {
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
      player: { id: 1, faction: 'allies', credits: 10000 },
      units: [],
      unitCount: 0,
      buildingCount: 1,
      buildings: [
        {
          instanceId: buildingId,
          name,
          typeId: id,
          position: { x: 100, y: 100, z: 0 },
          health: { current: 100, max: 100 },
          production: [],
          trainable,
        },
      ],
    },
  };
}

function capture(feed: Feed, manual = false) {
  const frame = readFrame(feed, 1000, true);
  assert.ok(frame.world);
  const units = new UnitRoleManager(() => []).forTask('external-bot', frame.world);
  const snapshot = snapshotForBot({ frame, units, mode: 'control' }, new Set(), new Set(manual ? [buildingId] : []));
  const world = createWorld(snapshot);
  return { frame, snapshot, world, building: world.self.buildings.first! };
}

async function send(feed: Feed, order: Intent, expected?: ProductionOrder['action']) {
  const sent: ProductionOrder[] = [];
  const result = await sendIntent(
    {
      feed,
      orderUnit: async () => assert.fail(),
      orderNativeUnit: async () => assert.fail(),
      orderProduction: async request => {
        sent.push(request);
        return { ok: true, receipt: { sequence: 2 } };
      },
    },
    order,
    1000,
    true,
  );
  assert.deepEqual(sent, expected ? [{ matchId, buildingId, action: expected }] : []);
  assert.equal(result.kind === 'submitted', !!expected);
}

test('local options expose all unmet prerequisites, original IDs and names without granting control', () => {
  const locked = option('guardian');
  const missing = [gameObject('power_plant')!.id, gameObject('refinery')!.id];
  locked.requirements!.missingStructures = missing;
  locked.requirements!.upgrade = 'missing';
  locked.disabledReason = '桥接层原始说明';
  const feed = native('war_factory', locked);
  const local = feed.snapshot!.buildings![0];
  feed.snapshot!.mapBuildings = [structuredClone(local)];
  delete local.instanceId;
  const { building, world, snapshot } = capture(feed);
  const observed: ProductionOption = building.productionOption('guardian')!;
  const requirements: ProductionRequirements = observed.requirements!;
  assert.deepEqual(observed, locked);
  assert.ok(Object.isFrozen(requirements.missingStructures));
  assert.deepEqual(requirements.missingStructures, missing);
  assert.deepEqual(snapshot.buildings[0].productionOptions, [locked]);
  assert.equal(building.train('guardian'), undefined);
  assert.equal(world.neutral.buildings.first!.productionOptions, undefined);
  assert.equal(world.neutral.buildings.first!.productionOption('guardian'), undefined);
});

test('lookup prefers exact identifiers and resolves templates, variants and producer-specific Riptide IDs', async () => {
  const yard = capture(native('AlliedConstructionYard', option('barracks'))).building;
  const barracks = gameObject('barracks')!;
  for (const key of [barracks.id, barracks.template, barracks.kind, ...barracks.variants!])
    assert.equal(yard.productionOption(key)?.typeId, barracks.id);
  assert.equal(yard.productionOption('unknown'), undefined);
  const ground = option('AlliedAntiInfantryVehicle_Ground');
  const naval = option('AlliedAntiInfantryVehicle');
  for (const [producer, variant] of [
    ['war_factory', ground],
    ['AlliedNavalYard', naval],
  ] as const) {
    const feed = native(producer, variant);
    const { building, snapshot, frame } = capture(feed);
    assert.equal(building.productionOption('riptide')?.typeId, variant.typeId);
    assert.equal(building.productionOption(gameObject(variant.typeId)!.template)?.typeId, variant.typeId);
    const order = toIntent(building.train('riptide')!, snapshot, frame, 'test')!;
    await send(feed, order, { type: 'train', typeId: variant.typeId });
  }
  naval.requirements!.producerReady = false;
  const both = capture(native('war_factory', naval, ground)).building;
  assert.equal(both.productionOption(naval.typeId)?.typeId, naval.typeId);
  assert.equal(both.productionOption('AlliedAntiInfantryVehicle')?.typeId, naval.typeId);
  assert.equal(both.productionOption('riptide')?.typeId, ground.typeId);
  assert.equal(both.train(naval.typeId), undefined);
  assert.ok(both.train(ground.typeId));
});

test('readiness, upgrade and prerequisite failures block raw and SDK orders even without disabledReason', async () => {
  const initial = capture(native('war_factory', option('guardian')));
  const action = initial.building.train('guardian')!;
  const order = toIntent(action, initial.snapshot, initial.frame, 'test')!;
  for (const [change, reason] of [
    [{ producerReady: false }, '生产建筑尚未就绪'],
    [{ producerReady: null }, '生产建筑状态暂不可读'],
    [{ upgrade: 'unknown' }, '科技状态暂不可读'],
    [{ upgrade: 'missing' }, '需要二级盟军许可'],
    [{ missingStructures: [gameObject('barracks')!.id] }, '需要' + gameObject('barracks')!.name],
  ] as const) {
    const blocked = option('guardian');
    Object.assign(blocked.requirements!, change);
    const feed = native('war_factory', blocked, option('ifv'));
    const next = capture(feed);
    assert.equal(next.building.productionOption('guardian')?.disabledReason, reason);
    assert.equal(next.building.producer?.disabledReasons?.guardian, reason);
    assert.ok(next.building.canTrain('ifv'));
    assert.equal(next.building.train('guardian'), undefined);
    assert.equal(toIntent(action, initial.snapshot, next.frame, 'changed'), undefined);
    assert.equal(toIntent(action, next.snapshot, initial.frame, 'changed'), undefined);
    await send(feed, order);
  }
});

test('technology restrictions block new construction but never suppress an already finished placement', async () => {
  const product = option('barracks');
  const feed = native('AlliedConstructionYard', product);
  const before = capture(feed);
  const action = before.building.construct('barracks', site)!;
  const build = toIntent(action, before.snapshot, before.frame, 'test')!;
  await send(feed, build, { type: 'build', typeId: product.typeId });
  product.requirements!.producerReady = null;
  const blocked = capture(feed);
  assert.ok(blocked.building.yard?.disabled?.includes('barracks'));
  assert.equal(blocked.building.construct('barracks', site), undefined);
  assert.equal(toIntent(action, before.snapshot, blocked.frame, 'changed'), undefined);
  await send(feed, build);
  feed.snapshot!.buildings![0].production = [
    {
      typeId: product.typeId,
      name: product.name,
      progress: 100,
      state: 'ready_to_place',
    },
  ];
  const ready = capture(feed);
  const place = ready.building.construct('barracks', site)!;
  assert.equal(place.type, 'place');
  await send(feed, toIntent(place, ready.snapshot, ready.frame, 'test')!, {
    type: 'place',
    typeId: product.typeId,
    position: site,
  });
});

test('older observations retain previous behavior and never infer requirements from the catalog', () => {
  const product = option('guardian');
  delete product.requirements;
  const feed = native('war_factory', product);
  const { building, snapshot } = capture(feed);
  assert.equal(building.productionOption('guardian')?.requirements, undefined);
  assert.ok(building.canTrain('guardian'));
  const legacy = createWorld({
    ...snapshot,
    buildings: snapshot.buildings.map(({ productionOptions, ...item }) => item),
  });
  assert.equal(legacy.self.buildings.first!.productionOption('guardian'), undefined);
  assert.ok(legacy.self.buildings.first!.canTrain('guardian'));
  product.disabledReason = '需要升级';
  assert.equal(capture(feed).building.canTrain('guardian'), false);
});

test('clearance orders require a controllable, idle and affordable native yard', async () => {
  const feed = native('AlliedConstructionYard', option('barracks'));
  const sample = feed.snapshot!;
  const local = sample.buildings![0];
  local.nativeControl = { canSell: true, clearance: 'available' };
  sample.player.credits = 1500;
  const { building, snapshot, frame } = capture(feed);
  const action = building.upgradeClearance()!;
  assert.deepEqual(action, { type: 'upgrade_clearance', buildingId });
  const order = toIntent(action, snapshot, frame, 'test')!;
  await send(feed, order, { type: 'upgrade_clearance' });
  assert.equal(capture(feed, true).building.upgradeClearance(), undefined);
  sample.player.credits = 1499;
  assert.equal(capture(feed).building.upgradeClearance(), undefined);
  await send(feed, order);
  sample.player.credits = 5000;
  local.nativeControl.clearance = 'researching';
  assert.equal(capture(feed).building.upgradeClearance(), undefined);
  local.nativeControl.clearance = 'available';
  local.production = [{ typeId: gameObject('barracks')!.id, name: '兵营', progress: 50, state: 'producing' }];
  assert.equal(capture(feed).building.upgradeClearance(), undefined);
  local.production = [];
  feed.status.source = 'demo';
  assert.equal(capture(feed).building.upgradeClearance(), undefined);
});
