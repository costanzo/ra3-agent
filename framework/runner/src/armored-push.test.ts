import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import {
  alliedProtocols,
  productionCount,
  unitActionReason,
  type Action,
  type CommandResult,
  type Snapshot,
  type Structure,
  type Unit,
  type Vehicle,
} from '@ra3-agent/sdk';
import { Economy } from '../../examples/allied-armored-push/src/economy';
import { Column } from '../../examples/allied-armored-push/src/column';
import { readFrame, sendIntent } from '../../runtime/src/adapters/bridge-adapter';
import { snapshotForBot, toIntent, validAction } from '../../runtime/src/bot/actions';
import { BotProcess } from '../../runtime/src/bot/process';
import { layout } from '../../runtime/src/bot/scenario-config';
import { Scheduler } from '../../runtime/src/bot/scheduler';
import { UnitRoleManager } from '../../runtime/src/core/managers/unit-role-manager';
import { CommandExecutor } from '../../runtime/src/core/command-executor';
import type { Feed } from '../../runtime/src/feed';

const entry = resolve('examples/allied-armored-push/dist/bot.cjs');
const { origin, terrain } = layout(
  { name: 'armor', map: 'plain', credits: 10000, income: 0, frames: 600, events: [], spawn: 1 },
  42,
);
const hp = { current: 100, max: 100 };
const costs = { barracks: 500, power_plant: 800, refinery: 2000, war_factory: 2000, airfield: 1000 };
const infantry = { peacekeeper: 200, javelin: 300, attack_dog: 200 };
const basicVehicles = { riptide: 750, ifv: 800 };
const vehicles = { ...basicVehicles, guardian: 950 };
const hasKind = <T extends object>(items: T, key: string): key is keyof T & string => Object.hasOwn(items, key);
const order: Structure[] = ['barracks', 'power_plant', 'refinery', 'war_factory', 'power_plant', 'refinery'];
const yard = { id: '10', position: origin, available: true, costs, queue: [], clearance: 'available' as const };
const camp = { id: '20', costs: infantry, queue: [], available: true };
const factory = { id: '30', costs: vehicles, queue: [], available: true };
const base = { id: '10', position: origin, ownership: 'local' as const, constructionYard: true, typeId: '0x61A093F6' };
const hostile = {
  id: '210',
  playerId: 2,
  position: { ...origin, x: origin.x + 120 },
  health: hp,
  typeId: '0xCEB7DA1F',
  targetKind: 'vehicle' as const,
};
const tank = (id: string, kind: Vehicle['kind'] = 'guardian'): Vehicle => ({
  id,
  kind,
  position: origin,
  available: true,
  directAttack: true,
  health: hp,
  stance: 'guard',
  alternateMode: kind === 'guardian' ? false : undefined,
});
const infantryman = (id: string, kind: Unit['kind']): Unit => ({
  id,
  kind,
  position: origin,
  available: true,
  directAttack: true,
  health: hp,
  stance: 'guard',
  alternateMode: false,
});
const armor = [tank('31'), tank('32'), tank('33'), tank('34', 'riptide'), tank('35', 'ifv')];
const squad = Array.from({ length: 6 }, (_, i) => infantryman(String(50 + i), i < 2 ? 'peacekeeper' : 'javelin'));
const funds = {
  complete: true,
  credits: 3500,
  remainingQueueCost: 0,
  power: { generated: 250, consumed: 175 },
  owned: { peacekeeper: 2, javelin: 4 },
  queued: { peacekeeper: 0, javelin: 0 },
};
function frame(sequence = 1, update: Partial<Snapshot> = {}): Snapshot {
  return {
    source: 'native',
    mode: 'control',
    matchId: 'armor',
    sequence,
    capturedAt: sequence * 250,
    terrain,
    roster: { self: { id: 1, unitsComplete: true }, allies: [], enemies: [{ id: 2 }] },
    capabilities: {
      canControl: true,
      canTrain: true,
      canBuild: true,
      moveTo: true,
      directAttack: true,
      directBuildingAttack: true,
    },
    structures: order.map(kind => ({ kind, position: origin })),
    constructionComplete: true,
    yards: [yard],
    buildings: [base],
    producers: [camp, factory],
    observedUnits: [],
    units: squad,
    vehicles: armor,
    enemies: [],
    economy: funds,
    ...update,
  };
}

test('bundled bot builds on 10000, upgrades once, fields the column and marches with simulated queue receipts', async t => {
  const worker = new BotProcess(entry);
  t.after(() => worker.end());
  const scheduler = new Scheduler();
  const structures: Snapshot['structures'][number][] = [];
  const units: Unit[] = [];
  const cars: Vehicle[] = [];
  const jobs = new Map<string, { kind: Unit['kind'] | Vehicle['kind']; finish: number }>();
  const purchases: string[] = [];
  let credits = 10000,
    points = 1,
    tech = 0,
    upgrades = 0,
    serial = 100;
  let results: CommandResult[] = [];
  let building: { kind: Structure; finish: number } | undefined;
  let reached = false,
    spotted = false,
    fired = false;
  const refinery = {
    ...hostile,
    id: '240',
    ownership: 'enemy' as const,
    typeId: '0x5D02B20C',
    position: terrain.landmarks!.starts[1],
    constructionYard: false,
  };
  const count = (kind: Structure) => structures.filter(b => b.kind === kind).length;
  for (let n = 1; n <= 880; n++) {
    for (const [id, job] of jobs) {
      if (n < job.finish) continue;
      const kind = job.kind,
        handle = String(serial++);
      if (kind === 'guardian' || kind === 'ifv' || kind === 'riptide') cars.push(tank(handle, kind));
      else units.push(infantryman(handle, kind));
      jobs.delete(id);
    }
    if (n % 30 === 0) credits += 250 * count('refinery');
    const unlocked = tech > 0 && n >= tech;
    const queue = (id: string) => {
      const job = jobs.get(id);
      return job ? [job.kind] : [];
    };
    const job = building;
    const clearance = unlocked ? 'unlocked' : tech ? 'researching' : 'available';
    spotted ||= units.some(u => u.kind === 'attack_dog' && u.position.x > origin.x + 690);
    const s = frame(n, {
      buildings: spotted ? [base, refinery] : [base],
      units,
      vehicles: cars,
      structures,
      protocolPoints: points,
      selectableProtocols: points ? [alliedProtocols.highTechnology] : [],
      protocols: points ? [] : [{ id: alliedProtocols.highTechnology, name: '高科技', state: 'passive' }],
      yards: [
        {
          ...yard,
          clearance,
          queue: job
            ? [{ kind: job.kind, ready: n >= job.finish }]
            : tech && !unlocked
              ? [{ kind: null, ready: false }]
              : [],
        },
      ],
      producers: [
        ...(count('barracks') ? [{ ...camp, queue: queue('20') }] : []),
        ...(count('war_factory')
          ? [{ ...factory, queue: queue('30'), costs: unlocked ? vehicles : basicVehicles }]
          : []),
      ],
      economy: {
        ...funds,
        credits,
        power: {
          generated: 50 + 100 * count('power_plant'),
          consumed: 25 * count('barracks') + 50 * (count('refinery') + count('war_factory')),
        },
        owned: {
          peacekeeper: units.filter(u => u.kind === 'peacekeeper').length,
          javelin: units.filter(u => u.kind === 'javelin').length,
        },
        queued: {
          peacekeeper: Number(queue('20').includes('peacekeeper')),
          javelin: Number(queue('20').includes('javelin')),
        },
      },
    });
    const { actions } = await worker.step({ snapshot: s, results });
    for (const a of actions) assert.ok(validAction(a));
    const chosen = scheduler
      .choose(
        actions,
        actions.map((_, i) => n + '-' + i),
        [],
        s.capturedAt,
      )
      .find(c => c.selected);
    results = [];
    if (!chosen) continue;
    const { action: a, id } = chosen;
    results = [{ id, action: a, status: 'confirmed', sequence: n }];
    switch (a.type) {
      case 'build':
        assert.ok(!building && (!tech || unlocked));
        assert.equal(a.kind, order[structures.length]);
        assert.ok(hasKind(costs, a.kind));
        credits -= costs[a.kind];
        building = { kind: a.kind, finish: n + (costs[a.kind] === 2000 ? 80 : 40) };
        break;
      case 'place':
        assert.ok(job && n >= job.finish && job.kind === a.kind);
        structures.push({ kind: a.kind, position: a.position });
        building = undefined;
        break;
      case 'select_protocol':
        assert.equal(a.protocolId, alliedProtocols.highTechnology);
        assert.equal(points--, 1);
        break;
      case 'upgrade_clearance':
        assert.equal(count('refinery'), 2);
        assert.equal(a.buildingId, '10');
        assert.ok(cars.some(c => c.kind === 'riptide'));
        assert.equal(upgrades++, 0);
        tech = n + 60;
        credits -= 1500;
        break;
      case 'train':
        assert.ok(hasKind(infantry, a.kind) || hasKind(vehicles, a.kind));
        assert.ok(a.kind !== 'guardian' || unlocked);
        assert.ok(!jobs.has(a.buildingId));
        assert.equal(a.buildingId, a.kind in vehicles ? '30' : '20');
        purchases.push(a.kind);
        credits -= { ...infantry, ...vehicles }[a.kind];
        jobs.set(a.buildingId, { kind: a.kind, finish: n + (a.kind in vehicles ? 36 : 12) });
        break;
      case 'attack':
        assert.equal(unitActionReason(s, a), undefined);
        assert.equal(a.targetId, '240');
        if (cars.some(u => u.id === a.unitId && u.kind === 'guardian')) fired = true;
        break;
      case 'set_mode':
        Object.assign([...cars, ...units].find(u => u.id === a.unitId)!, { alternateMode: a.alternate });
        break;
      case 'move':
      case 'hold_ground':
      case 'set_stance': {
        assert.equal(unitActionReason(s, a), undefined);
        const unit = [...units, ...cars].find(u => u.id === a.unitId)!;
        if (a.type === 'move') {
          assert.ok(a.target);
          Object.assign(unit, { position: a.target });
          if (unit.kind === 'guardian' && a.target.x > origin.x + 690) reached = true;
        } else Object.assign(unit, { stance: a.type === 'hold_ground' ? 'hold_ground' : a.stance });
        break;
      }
      default:
        assert.fail('unexpected order ' + a.type);
    }
    assert.ok(credits >= 0);
    if (reached && fired) break;
  }
  assert.deepEqual(
    structures.map(x => x.kind),
    order,
  );
  assert.equal(points, 0);
  assert.equal(upgrades, 1);
  assert.equal(purchases.filter(k => k === 'attack_dog').length, 1);
  assert.equal(
    purchases.find(k => k in vehicles),
    'riptide',
  );
  assert.ok(cars.filter(c => c.kind === 'guardian').length >= 3);
  assert.ok(cars.some(c => c.kind === 'ifv'));
  assert.ok(reached, 'the tank column never advanced past its rally line');
  assert.ok(fired, 'the column never targeted the scouted refinery');
});

test('one Guardian paints the shared threat, the other guns fire, IFV covers the sky and manual units stay untouched', () => {
  const column = new Column(() => {});
  const airborne = { ...hostile, id: '211', typeId: '0xC3986ED4', airborne: true };
  const s = frame(1, { enemies: [airborne, hostile], manualUnits: ['32', '50'] });
  const orders = column.step(s, false);
  const modes = orders.filter(a => a.type === 'set_mode');
  assert.equal(modes.length, 1);
  assert.equal(modes[0].unitId, '31');
  assert.ok(modes[0].alternate);
  assert.ok(!orders.some(a => 'unitId' in a && ['32', '50'].includes(a.unitId)));
  assert.deepEqual(
    orders
      .filter(a => a.type === 'attack' && ['33', '35', '52'].includes(a.unitId))
      .map(a => 'targetId' in a && a.targetId),
    ['210', '211', '210'],
  );
  const marked = [{ ...armor[0], alternateMode: true }, ...armor.slice(1)];
  const next = column.step({ ...s, sequence: 2, vehicles: marked }, false);
  const shot = next.find(a => a.type === 'attack' && a.unitId === '31');
  assert.ok(shot?.type === 'attack' && shot.targetId === '210');
  column.feedback({ action: shot, id: 'shot', status: 'submitted' });
  assert.ok(!column.step({ ...s, sequence: 3, vehicles: marked }, false).some(a => 'unitId' in a && a.unitId === '31'));
  assert.ok(
    column
      .step(frame(4, { vehicles: marked }), false)
      .some(a => a.type === 'set_mode' && a.unitId === '31' && !a.alternate),
  );
});

test('a rear Guardian switches at beam range and marks the gunner’s target even with a higher-ranked contact', () => {
  const column = new Column(() => {});
  const rear = { ...tank('32'), position: { ...origin, x: hostile.position.x - 300 } };
  // Only the beam reaches this wounded tank. Neither cannon can support that choice.
  const wounded = {
    ...hostile,
    id: '211',
    health: { ...hp, current: 1 },
    position: { ...rear.position, y: rear.position.y + 170 },
  };
  const step = (n: number, alternateMode: boolean) =>
    column.step(
      frame(n, {
        units: [],
        vehicles: [tank('31'), { ...rear, alternateMode }],
        enemies: [wounded, hostile],
      }),
      false,
    );
  const first = step(1, false);
  assert.ok(first.some(a => a.type === 'set_mode' && a.unitId === '32' && a.alternate));
  assert.ok(first.some(a => a.type === 'attack' && a.unitId === '31' && a.targetId === '210'));
  assert.deepEqual(
    step(2, true).flatMap(a => (a.type === 'attack' ? [[a.unitId, a.targetId]] : [])),
    [
      ['31', '210'],
      ['32', '210'],
    ],
  );
});

test('Guardian designation requires both a real cannon shot and an in-range beam at the observed rank', () => {
  for (const veterancy of [0, 2, 3] as const) {
    const gun = veterancy === 3 ? 187.5 : 150;
    const beam = veterancy === 3 ? 375 : 300;
    const at = (id: string, distance: number) => ({
      ...tank(id),
      veterancy,
      position: { ...origin, x: hostile.position.x - distance },
    });
    const step = (front: number, rear: number) =>
      new Column(() => {}).step(
        frame(1, { units: [], vehicles: [at('31', front), at('32', rear)], enemies: [hostile] }),
        false,
      );
    assert.ok(step(gun, beam).some(a => a.type === 'set_mode' && a.unitId === '32' && a.alternate));
    for (const orders of [step(gun + 0.25, beam), step(gun, beam + 0.25)]) {
      assert.ok(!orders.some(a => a.type === 'set_mode'));
    }
  }
});

test('Javelins preview the lock-on band before switching and release the lock inside its minimum range', () => {
  for (const veterancy of [0, 3] as const) {
    const max = veterancy === 3 ? 312.5 : 250;
    const step = (distance: number, alternateMode = false) => {
      const target = {
        ...base,
        ownership: 'enemy' as const,
        id: '240',
        playerId: 2,
        health: hp,
        position: { ...origin, x: origin.x + distance },
      };
      const units = [{ ...infantryman('51', 'javelin'), veterancy, alternateMode }];
      return new Column(() => {}).step(frame(1, { units, vehicles: [], buildings: [base, target] }), false);
    };
    for (const distance of [50, max]) {
      assert.ok(step(distance).some(a => a.type === 'set_mode' && a.alternate));
      assert.ok(step(distance, true).some(a => a.type === 'attack' && a.targetId === '240'));
    }
    assert.ok(!step(max + 0.25).some(a => a.type === 'set_mode'));
    assert.ok(step(49).some(a => a.type === 'attack' && a.targetId === '240'));
    assert.ok(step(49, true).some(a => a.type === 'set_mode' && !a.alternate));
  }
});

test('low-health tanks leave the line until recovery and never count towards the first push', () => {
  const column = new Column(() => {});
  for (const [i, current] of [34, 60, 84, 85].entries()) {
    const damaged = { ...tank('31'), health: { ...hp, current }, position: { ...origin, x: origin.x + 750 } };
    const s = frame(i + 1, { vehicles: [damaged, ...armor.slice(1)] });
    const orders = column.step(s, false);
    const service = orders.find(a => a.type === 'move' && a.unitId === '31' && a.task?.id === 'service');
    if (current < 85) assert.ok(service?.type === 'move' && service.target!.x < origin.x + 180);
    else assert.equal(service, undefined);
  }
});

test('tactical production protects the license, handles power loss, air raids, infantry and armor', () => {
  const choose = (s: Snapshot) => new Economy(() => {}).step(s);
  const locked = { ...factory, costs: basicVehicles };
  const s = frame(1, { vehicles: [tank('35', 'riptide')], producers: [camp, locked] });
  assert.equal(choose({ ...s, economy: { ...funds, credits: 1599, remainingQueueCost: 100 } }).length, 0);
  assert.equal(
    choose({ ...s, economy: { ...funds, credits: 1600, remainingQueueCost: 100 } })[0].type,
    'upgrade_clearance',
  );
  assert.equal(choose({ ...s, economy: { ...funds, complete: false } }).length, 0);
  assert.ok(
    choose({ ...s, economy: { ...funds, power: { generated: 150, consumed: 175 } } }).some(
      a => a.type === 'build' && a.kind === 'power_plant',
    ),
  );
  const request = (enemies: Snapshot['enemies']) =>
    choose(frame(1, { enemies, vehicles: [tank('35', 'riptide')] })).find(a => a.type === 'train')?.kind;
  assert.equal(request([{ ...hostile, typeId: '0xC3986ED4', airborne: true }]), 'ifv');
  assert.equal(
    request(
      Array.from({ length: 4 }, (_, i) => ({
        ...hostile,
        id: String(10 + i),
        typeId: '0x0FB02C55',
        targetKind: 'infantry',
      })),
    ),
    'riptide',
  );
  assert.equal(request([hostile]), 'guardian');
});

test('unconfirmed upgrade cannot be charged twice or trap the army waiting for tanks', () => {
  const base = new Economy(() => {});
  const s = frame(1, {
    vehicles: [tank('34', 'riptide')],
    producers: [camp, { ...factory, costs: basicVehicles }],
  });
  const buy = base.step(s).find(a => a.type === 'upgrade_clearance')!;
  assert.ok(buy);
  base.feedback({ action: buy, id: 'upgrade', status: 'unknown' });
  const second = base.step({ ...s, sequence: 2, capturedAt: 37000 });
  assert.ok(base.lightPush);
  assert.ok(!second.some(a => a.type === 'upgrade_clearance'));
  assert.ok(second.some(a => a.type === 'train' && a.kind === 'ifv'));
  assert.ok(
    base
      .step(frame(3, { vehicles: s.vehicles, capturedAt: 40000 }))
      .some(a => a.type === 'train' && a.kind === 'guardian'),
  );
  assert.equal(base.lightPush, false);
});

test('a draining factory gets a sample to publish the new unit and the next Guardian keeps its budget', () => {
  const base = new Economy(() => {});
  const vehicles = [tank('34', 'riptide'), tank('35', 'ifv'), tank('31'), tank('32')];
  const s = frame(1, { vehicles });
  const order = (state: Snapshot) => base.step(state).find(a => a.type === 'train');
  order({ ...s, producers: [camp, { ...factory, queue: ['guardian'] }] });
  assert.equal(order({ ...s, sequence: 2 }), undefined);
  assert.equal(order({ ...s, sequence: 3, economy: { ...funds, credits: 949 } }), undefined);
  const replacement = order({ ...s, sequence: 4, economy: { ...funds, credits: 950 } });
  assert.equal(replacement?.kind, 'guardian');
  base.feedback({ id: 'replacement', action: replacement!, status: 'rejected' });
  assert.equal(order({ ...s, sequence: 5 })?.kind, 'peacekeeper');
  assert.equal(order({ ...s, sequence: 6, producers: [camp, { ...factory, id: 'rebuilt' }] })?.kind, 'guardian');
});

test('an unusable second ore site allows a single-mine upgrade, and lost factories are rebuilt', () => {
  const base = new Economy(() => {});
  const s = frame(1, {
    terrain: { ...terrain, landmarks: { ...terrain.landmarks!, oreNodes: [] } },
    vehicles: [tank('34', 'riptide')],
    structures: frame().structures.slice(0, -1),
    producers: [camp, { ...factory, costs: basicVehicles }],
  });
  assert.ok(!base.step(s).some(a => a.type === 'upgrade_clearance'));
  assert.ok(
    !base.step({ ...s, sequence: 2, capturedAt: s.capturedAt + 11999 }).some(a => a.type === 'upgrade_clearance'),
  );
  const upgrade = base
    .step({ ...s, sequence: 3, capturedAt: s.capturedAt + 12000 })
    .find(a => a.type === 'upgrade_clearance');
  assert.ok(upgrade);
  base.feedback({ action: upgrade, id: 'denied', status: 'rejected' });
  const after = base.step({ ...s, sequence: 4, capturedAt: s.capturedAt + 48000 });
  assert.ok(base.lightPush && !after.some(a => a.type === 'upgrade_clearance'));
  const reduced = frame(5, { producers: [camp], structures: frame().structures.filter(b => b.kind !== 'war_factory') });
  assert.ok(base.step(reduced).some(a => a.type === 'build' && a.kind === 'war_factory'));
});

test('the column assembles locally and regroups when the missile screen is lost', () => {
  const phases: string[] = [];
  const column = new Column(line => phases.push(line));
  const split = [{ ...armor[0], position: { ...origin, x: origin.x + 910 } }, ...armor.slice(1)];
  column.step(frame(1, { vehicles: split }), false);
  assert.equal(phases.at(-1), '外围集结');
  column.step(frame(2), false);
  assert.equal(phases.at(-1), '装甲推进');
  column.step(frame(3, { units: squad.slice(0, 3) }), false);
  assert.equal(phases.at(-1), '外围集结');
  const light = [tank('34', 'riptide'), tank('35', 'ifv'), tank('36', 'riptide'), tank('37', 'riptide')];
  const units = [...squad, infantryman('57', 'javelin')];
  const orders = column.step(frame(4, { units, vehicles: light }), true);
  assert.equal(phases.at(-1), '装甲推进');
  const destinations = orders.flatMap(a =>
    a.type === 'move' && ['34', '36', '37'].includes(a.unitId) ? [JSON.stringify(a.target)] : [],
  );
  assert.equal(new Set(destinations).size, 3);
});

test('a withdrawn or manually controlled designator never triggers a second beam', () => {
  const column = new Column(() => {});
  const active = { ...armor[0], alternateMode: true };
  const step = (unit: Vehicle, manualUnits: string[] = []) =>
    column.step(
      frame(1, {
        vehicles: [unit, ...armor.slice(1)],
        manualUnits,
        enemies: [hostile],
      }),
      false,
    );
  for (const orders of [
    step({ ...active, available: false }),
    step(active, ['31']),
    step({ ...active, health: { current: 10, max: 100 } }),
  ]) {
    assert.ok(!orders.some(a => a.type === 'set_mode' && a.alternate));
    assert.ok(orders.some(a => a.type === 'attack' && a.unitId === '32'));
  }
});

type Native = Extract<Feed, { connection: 'connected' }>;
function native(): Native {
  const common = {
    name: 'unit',
    position: origin,
    health: hp,
    nativeControl: { directAttack: true, stance: 'guard' as const, abilities: [] },
  };
  const units = [
    {
      ...common,
      nativeId: 31,
      typeId: '0x07B91527',
      nativeControl: { ...common.nativeControl, mode: { alternate: false, nextLabel: '目标指示器' } },
    },
    { ...common, nativeId: 32, typeId: '0x1C331EB6' },
    { ...common, nativeId: 33, typeId: '0x4068B3D7' },
    { ...common, nativeId: 34, typeId: '0xBB06395A', weaponMode: '导弹' },
    { ...common, nativeId: 35, typeId: '0xBB06395A', weaponMode: '维修' },
    { ...common, nativeId: 36, typeId: '0x2A196E71' },
    { ...common, nativeId: 37, typeId: '0x07B91527', health: { ...hp, current: 0 } },
    { ...common, nativeId: 38, typeId: '0x07B91527', containment: 'transported' as const },
  ];
  return {
    connection: 'connected',
    sound: null,
    snapshotReason: null,
    status: {
      gamePhase: 'in_match',
      matchId: 'armor',
      snapshotState: 'fresh',
      source: 'native',
      buildSupport: 'supported',
      gameBuild: null,
    },
    snapshot: {
      sequence: 1,
      matchId: 'armor',
      capturedAt: new Date(1000).toISOString(),
      freshness: 'fresh',
      player: { id: 1, faction: 'allies', credits: 2500 },
      unitCount: units.length,
      units,
      buildingCount: 2,
      buildings: [
        {
          name: 'yard',
          typeId: '0x61A093F6',
          instanceId: '10',
          position: origin,
          production: [],
          health: hp,
          trainable: [{ typeId: '0x8209C058', name: 'factory', cost: 2000, structure: true }],
          nativeControl: { canSell: true, clearance: 'available' },
        },
        {
          name: 'factory',
          typeId: '0x8209C058',
          instanceId: '30',
          position: origin,
          production: [],
          health: hp,
          trainable: [
            { typeId: '0x4068B3D7', name: 'ACV', cost: 750 },
            { typeId: '0xBB06395A', name: 'IFV', cost: basicVehicles.ifv },
            { typeId: '0x07B91527', name: 'Guardian', cost: 950, disabledReason: '需要二级盟军许可' },
          ],
        },
      ],
      enemies: [
        {
          playerId: 2,
          unitCount: 1,
          units: [
            {
              name: 'tank',
              typeId: hostile.typeId,
              position: hostile.position,
              health: hp,
              observationId: '210',
              targetId: 210,
              targetKind: 'vehicle',
              localVisibility: 'visible',
            },
          ],
        },
      ],
    },
  };
}

function capture(feed: Native) {
  const frame = readFrame(feed, 1000, true);
  assert.ok(frame.world);
  const ready = { ...frame, world: { ...frame.world, terrain } };
  const roles = new UnitRoleManager(() => []);
  const units = roles.forTask('external-bot', ready.world);
  const read = () => snapshotForBot({ frame: ready, mode: 'control', units }, new Set(), new Set());
  return { ready, roles, read };
}

test('native vehicles use dedicated handles and current production unlocks at every boundary', async () => {
  const feed = native(),
    { ready, roles, read } = capture(feed);
  const s = read();
  assert.deepEqual(s.units, []);
  assert.deepEqual(
    s.vehicles?.map(u => u.kind),
    ['guardian', 'riptide', 'riptide', 'ifv'],
  );
  assert.equal(productionCount(s, 'riptide').owned, 2);
  assert.deepEqual(s.producers[0].costs, basicVehicles);
  assert.equal(s.yards[0].clearance, 'available');
  const train = { type: 'train', buildingId: '30', kind: 'guardian' } as const;
  assert.equal(toIntent(train, s, ready, 'test'), undefined);
  assert.equal(validAction({ ...train, kind: 'tank' } as unknown as Action), false);
  const attack = { type: 'attack', unitId: '31', playerId: 2, targetId: '210' } as const;
  const actions: Action[] = [
    attack,
    { type: 'move', unitId: '32', target: hostile.position },
    { type: 'set_mode', unitId: '31', alternate: true },
    { ...train, kind: 'ifv' },
    { type: 'upgrade_clearance', buildingId: '10' },
  ];
  const sent: unknown[] = [];
  for (const action of actions) {
    const intent = toIntent(action, s, ready, 'test');
    assert.ok(intent);
    const outcome = await sendIntent(
      {
        feed,
        orderUnit: async () => assert.fail('no demo orders'),
        orderNativeUnit: async request => {
          sent.push(request);
          return { ok: true };
        },
        orderProduction: async request => {
          sent.push(request);
          return { ok: true, receipt: { sequence: 2 } };
        },
      },
      intent,
      1000,
      true,
    );
    assert.equal(outcome.kind, 'submitted');
  }
  assert.deepEqual(sent, [
    { matchId: 'armor', unitId: 31, action: { type: 'attack', playerId: 2, targetId: 210, targetType: 'unit' } },
    { matchId: 'armor', unitMove: { unitId: 32, target: { x: hostile.position.x, y: hostile.position.y } } },
    { matchId: 'armor', unitId: 31, action: { type: 'set_mode', alternate: true } },
    { matchId: 'armor', buildingId: '30', action: { type: 'train', typeId: '0xBB06395A' } },
    { matchId: 'armor', buildingId: '10', action: { type: 'upgrade_clearance' } },
  ]);
  roles.takeOver('31');
  assert.equal(unitActionReason(read(), attack), 'unit_unavailable');
  const air = {
    ...hostile,
    id: '210',
    typeId: '0xC3986ED4',
    airborne: true,
    position: { ...origin, x: origin.x + 280 },
  };
  assert.equal(unitActionReason({ ...s, enemies: [air] }, attack), 'target_incompatible');
  assert.equal(unitActionReason({ ...s, enemies: [air] }, { ...attack, unitId: '34' }), undefined);
  assert.equal(
    unitActionReason({ ...s, enemies: [{ ...air, airborne: false }] }, { ...attack, unitId: '34' }),
    'target_out_of_range',
  );
  const old = feed.snapshot!;
  const buildings = old.buildings!;
  feed.snapshot = {
    ...old,
    sequence: 2,
    buildings: [
      { ...buildings[0], nativeControl: { canSell: true, clearance: 'unlocked' } },
      { ...buildings[1], trainable: buildings[1].trainable!.map(option => ({ ...option, disabledReason: undefined })) },
    ],
  };
  const after = capture(feed);
  assert.equal(toIntent(actions[4], s, after.ready, 'test'), undefined);
  assert.ok(toIntent(train, after.read(), after.ready, 'test'));
  assert.equal(toIntent(train, after.read(), ready, 'test'), undefined);
  assert.equal(readFrame(feed, 5000, true).world, null);
});

test('research is reserved once, confirmed by the observed queue and never consumes the normal production lane after timeout', async () => {
  for (const timeout of [false, true]) {
    const feed = native(),
      first = capture(feed),
      s = first.read();
    const action = { type: 'upgrade_clearance', buildingId: '10' } as const;
    assert.equal(toIntent(action, { ...s, economy: { ...s.economy, credits: 1499 } }, first.ready, 'test'), undefined);
    const intent = toIntent(action, s, first.ready, 'test');
    assert.ok(intent);
    let now = 1000,
      world = first.ready.world;
    const executor = new CommandExecutor(
      async () => ({ kind: 'submitted' }),
      () => world,
      () => {},
      () => {},
      () => now,
    );
    assert.ok(executor.dispatch('external-bot', intent, first.ready));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(executor.pendingProduction(world)?.cost, 1500);
    const old = feed.snapshot!,
      buildings = old.buildings!;
    feed.snapshot = {
      ...old,
      sequence: 2,
      buildings: [
        { ...buildings[0], nativeControl: { canSell: true, clearance: timeout ? 'available' : 'researching' } },
        buildings[1],
      ],
    };
    const next = capture(feed);
    world = next.ready.world;
    if (timeout) now += 5000;
    executor.reconcile();
    assert.equal(executor.productionBusy, false);
    assert.equal(executor.externalReservations().has('clearance'), timeout);
    assert.equal(executor.externalReservations().has('production'), false);
    assert.equal(next.read().economy.remainingQueueCost, timeout ? 0 : 1500);
    assert.equal(executor.available('external-bot', { ...intent, sequence: 2 }, next.ready), false);
    if (!timeout) assert.equal(toIntent(action, s, next.ready, 'test'), undefined);
  }
});

test('airborne targets, disabled attacks and closed movement channels cannot accidentally switch the painter on', () => {
  const column = new Column(() => {});
  const hidden = { ...hostile, targetable: false };
  const air = { ...hostile, airborne: true, typeId: '0xC3986ED4' };
  for (const target of [hidden, air]) {
    const actions = column.step(frame(2, { enemies: [target] }), false);
    assert.ok(
      !actions.some(a => a.type === 'set_mode' || (a.type === 'attack' && ['31', '32', '33', '34'].includes(a.unitId))),
    );
  }
  assert.ok(
    !column.step(
      frame(3, { capabilities: { canBuild: false, canControl: false, canTrain: false }, enemies: [hostile] }),
      false,
    ).length,
  );
});

test('when the enemy goes offshore only amphibious vehicles receive water destinations', () => {
  const column = new Column(() => {});
  const coast = layout(
    { name: 'armor', map: 'coast', credits: 10000, income: 0, frames: 600, events: [], spawn: 1 },
    42,
  ).terrain;
  const offshore = {
    ...base,
    id: '280',
    ownership: 'enemy' as const,
    position: { ...origin, x: 2250 },
    typeId: '0x5D02B20C',
    constructionYard: false,
    health: hp,
    playerId: 2,
  };
  const actions = column.step(frame(1, { terrain: coast, buildings: [base, offshore] }), false);
  const crossing = actions.filter(a => a.type === 'move' && a.target && a.target.x > 1960);
  assert.ok(crossing.length && crossing.every(a => 'unitId' in a && a.unitId === '34'));
});
