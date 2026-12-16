import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { BotProcess } from '../../../packages/runtime/src/bot/process';
import { ActionManager, AlliedEconomy, budget, createWorld, ProductionManager, ProductionPlan, productionCount,
  type Snapshot } from '@ra3-agent/sdk';
import { CommandExecutor } from '../../../packages/runtime/src/core/command-executor';
import type { ReadyFrame } from '../../../packages/runtime/src/core/contracts';

const totals = { peacekeeper: 0, javelin: 0 };
const cash = { complete: true, credits: 1000, owned: totals, queued: totals, remainingQueueCost: 0 };
const producer = { id: 'east', available: true, costs: { peacekeeper: 200, javelin: 300 }, queue: [] };
const input: Snapshot = { matchId: 'm', sequence: 1, mode: 'control', capturedAt: 100,
  capabilities: { canTrain: true, canBuild: true, canControl: false },
  units: [], observedUnits: [], buildings: [], enemies: [], structures: [], constructionComplete: true,
  producers: [producer], yards: [], economy: cash };

test('committed costs move from pending to queue once, even before the HTTP receipt', () => {
  const executor = new CommandExecutor(() => new Promise(() => {}), () => null, () => {}, () => {}, () => 0);
  const frame: ReadyFrame = { canBuild: false, canTrain: true, canControl: false, matchId: 'm', world: {
    matchId: 'm', sequence: 1, capturedAt: 100, soldiers: new Map(), visibleEnemies: [], production: {
      ...cash, infantry: totals, producers: new Map([['east', { id: 'east', options: new Map([['peacekeeper',200]]), queue: [] }]]),
    },
  } };
  assert.ok(executor.dispatch('external-bot', { matchId: 'm', sequence: 1, buildingId: 'east',
    action: { type: 'train', kind: 'peacekeeper' } }, frame));
  const economy = { ...cash, inFlight: executor.pendingProduction(frame.world) };
  assert.equal(budget(economy).available, 800);
  assert.equal(productionCount({ ...input, economy }, 'peacekeeper').submitted, 1);
  const observed = { ...frame.world, production: { ...frame.world.production!, credits: 950, remainingQueueCost: 150,
    producers: new Map([['east', { id: 'east', options: new Map(), queue: ['peacekeeper' as const] }]]) } };
  assert.equal(executor.pendingProduction(observed), undefined);
  assert.equal(budget(observed.production).available, 800);
  executor.reset();
  assert.equal(executor.pendingProduction(frame.world), undefined);
});

test('training and construction share reservations and incomplete data never implies available funds', () => {
  const actions = new ActionManager().add('build', { onStep() {} }).add('train', { onStep() {} }, { reserveCredits: 50 });
  actions.reserve('build', 500).reserve('train', 100);
  assert.equal(actions.budget(input, 'train').available, 450);
  assert.equal(actions.budget(input, 'build').available, 900);
  actions.cancel('build');
  assert.equal(actions.budget(input, 'train').available, 950);
  assert.equal(budget({ ...cash, credits: null }).available, null);
  assert.equal(budget({ ...cash, complete: false }).available, null);
  assert.equal(budget({ ...cash, power: { generated: 50, consumed: 60 } }).powerMargin, -10);
});

test('production prioritizes goals, checks all queues and picks the cheapest idle producer', () => {
  const plan = new ProductionPlan([{ kind: 'peacekeeper', count: 1 }, { kind: 'javelin', count: 1, priority: 80 }], 500);
  const producers = [producer, { ...producer, id: 'west', costs: { javelin: 250 } }];
  const step = (sequence: number, credits = 750) =>
    plan.onStep({ ...input, producers, sequence, economy: { ...cash, credits } });
  plan.pause();
  assert.equal(step(1), undefined);
  assert.equal(plan.status, 'paused');
  plan.resume();
  assert.equal(step(2, 749), undefined);
  assert.equal(plan.status, 'waiting_for_funds');
  const next = step(3);
  assert.ok(next?.type === 'train' && next.kind === 'javelin' && next.buildingId === 'west');
  assert.equal(next.task?.reserveCredits, 500);
  assert.equal(step(3), undefined);
  assert.equal(plan.onStep({ ...input, sequence: 4, producers: [producer, { ...producers[1], queue: null }] }), undefined);
  assert.equal(plan.status, 'data_unavailable');
  const busy = plan.onStep({ ...input, sequence: 5, producers: [producer, { ...producers[1], queue: ['javelin'] }],
    economy: { ...cash, queued: { ...totals, javelin: 1 } } });
  assert.ok(busy?.type === 'train' && busy.buildingId === 'east' && busy.kind === 'peacekeeper');
});

test('pending, cancellation, delayed arrival and losses are reconciled from fresh counts', () => {
  const plan = new ProductionPlan([{ kind: 'peacekeeper', count: 1 }]);
  let sequence = 0;
  const step = (owned: number, queued: number, inFlight?: Snapshot['economy']['inFlight']) =>
    plan.onStep({ ...input, sequence: ++sequence, economy: { ...cash, inFlight,
      owned: { ...totals, peacekeeper: owned }, queued: { ...totals, peacekeeper: queued } } });
  assert.equal(step(0, 0, { type: 'train', kind: 'peacekeeper', cost: 200, buildingId: 'east' }), undefined);
  assert.equal(step(0, 1), undefined);
  assert.equal(step(0, 0), undefined);
  assert.equal(step(0, 0)?.type, 'train');
  assert.equal(step(0, 1), undefined);
  assert.equal(step(0, 0), undefined);
  assert.equal(step(1, 0), undefined);
  assert.equal(step(0, 0)?.type, 'train');
});

test('production-only products count local observations and remain outside infantry control', () => {
  const snapshot: Snapshot = { ...input, observedUnits: (['local','ally'] as const).map(ownership =>
    ({ typeId: '0xE1E9179B', position: { x: 4, y: 8 }, contained: false, ownership })),
    producers: [{ ...producer, queue: ['engineer'] }] };
  const manager = new ProductionManager();
  manager.onFrame(createWorld(snapshot));
  assert.deepEqual(manager.count('engineer'), { owned: 1, submitted: 0, queued: 1, total: 2, complete: true });
  assert.deepEqual(manager.count('engineer'), productionCount(snapshot, 'engineer'));
});

const yard = { id: '237', available: true, position: { x: 800, y: 800, z: 210 },
  costs: { power_plant: 800, war_factory: 2000 }, queue: [] };
const powered: Snapshot = { ...input, yards: [yard], terrain: { name: 'flat', step: 40, width: 1600,
  height: 1600, columns: 41, rows: 41, waterHeight: 200, elevations: Array(41 * 41).fill(210) } };
const policy = { minimumPower: 25, maxPowerPlants: 1, refineries: 0, warFactory: true, reserveCredits: 500,
  units: [{ kind: 'peacekeeper', count: 1 }] } as const;

test('expansion saves funds, prioritizes power, protects pending costs and resumes without duplicate orders', () => {
  const strategy = new AlliedEconomy(policy);
  let sequence = 0;
  const step = (credits: number, generated: number, changes: Partial<Snapshot> = {}) =>
    strategy.onStep({ ...powered, sequence: ++sequence, economy: { ...cash, credits, power: { generated, consumed: 50 } }, ...changes });
  assert.equal(step(2499, 100), undefined);
  assert.equal(strategy.status, 'war_factory:waiting_for_reserve');
  assert.equal(step(799, 40), undefined);
  const power = step(800, 40);
  assert.ok(power?.type === 'build' && power.kind === 'power_plant');
  assert.equal(power.task?.reserveCredits, 0);
  strategy.onCommandResult({ id: 'p', status: 'submitted', action: power });
  assert.equal(step(2500, 100), undefined);
  strategy.onCommandResult({ id: 'p', status: 'confirmed', action: power });
  const placed = step(0, 40, { yards: [{ ...yard, queue: [{ kind: 'power_plant', ready: true }] }] });
  assert.ok(placed?.type === 'place' && placed.kind === 'power_plant');
  const structures = [{ kind: placed.kind, position: placed.position }];
  assert.equal(step(2500, 40, { structures }), undefined);
  const factory = step(2500, 150, { structures });
  assert.ok(factory?.type === 'build' && factory.kind === 'war_factory');
  assert.equal(step(2500, 150, { structures, economy: { ...cash, power: { generated: 150, consumed: 50 },
    inFlight: { type: 'build', kind: 'war_factory', buildingId: yard.id, cost: 2000 } } }), undefined);
  assert.equal(step(700, 150, { structures: [...structures, { kind: factory.kind, position: factory.position }] })?.type, 'train');
});

test('losing the last yard does not block reinforcement once actual power recovers', () => {
  const strategy = new AlliedEconomy({ ...policy, maxPowerPlants: 2, minimumPower: 85 });
  let sequence = 0;
  const step = (consumed: number, changes: Partial<Snapshot> = {}) => strategy.onStep({
    ...powered, sequence: ++sequence, yards: [], capabilities: { ...input.capabilities, canBuild: false },
    structures: [{ kind: 'power_plant', position: { x: 500, y: 500, z: 210 } }],
    economy: { ...cash, power: { generated: 100, consumed } }, ...changes,
  });
  assert.equal(step(175), undefined);
  assert.equal(step(125), undefined);
  assert.equal(step(75, { constructionComplete: false }), undefined);
  assert.equal(step(75, { economy: { ...cash, credits: 699, power: { generated: 100, consumed: 75 } } }), undefined);
  const train = step(75);
  assert.ok(train?.type === 'train' && train.kind === 'peacekeeper');
  assert.equal(train.task?.reserveCredits, policy.reserveCredits);
  assert.equal(step(75, { producers: [{ ...producer, queue: ['peacekeeper'] }] }), undefined);
  assert.equal(step(125), undefined);
  assert.equal(step(75, { yards: [{ ...yard, available: false }] }), undefined);
  const restored = step(75, { yards: [yard], capabilities: input.capabilities });
  assert.ok(restored?.type === 'build' && restored.kind === 'power_plant');
});

test('external baseline ignores a lingering first refinery queue, expands, saves and replaces a loss', async () => {
  const bot = new BotProcess(resolve('examples/allied-baseline/dist/bot.cjs'));
  const base = { ...yard, position: { x: 3976.057, y: 2175.771, z: 210 },
    costs: { ...yard.costs, refinery: 2000, barracks: 500 } };
  const terrain = { name: 'flat', step: 40, width: 4800, height: 3200, columns: 121, rows: 81,
    waterHeight: 200, elevations: Array(121 * 81).fill(210), landmarks: { starts: [], oreNodes: [
      { x: 4156.369, y: 1634.835, angle: 2.3561945 }, { x: 3413.9072, y: 2419.7234, angle: -0.7853982 },
    ] } };
  const structures: Snapshot['structures'][number][] = [
    { kind: 'power_plant', position: { x: 4216, y: 2176, z: 210 } },
    { kind: 'barracks', position: { x: 4146, y: 2346, z: 210 } },
    { kind: 'refinery', position: { x: 4029, y: 1762, z: 210 } },
  ];
  let sequence = 0;
  const owned = { peacekeeper: 6, javelin: 4 };
  const step = async (credits: number, queue: Snapshot['yards'][number]['queue'] = [], queued = totals) => {
    const { actions } = await bot.step({ snapshot: { ...input, source: 'native', sequence: ++sequence, terrain,
      buildings: [{ id: base.id, ownership: 'local', position: base.position, constructionYard: true }],
      roster: { self: { id: 2, unitsComplete: true }, allies: [], enemies: [] },
      producers: [{ ...producer, costs: { ...producer.costs, attack_dog: 200 } }],
      structures, yards: [{ ...base, queue }], economy: { ...cash, credits, owned, queued,
        power: { generated: structures.length >= 5 ? 250 : 150, consumed: structures.length >= 4 ? 125 : 25 } } }, results: [] });
    return actions[0];
  };
  try {
    assert.equal(await step(6700, [{ kind: 'refinery', ready: false }]), undefined);
    for (const kind of ['refinery', 'power_plant', 'war_factory'] as const) {
      if (kind === 'war_factory') assert.equal(await step(4999), undefined);
      const build = await step(5000);
      assert.ok(build?.type === 'build' && build.kind === kind);
      assert.equal(await step(4000, [{ kind, ready: false }]), undefined);
      const place = await step(3000, [{ kind, ready: true }]);
      if (kind === 'refinery') {
        assert.equal(place, undefined);
        assert.equal(await step(3000, [{ kind, ready: true }]), undefined);
        structures.push({ kind, position: build.position });
        continue;
      }
      assert.ok(place?.type === 'place' && place.kind === kind);
      assert.deepEqual(place.position, build.position);
      structures.push({ kind, position: place.position });
    }
    assert.equal(await step(3199), undefined);
    const scout = await step(3200);
    assert.ok(scout?.type === 'train' && scout.kind === 'attack_dog');
    owned.javelin--;
    assert.equal(await step(3299), undefined);
    const replacement = await step(3300);
    assert.ok(replacement?.type === 'train' && replacement.kind === 'javelin');
    assert.equal(await step(3100, [], { ...totals, javelin: 1 }), undefined);
    owned.javelin++;
    assert.equal(await step(3100), undefined);
  } finally { bot.end(); }
});
