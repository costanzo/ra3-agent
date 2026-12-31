import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gameObject, type Aircraft, type Snapshot } from '@ra3-agent/sdk';
import { Air, type Support } from '../../examples/allied-joint-offensive/src/air';
import { battleSnapshot } from './fixtures';

const home = { x: 1390, y: 1588, z: 210 };
const front = { x: 3090, y: 1590 };
const flank = { x: 4320, y: 1410 };
const support: Support = { home, front, flank, preferFlank: true, defending: false, naval: false };
const health = { current: 350, max: 350 };
const plane: Aircraft = {
  id: '40',
  kind: 'vindicator',
  health,
  position: home,
  available: true,
  directAttack: true,
  canReturn: true,
};
const mine = {
  ownership: 'enemy',
  id: '301',
  playerId: 2,
  health,
  constructionYard: false,
  typeId: '0x5D02B20C',
  position: { x: 4029, y: 1762 },
} as const;
const tank = { id: '201', playerId: 2, typeId: '0xCEB7DA1F', targetKind: 'vehicle', health, position: front } as const;
const createAir = () => new Air(() => {});

function frame(capturedAt: number, patch: Partial<Snapshot> = {}): Snapshot {
  return battleSnapshot({
    source: 'native',
    mode: 'control',
    matchId: 'joint',
    sequence: capturedAt,
    capturedAt,
    capabilities: { canBuild: true, canTrain: true, canControl: true, directAttack: true, directBuildingAttack: true },
    roster: { self: { id: 1, unitsComplete: true }, enemies: [{ id: 2 }], allies: [] },
    units: [],
    aircraft: [plane],
    buildings: [mine],
    enemies: [],
    yards: [],
    producers: [],
    structures: [{ kind: 'airfield', position: home }],
    economy: { complete: true, credits: 1600, remainingQueueCost: 0 },
    ...patch,
  });
}

test('joint bombers cover the active squad, divert to returning armor and prioritize home defense', () => {
  const air = createAir();
  const target = (now: number, enemies: Snapshot['enemies'], plan = support) => {
    const [a] = air.step(frame(now, { enemies }), plan);
    assert.ok(a.type === 'attack');
    return a.targetId;
  };
  assert.equal(target(1, [tank], { ...support, preferFlank: false }), tank.id);
  assert.equal(target(2, [tank]), mine.id);
  const reinforcement = { ...tank, id: '202', position: flank };
  assert.equal(target(3, [tank, reinforcement]), reinforcement.id);
  assert.equal(target(4, [reinforcement, { ...tank, position: home }]), tank.id);
  assert.deepEqual(air.step(frame(5, { manualUnits: [plane.id] }), support), []);
});

test('joint bomber can protect a barracks from Tankbusters and aborts when the target vanishes', () => {
  const air = createAir();
  const defence = { ...support, defending: true };
  const barracks = { kind: 'barracks' as const, position: { x: 1610, y: 1674, z: 210 } };
  const enemy = {
    id: '555',
    playerId: 2,
    typeId: '0x7D0549DD',
    targetKind: 'infantry' as const,
    health: { current: 98, max: 100 },
    position: { x: 1809, y: 2017 },
  };
  const structures = [...frame(0).structures, barracks];
  const atBase = (now: number, enemies: Snapshot['enemies'], aircraft: Aircraft[] = [plane]) =>
    air.step(frame(now, { enemies, aircraft, structures }), defence);
  assert.deepEqual(atBase(1, [{ ...enemy, targetable: false }]), []);
  assert.deepEqual(atBase(2, [{ ...enemy, airborne: true }]), []);
  assert.deepEqual(atBase(3, [{ ...enemy, typeId: '0x0FB02C55' }]), []);
  const [sortie] = atBase(4, [enemy]);
  assert.ok(sortie.type === 'attack' && sortie.targetId === enemy.id && sortie.task?.priority === 97);
  air.feedback({ action: sortie, id: 'test', status: 'submitted' });
  const inFlight = [{ ...plane, position: { ...home, z: 400 } }];
  assert.deepEqual(atBase(1000, [enemy], inFlight), []);
  assert.equal(atBase(1200, [], inFlight)[0]?.type, 'return_to_base');
});

test('flank bombers can reach a visible miner from offshore but still respect anti-air fire', () => {
  const air = createAir();
  const plan = { ...support, flank: { x: 4420, y: 1170 } };
  const miner = { ...tank, id: '256', typeId: '0x92CDE50F', position: { x: 4128, y: 1664 } };
  const [a] = air.step(frame(1, { enemies: [miner] }), plan);
  assert.ok(a.type === 'attack' && a.targetId === miner.id);
  const flak = { ...mine, typeId: '0x89AE48EA', id: '302', position: miner.position };
  assert.deepEqual(air.step(frame(2, { buildings: [flak], enemies: [miner] }), plan), []);
});

test('joint strike checks current offshore visibility, interception, feedback and actual pass damage', () => {
  const air = createAir();
  const sea = { ...support, preferFlank: false, naval: true, front: home };
  const offshore = { ...mine, position: { x: 2650, y: 850 } };
  const dock = { ...offshore, id: '302', typeId: '0x263DA9AF' };
  const terrain = {
    name: 'map_mp_2_rao1',
    width: 5300,
    height: 3800,
    step: 100,
    columns: 54,
    rows: 39,
    waterHeight: 200,
    elevations: Array.from({ length: 54 * 39 }, (_, i) => (i < 54 * 10 ? 180 : 210)),
  };
  const atSea = { terrain, buildings: [dock, offshore] };
  const [a] = air.step(frame(1, atSea), sea);
  assert.ok(a.type === 'attack' && a.targetId === offshore.id);
  air.feedback({ action: a, id: 'a', status: 'unknown' });
  assert.deepEqual(air.step(frame(12000, atSea), sea), []);
  assert.equal(air.blocked, true);
  const aircraft = [{ ...plane, position: { ...offshore.position, z: 450 } }];
  air.step(frame(12500, { ...atSea, aircraft }), sea);
  assert.equal(air.success, false);
  air.step(frame(12750, { terrain, aircraft, buildings: [{ ...offshore, health: { ...health, current: 120 } }] }), sea);
  assert.equal(air.success, true);
  const flak = { ...tank, typeId: '0x522BCB61', position: offshore.position };
  const [recall] = air.step(frame(13000, { ...atSea, aircraft, enemies: [flak] }), sea);
  assert.equal(recall.type, 'return_to_base');
  air.feedback({ action: recall, id: 'return', status: 'unknown' });
  const fresh = { ...atSea, aircraft: [{ ...plane, id: '41' }] };
  assert.deepEqual(air.step(frame(19000, fresh), sea), []);
  assert.deepEqual(air.step(frame(20000, { ...fresh, buildings: [] }), sea), []);
  const [next] = air.step(frame(21000, { ...fresh, buildings: [dock] }), sea);
  assert.ok(next.type === 'attack' && next.targetId === dock.id);
  air.feedback({ action: a, id: 'late', status: 'submitted' });
  const fog = { terrain, aircraft, buildings: [] };
  assert.deepEqual(air.step(frame(26000, fog), sea), []);
  assert.deepEqual(air.step(frame(27000, fog), sea), []);
});

test('joint wing remembers a fixed flak site for thirty seconds but never attacks an unseen mobile contact', () => {
  const air = createAir();
  const flak = { ...mine, typeId: '0x89AE48EA', id: '302', position: front };
  assert.deepEqual(air.step(frame(0, { buildings: [flak, mine] }), support), []);
  assert.deepEqual(air.step(frame(29999), support), []);
  const [sortie] = air.step(frame(30000, { enemies: [tank] }), { ...support, preferFlank: false });
  assert.ok(sortie.type === 'attack' && sortie.targetId === tank.id);
  air.feedback({ action: sortie, status: 'submitted', id: '1' });
  const aircraft = [{ ...plane, position: { ...home, z: 400 } }];
  const [recall] = air.step(frame(31000, { aircraft }), support);
  assert.equal(recall.type, 'return_to_base');
});

test('joint Apollo uses its control handle, stops pursuit on loss of vision and respects manual takeover', () => {
  const air = createAir();
  const def = gameObject('AlliedFighterAircraft')!;
  const actor = {
    id: '45',
    typeId: def.id,
    health,
    position: home,
    directAttack: true,
    available: true,
    abilities: def.abilities!,
  };
  const enemy = { ...tank, typeId: '0xC3986ED4', position: home, airborne: true };
  const intercept = (now: number, patch: Partial<Snapshot> = {}) => {
    const s = frame(now, { actors: [actor], enemies: [enemy], ...patch });
    return air.step(
      {
        ...s,
        observedUnits: [
          ...s.observedUnits,
          { ...actor, id: '145', controlId: actor.id, ownership: 'local', contained: false },
        ],
      },
      support,
    );
  };
  assert.deepEqual(intercept(1, { manualUnits: [actor.id] }), []);
  const [a] = intercept(2);
  assert.ok(a.type === 'attack' && a.unitId === actor.id && a.targetId === enemy.id);
  air.feedback({ action: a, id: 'a', status: 'submitted' });
  assert.deepEqual(intercept(3), []);
  const [recall] = intercept(4, { enemies: [] });
  assert.ok(recall.type === 'use_ability' && recall.abilityId === 'return');
  air.step(frame(5, { roster: undefined, aircraft: [] }), support);
  assert.equal(air.losses, 0);
  air.step(frame(6, { aircraft: [] }), support);
  assert.equal(air.losses, 2);
});
