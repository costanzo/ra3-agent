import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alliedProtocols, refinerySite, type Snapshot, type Structure, type Unit, type Vehicle } from '@ra3-agent/sdk';
import { Economy } from '../../examples/allied-joint-offensive/src/economy';
import { layout } from '../../runtime/src/bot/scenario-config';
import { battleSnapshot } from './fixtures';

const { origin, terrain } = layout(
  { name: 'joint', map: 'plain', credits: 10000, income: 0, frames: 600, events: [], spawn: 1 },
  42,
);
const coast = { defending: false, naval: true, airSuccess: false, airLosses: 0, airBlocked: false };
const airThreat = { position: origin, targetKind: 'aircraft' as const, id: 'enemy', playerId: 2 };
const hp = { current: 100, max: 100 };
const line: Unit[] = Array.from({ length: 5 }, (_, i) => ({
  id: String(100 + i),
  kind: i < 2 ? 'peacekeeper' : 'javelin',
  position: origin,
  health: hp,
  available: true,
}));
const convoy: Vehicle[] = (['riptide', 'riptide', 'guardian', 'guardian', 'ifv'] as const).map((kind, i) => ({
  id: String(200 + i),
  kind,
  position: origin,
  health: hp,
  available: true,
  directAttack: true,
}));
const order: Structure[] = [
  'barracks',
  'power_plant',
  'refinery',
  'refinery',
  'power_plant',
  'war_factory',
  'airfield',
];
const yard = {
  id: '1',
  available: true,
  position: origin,
  clearance: 'available' as const,
  queue: [],
  costs: { barracks: 500, power_plant: 800, refinery: 2000, war_factory: 2000, airfield: 1000 },
};
const barracks = { id: '2', available: true, queue: [], costs: { attack_dog: 200, javelin: 300, peacekeeper: 200 } };
const factory = { id: '3', available: true, queue: [], costs: { riptide: 750, ifv: 800, guardian: 950 } };
const pad = { id: '4', available: true, queue: [], costs: { vindicator: 1200, AlliedFighterAircraft: 1000 } };
const yardAtSea = {
  id: '5',
  available: true,
  queue: [],
  costs: { riptide: 750, AlliedAntiNavyShipTech1: 1500, AlliedAntiAirShip: 900 },
};
const funds = { complete: true, credits: 4500, remainingQueueCost: 0, power: { generated: 250, consumed: 200 } };
const building = (typeId: string, id: string, position: { x: number; y: number } = origin) => ({
  typeId,
  id,
  position,
  ownership: 'local' as const,
  constructionYard: false,
});
const buildings = [
  building('barracks', '2'),
  building('war_factory', '3'),
  building('airfield', '4'),
  building('AlliedNavalYard', '5'),
];
const make = () => new Economy(() => {});
function frame(sequence: number, patch: Partial<Snapshot> = {}): Snapshot {
  return battleSnapshot({
    matchId: 'joint',
    sequence,
    capturedAt: sequence * 1000,
    source: 'native',
    mode: 'control',
    terrain,
    roster: { self: { id: 1, unitsComplete: true }, allies: [], enemies: [{ id: 2 }] },
    capabilities: { canControl: true, canBuild: true, canTrain: true },
    constructionComplete: true,
    structures: order.map(kind => ({ kind, position: origin })),
    yards: [yard],
    buildings,
    producers: [barracks, factory, pad],
    units: line,
    vehicles: convoy,
    enemies: [],
    economy: funds,
    ...patch,
  });
}

test('joint opening places both refineries before the factory and finishes paid orders despite a drop in credits', () => {
  const e = make();
  const structures: Snapshot['structures'][number][] = [];
  let n = 1;
  for (const kind of order) {
    const a = e
      .step(frame(n, { structures, producers: [], units: [], vehicles: [], buildings: [] }), coast)
      .find(a => a.type === 'build');
    assert.ok(a?.type === 'build');
    assert.equal(a.kind, kind);
    e.feedback({ id: 'b' + n, status: 'confirmed', sequence: n++, action: a });
    const placed = e
      .step(
        frame(n, {
          structures,
          producers: [],
          units: [],
          vehicles: [],
          buildings: [],
          economy: { ...funds, credits: 0 },
          yards: [{ ...yard, queue: [{ kind, ready: true }] }],
        }),
        coast,
      )
      .find(a => a.type === 'place');
    assert.ok(placed?.type === 'place');
    assert.equal(placed.kind, kind);
    structures.push({ kind, position: placed.position });
    e.feedback({ id: 'p' + n, status: 'confirmed', sequence: n++, action: placed });
    // Retire the old order before the yard accepts the next.
    e.step(frame(n++, { structures, producers: [], units: [], vehicles: [], buildings: [] }), coast);
  }
  assert.equal(new Set(structures.map(b => JSON.stringify(b.position))).size, 7);
});

test('joint opening continues after a blocked second mine and switches back when that site reopens', () => {
  const e = make();
  const patch = {
    structures: frame(1).structures.slice(0, 3),
    terrain: { ...terrain, landmarks: { ...terrain.landmarks!, oreNodes: [] } },
  };
  const build = (n: number, s: Partial<Snapshot>) =>
    e
      .step(frame(n, s), coast)
      .map(a => (a.type === 'build' ? a.kind : undefined))
      .find(Boolean);
  assert.equal(build(1, patch), undefined);
  assert.equal(build(12, patch), undefined);
  assert.equal(build(13, patch), 'power_plant');
  assert.equal(build(14, { structures: patch.structures }), 'refinery');
});

test('joint reinforcements protect a missing Javelin at its actual price, even with low cash and no peacekeepers', () => {
  const e = make();
  const patch = { units: [], producers: [{ ...barracks, costs: { ...barracks.costs, javelin: 325 } }, factory, pad] };
  const run = (n: number, credits: number) =>
    e.step(frame(n, { ...patch, economy: { ...funds, credits, remainingQueueCost: 50 } }), coast);
  assert.equal(run(1, 374).length, 0);
  assert.equal(run(2, 375).find(a => a.type === 'train')?.kind, 'javelin');
  assert.equal(e.step(frame(3, { ...patch, producers: [{ ...factory, queue: null }, barracks] }), coast).length, 0);
  assert.equal(
    e.step(
      frame(4, {
        ...patch,
        economy: { ...funds, inFlight: { type: 'train', buildingId: '2', kind: 'javelin', count: 1, cost: 325 } },
      }),
      coast,
    ).length,
    0,
  );
});

test('joint aircraft and vehicles do not block one another and a lost second ACV is replaced via the shipyard', () => {
  const e = make();
  const setup = {
    vehicles: convoy.slice(1),
    producers: [factory, yardAtSea, { ...pad, queue: ['AlliedFighterAircraft' as const] }],
  };
  const replacement = e.step(frame(1, setup), coast).find(a => a.type === 'train');
  assert.equal(replacement?.kind, 'riptide');
  assert.equal(replacement?.buildingId, yardAtSea.id);
  assert.ok(replacement);
  e.feedback({ action: replacement, id: 'order', status: 'confirmed', sequence: 1 });
  const queued = e.step(frame(2, { ...setup, producers: [factory, { ...yardAtSea, queue: ['riptide'] }, pad] }), coast);
  assert.equal(queued.find(a => a.type === 'train')?.kind, 'vindicator');
  assert.ok(!e.step(frame(3, setup), coast).some(a => a.type === 'train' && a.kind === 'riptide'));
  const next = e.step(frame(4, { producers: setup.producers }), coast);
  assert.equal(next.find(a => a.type === 'train')?.kind, 'AlliedAntiNavyShipTech1');
  const escort = e.step(frame(5, { producers: setup.producers, enemies: [airThreat] }), coast);
  assert.equal(escort.find(a => a.type === 'train')?.kind, 'AlliedAntiAirShip');
});

test('joint factory receives ACV orders if the shipyard refuses, without consuming the first ACV budget on the airfield', () => {
  const e = make();
  const patch = {
    vehicles: [],
    structures: frame(1).structures.slice(0, -1),
    producers: [factory, yardAtSea],
    economy: { ...funds, credits: 1000 },
  };
  const orders = e.step(frame(1, patch), coast);
  assert.ok(!orders.some(a => a.type === 'build'));
  const train = orders.find(a => a.type === 'train');
  assert.ok(train?.buildingId === '5');
  e.feedback({ id: 'reject', action: train, status: 'rejected', sequence: 1 });
  assert.equal(e.step(frame(2, patch), coast).find(a => a.type === 'train')?.buildingId, '3');
});

test('joint clearance cannot take the airfield budget as the previous factory queue clears', () => {
  const e = make();
  const locked = { ...factory, costs: { ifv: 800, riptide: 750 }, queue: ['riptide' as const] };
  const patch = { vehicles: [], structures: frame(1).structures.slice(0, 5), producers: [barracks, locked] };
  const placed = e
    .step(frame(1, { ...patch, yards: [{ ...yard, queue: [{ kind: 'war_factory', ready: true }] }] }), coast)
    .find(a => a.type === 'place');
  assert.ok(placed?.type === 'place');
  e.feedback({ id: 'factory', sequence: 1, status: 'confirmed', action: placed });
  const next = { ...patch, structures: [...patch.structures, { kind: placed.kind, position: placed.position }] };
  assert.ok(!e.step(frame(2, next), coast).some(a => a.type === 'upgrade_clearance'));
  assert.ok(e.step(frame(3, next), coast).some(a => a.type === 'build' && a.kind === 'airfield'));
});

test('joint handles brownouts before spending and lets a ready remote shipyard placement remain with Harbor', () => {
  const e = make();
  const orders = e.step(
    frame(1, { units: [], economy: { ...funds, power: { generated: 150, consumed: 200 } } }),
    coast,
  );
  assert.equal(orders.length, 1);
  assert.ok(orders[0].type === 'build' && orders[0].kind === 'power_plant');
  const ready = e.step(
    frame(2, { units: [], yards: [{ ...yard, queue: [{ kind: 'AlliedNavalYard', ready: true }] }] }),
    coast,
  );
  assert.ok(ready.some(a => a.type === 'train'));
  assert.ok(!ready.some(a => a.type === 'place' || a.type === 'build' || a.type === 'upgrade_clearance'));
});

test('joint tech uses the full 1500 without double reservation, stays on light armor after an unknown result and recovers', () => {
  const e = make();
  const locked = { ...factory, costs: { ifv: 800, riptide: 750 } };
  const patch = { vehicles: convoy.slice(0, 2), producers: [barracks, locked], economy: { ...funds, credits: 1500 } };
  const situation = { ...coast, airBlocked: true };
  const upgrade = e.step(frame(1, patch), situation).find(a => a.type === 'upgrade_clearance');
  assert.ok(upgrade);
  e.feedback({ id: 'upgrade', status: 'unknown', action: upgrade, sequence: 1 });
  assert.ok(!e.step(frame(35, patch), situation).some(a => a.type === 'upgrade_clearance'));
  assert.equal(e.lightPush, false);
  assert.equal(e.step(frame(36, patch), situation).find(a => a.type === 'train')?.kind, 'ifv');
  assert.equal(e.lightPush, true);
  assert.equal(
    e.step(frame(37, { ...patch, producers: [barracks, factory] }), situation).find(a => a.type === 'train')?.kind,
    'guardian',
  );
  assert.equal(e.lightPush, false);
});

test('joint protocol and air replenishment react to loss, interception and blocked routes', () => {
  const e = make();
  const patch = {
    protocolPoints: 1,
    protocols: [],
    selectableProtocols: [alliedProtocols.advancedAeronautics, alliedProtocols.highTechnology],
  };
  const buy = e.step(frame(1, patch), coast).find(a => a.type === 'select_protocol');
  assert.ok(buy?.protocolId === alliedProtocols.advancedAeronautics);
  e.feedback({ id: 'protocol', status: 'unknown', action: buy, sequence: 1 });
  const defended = { ...coast, airBlocked: true };
  const actions = e.step(frame(2, { ...patch, enemies: [airThreat] }), defended);
  assert.ok(!actions.some(a => a.type === 'select_protocol'));
  assert.equal(actions.find(a => a.type === 'train')?.kind, 'AlliedFighterAircraft');
  assert.equal(e.step(frame(3), { ...coast, airLosses: 2 }).length, 0);
  const bomber = {
    id: '8',
    kind: 'vindicator' as const,
    position: origin,
    health: hp,
    directAttack: true,
    canReturn: true,
    available: true,
  };
  assert.equal(e.step(frame(36, { aircraft: [bomber] }), coast).length, 0);
  assert.equal(
    e.step(frame(37, { aircraft: [bomber] }), { ...coast, airSuccess: true }).find(a => a.type === 'train')?.kind,
    'vindicator',
  );
});

test('joint coastal expansion starts during clearance research with two stable mines and a partial guard', () => {
  const e = make();
  const nodes = terrain.landmarks!.oreNodes.slice(0, 2);
  const sites = nodes.map(refinerySite);
  const researching = {
    ...yard,
    clearance: 'researching' as const,
    queue: [{ kind: null, ready: false }],
    costs: { ...yard.costs, AlliedNavalYard: 1100 },
  };
  for (let i = 1; i <= 9; i++) {
    const s = frame(i, {
      buildings: sites.map((p, j) => building('refinery', String(j + 20), p)),
      vehicles: convoy.slice(0, 1),
      manualUnits: i === 6 ? ['200'] : [],
      yards: [researching],
      producers: [barracks, { ...factory, costs: { riptide: 750, ifv: 800 } }],
      economy: { ...funds, credits: i >= 8 ? 1800 : 4000 + i * 10 },
    });
    const miners = nodes.map((n, j) => ({
      typeId: 'AlliedMiner',
      id: String(300 + j),
      ownership: 'local' as const,
      contained: false,
      position: i % 2 ? n : sites[j],
    }));
    const orders = e.step(
      { ...s, observedUnits: [...s.observedUnits, ...miners] },
      { ...coast, coast: true, reservingDock: i >= 8, defending: i === 7 || i === 9 },
    );
    assert.equal(e.canExpand, i === 5 || i === 8);
    if (i === 8) assert.ok(!orders.some(a => a.type === 'train'), 'hold the observed dock price while moving to shore');
    if (i === 9)
      assert.equal(orders.find(a => a.type === 'train')?.kind, 'riptide', 'release the reservation for base defense');
  }
});

test('a quiet coast still gets a fleet, with tier-one fallback, escorts and replenishment', () => {
  const calm = { ...coast, coast: true, naval: false, airBlocked: true };
  const dock = { ...yardAtSea, costs: { ...yardAtSea.costs, AlliedAntiNavalScout: 750 } };
  const choose = (patch: Partial<Snapshot>, plan = calm) => {
    const f = frame(1, { producers: [factory, dock], ...patch });
    return make()
      .step(patch.observedUnits ? { ...f, observedUnits: patch.observedUnits } : f, plan)
      .find(a => a.type === 'train')?.kind;
  };
  assert.equal(choose({}), 'AlliedAntiNavyShipTech1');
  const tierOne = { ...dock, disabledReasons: { AlliedAntiNavyShipTech1: '需要二级盟军许可' } };
  assert.equal(choose({ producers: [factory, tierOne], economy: { ...funds, credits: 750 } }), 'AlliedAntiNavalScout');
  const localTech = {
    ...building('AlliedNavalYard', '5'),
    productionOptions: [
      {
        typeId: 'AlliedAntiNavyShipTech1',
        name: '突击驱逐舰',
        cost: 1500,
        requirements: { producerReady: true, upgrade: 'missing' as const, missingStructures: [] },
      },
      { typeId: 'AlliedAntiNavalScout', name: '海豚', cost: 750 },
    ],
  };
  const economy = { ...funds, credits: 750 };
  assert.equal(choose({ buildings: [...buildings.slice(0, -1), localTech], economy }), 'AlliedAntiNavalScout');
  assert.equal(choose({ economy }), undefined, 'save for an unlocked destroyer');
  assert.equal(choose({ enemies: [airThreat] }), 'AlliedAntiAirShip');
  const fleet = ['AlliedAntiNavyShipTech1', 'AlliedAntiNavalScout'].map((typeId, i) => ({
    typeId,
    id: String(700 + i),
    ownership: 'local' as const,
    position: origin,
    contained: false,
    health: hp,
  }));
  const observedUnits = [...frame(1).observedUnits, ...fleet];
  assert.equal(choose({ observedUnits }), 'AlliedAntiAirShip');
  assert.equal(choose({ observedUnits }, { ...calm, naval: true }), 'AlliedAntiNavyShipTech1');
  assert.equal(choose({ observedUnits, producers: [{ ...dock, queue: ['AlliedAntiAirShip'] }] }), undefined);
  assert.equal(choose({ observedUnits: observedUnits.filter(u => u.id !== '700') }), 'AlliedAntiNavyShipTech1');
  assert.equal(choose({}, { ...calm, coast: false }), undefined);
});
