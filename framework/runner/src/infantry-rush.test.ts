import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Action, Snapshot, Unit, UnitKind } from '@ra3-agent/sdk';
import { distance, rush } from '../../examples/allied-infantry-rush/src/config';
import { Training } from '../../examples/allied-infantry-rush/src/production';
import { Intelligence } from '../../examples/allied-infantry-rush/src/intelligence';
import { clearance } from '../../examples/allied-infantry-rush/src/movement';
import { BotProcess } from '../../runtime/src/bot/process';
import { Scheduler, unitLaneBusy } from '../../runtime/src/bot/scheduler';
import { runMatch } from '../../runtime/src/bot/scenario';
import { layout, parseSuite } from '../../runtime/src/bot/scenario-config';
import { replay } from '../../runtime/src/bot/replay';
import type { Recording, Step } from '../../runtime/src/bot/protocol';

const entry = resolve('examples/allied-infantry-rush/dist/bot.cjs');
const suite = parseSuite(JSON.parse(readFileSync('../benchmarks/infantry-rush.json', 'utf8')));
const { origin, terrain } = layout(suite.cases[0], suite.seed);
const costs = { peacekeeper: 200, javelin: 300, attack_dog: 200 };
const producer = (id: string) => ({ id, available: true, costs, queue: [] });
const yard = { id: 'yard', ownership: 'local', position: origin, constructionYard: true } as const;
const target = { x: 1680, y: 1200 };
const base = { id: 'base', ownership: 'enemy', playerId: 2, position: target, constructionYard: true } as const;
const unit = (id: string, kind: UnitKind, position: Unit['position'] = origin): Unit => ({
  id,
  kind,
  position,
  available: true,
  stance: 'aggressive',
});
const wave = [
  ...Array.from({ length: 5 }, (_, n) => unit('pk' + n, 'peacekeeper')),
  ...Array.from({ length: 4 }, (_, n) => unit('j' + n, 'javelin')),
];

function snapshot(sequence: number, changes: Partial<Snapshot> = {}): Snapshot {
  return {
    matchId: 'rush',
    sequence,
    capturedAt: sequence * 500,
    mode: 'control',
    source: 'native',
    terrain,
    capabilities: { canBuild: true, canControl: true, canTrain: true, moveTo: true },
    roster: { self: { id: 1, unitsComplete: true }, allies: [], enemies: [{ id: 2 }] },
    units: [],
    observedUnits: [],
    enemies: [],
    buildings: [yard],
    constructionComplete: true,
    yards: [{ id: 'yard', available: true, position: origin, costs: { barracks: 500 }, queue: [] }],
    structures: [240, -240].map(dx => ({ kind: 'barracks', position: { ...origin, x: origin.x + dx } })),
    producers: [producer('a'), producer('b')],
    economy: {
      credits: 9000,
      complete: true,
      power: { generated: 50, consumed: 50 },
      owned: { peacekeeper: 0, javelin: 0 },
      queued: { peacekeeper: 0, javelin: 0 },
      remainingQueueCost: 0,
    },
    ...changes,
  };
}

function battle(t: TestContext) {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  return async (n: number, changes: Partial<Snapshot>, results: Step['results'] = []) =>
    (await bot.step({ snapshot: snapshot(n, changes), results })).actions.filter(a => 'unitId' in a);
}

const tower = { ...base, id: 'vx', typeId: '0x89AE48EA', constructionYard: false };
const vehicle = (x: number, y = 1200) => ({
  id: 'car',
  playerId: 2,
  typeId: '0x92CDE50F',
  position: { x, y },
  targetKind: 'vehicle' as const,
});

const plant = {
  ...tower,
  id: 'power',
  typeId: '0x309480DD',
  position: { x: 1710, y: 1320 },
  health: { current: 1000, max: 1000 },
};
const battery = [
  tower,
  { ...tower, id: 'east', position: { x: 1830, y: 1290 } },
  { ...tower, id: 'north', position: { x: 1650, y: 1430 } },
];
const remnants = [yard, ...battery, plant];
const survivors = wave
  .slice(0, 7)
  .map(u => ({ ...u, position: { x: 1285, y: 1200 }, stance: 'hold_ground' as const, alternateMode: false }));

test('after the yard falls, two surviving javelins break a stalemate at a covered power plant', async t => {
  const step = battle(t);
  await step(1, { units: wave, buildings: [yard, base] });
  const destroyed = { ...base, health: { current: 0, max: 4000 } };
  await step(2, { units: survivors, buildings: [...remnants, destroyed] });
  const moves = (await step(16, { units: survivors, buildings: remnants })).filter(a => a.type === 'move');
  assert.equal(moves.length, 2);
  assert.ok(distance(moves[0].target!, moves[1].target!) > 30);
  for (const move of moves) {
    assert.ok(move.target && move.unitId.startsWith('j'));
    assert.ok(Math.abs(distance(move.target, plant.position) - rush.firingDistance.javelin) < 1);
  }
  const placed = survivors.map(u => ({ ...u, position: moves.find(m => m.unitId === u.id)?.target ?? u.position }));
  const locks = await step(17, { units: placed, buildings: remnants });
  assert.equal(locks.filter(a => a.type === 'set_mode' && a.alternate).length, 2);
  const firing = placed.map(u =>
    u.kind === 'javelin' ? { ...u, alternateMode: true, stance: 'aggressive' as const } : u,
  );
  for (const n of [18, 26, 34, 42]) {
    const damaged = { ...plant, health: { current: 1000 - n * 20, max: 1000 } };
    const actions = await step(n, { units: firing, buildings: [yard, ...battery, damaged] });
    assert.ok(!actions.some(a => a.unitId.startsWith('j')), 'do not interrupt a damaging shot');
  }
  const cleared = { ...plant, health: { current: 0, max: 1000 } };
  await step(43, { units: survivors, buildings: [yard, ...battery, cleared] });
  const next = await step(57, { units: survivors, buildings: [yard, ...battery] });
  assert.ok(
    next.some(
      a =>
        a.type === 'move' &&
        a.target &&
        a.task?.id === 'cleanup' &&
        battery.some(b => Math.abs(distance(a.target!, b.position) - rush.firingDistance.javelin) < 1),
    ),
  );
});

test('one order per frame can carry a small remnant through the plant and every remaining tower', async t => {
  const step = battle(t);
  await step(1, { units: wave, buildings: [yard, base] });
  const units: Unit[] = survivors.map(u => ({ ...u }));
  const sites = [plant, ...battery].map(b => ({ ...b, health: { current: 300, max: 300 } }));
  const destroyed = { ...base, health: { current: 0, max: 4000 } };
  const cleared: string[] = [];
  for (let n = 2; n <= 160 && cleared.length < sites.length; n++) {
    const candidates = await step(n, { units, buildings: [yard, destroyed, ...sites] });
    const action = candidates.slice().sort((a, b) => (b.task?.priority ?? 0) - (a.task?.priority ?? 0))[0];
    if (action) {
      const index = units.findIndex(u => u.id === action.unitId);
      if (action.type === 'move' && action.target) units[index] = { ...units[index], position: action.target };
      if (action.type === 'set_mode') units[index] = { ...units[index], alternateMode: action.alternate };
      if (action.type === 'set_stance') units[index] = { ...units[index], stance: action.stance };
    }
    // Synthetic damage only after a gunner is in position, aggressive and locked.
    for (const gunner of units.filter(u => u.kind === 'javelin' && u.stance === 'aggressive' && u.alternateMode)) {
      const b = sites.find(b => b.health.current > 0 && distance(b.position, gunner.position) <= 195);
      if (!b) continue;
      b.health.current -= 50;
      if (b.health.current === 0) cleared.push(b.id);
    }
  }
  assert.equal(cleared[0], 'power');
  assert.deepEqual(cleared.sort(), sites.map(b => b.id).sort());
});

test('without reinforcements, even a lone peacekeeper engages the last tower and still retreats under fire', async t => {
  const step = battle(t);
  const economy = { ...snapshot(1).economy, credits: 0 };
  const last = { ...survivors[0], health: { current: 120, max: 150 } };
  const view = { buildings: [yard, tower], economy, units: [last] };
  await step(1, view);
  await step(2, view);
  const [push] = await step(16, view);
  assert.ok(push?.type === 'move' && push.target && push.task?.id === 'cleanup');
  assert.ok(Math.abs(distance(push.target, tower.position) - rush.firingDistance.peacekeeper) < 1);
  const near = { ...last, position: push.target };
  const [attack] = await step(17, { ...view, units: [near] });
  assert.ok(attack?.type === 'set_stance' && attack.stance === 'aggressive');
  const [retreat] = await step(18, { ...view, units: [{ ...near, health: { current: 80, max: 150 } }] });
  assert.ok(retreat?.type === 'move' && retreat.target && distance(retreat.target, tower.position) > rush.tower.radius);
  assert.deepEqual(await step(19, { ...view, manualUnits: [last.id] }), []);
});

test('a blocked objective gets a new angle, support and a different target before trying it again', async t => {
  const step = battle(t);
  await step(1, { units: wave, buildings: [yard, { ...base, position: { x: 1950, y: 1180 } }] });
  const buildings = [...remnants, { ...base, health: { current: 0, max: 4000 } }];
  await step(2, { units: survivors, buildings });
  const initial = await step(16, { units: survivors, buildings });
  const gunner = initial.find(a => a.type === 'move' && a.unitId === 'j0');
  assert.ok(gunner?.type === 'move' && gunner.target);
  const atPlant = survivors.map(u => (u.id === 'j0' ? { ...u, position: gunner.target! } : u));
  const flank = await step(28, { units: atPlant, buildings });
  assert.ok(
    flank.some(a => a.type === 'move' && a.target && a.unitId === 'j0' && distance(a.target, gunner.target!) > 60),
  );
  assert.ok(flank.some(a => a.type === 'move' && a.unitId === 'pk0' && a.task?.id === 'cleanup'));
  await step(52, { units: survivors, buildings });
  const alternative = await step(66, { units: survivors, buildings });
  assert.ok(
    alternative.some(
      a =>
        a.type === 'move' &&
        a.target &&
        a.unitId === 'j0' &&
        battery.some(b => Math.abs(distance(b.position, a.target!) - 180) < 1),
    ),
  );
  const dead = battery.map(b => ({ ...b, health: { current: 0, max: 1000 } }));
  const retry = await step(67, { units: survivors, buildings: [yard, plant, ...dead] });
  assert.ok(retry.some(a => a.type === 'set_stance' && a.stance === 'aggressive'));
  const final = await step(68, {
    units: survivors.map(u => ({ ...u, stance: 'aggressive' })),
    buildings: [yard, plant],
  });
  assert.ok(final.some(a => a.type === 'move' && a.target && Math.abs(distance(a.target, plant.position) - 180) < 1));
});

test('stuck approaches change immediately and repeated timeouts rule out both failed landing points', async t => {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  const view = { buildings: [yard, tower], units: survivors.slice(5), economy: { ...snapshot(1).economy, credits: 0 } };
  const move = async (n: number, results: Step['results'] = [], units: Unit[] = view.units) => {
    const result = await bot.step({ snapshot: snapshot(n, { ...view, units }), results });
    return result.actions.find(a => a.type === 'move' && a.unitId === 'j0');
  };
  await move(1);
  await move(2);
  const a = await move(16);
  assert.ok(a?.type === 'move' && a.target);
  const b = await move(17, [], [{ ...view.units[0], movement: { state: 'stuck', target: a.target } }, view.units[1]]);
  assert.ok(b?.type === 'move' && b.target && distance(a.target, b.target) > 30);
  const c = await move(
    18,
    [a, b].map((action, i) => ({ action, id: String(i), status: 'unknown', reason: 'observation_timeout' })),
  );
  assert.ok(c?.type === 'move' && c.target && distance(a.target, c.target) > 30 && distance(b.target, c.target) > 30);
});

const gunman = {
  id: 'rifle',
  playerId: 2,
  position: { x: 1570, y: 1300 },
  targetKind: 'infantry',
  health: { current: 100, max: 100 },
} as const;
const breacher = { ...unit('pk0', 'peacekeeper', { x: 1570, y: 1200 }), health: { current: 100, max: 100 } };

async function siegeBattle(t: TestContext) {
  const step = battle(t);
  const buildings = [yard, base];
  await step(1, { units: wave, buildings });
  assert.deepEqual(await step(2, { units: [breacher], buildings }), []);
  return async (n: number, hp: number, changes: Partial<Unit> = {}, extra: Partial<Snapshot> = {}) =>
    step(n, { buildings, units: [{ ...breacher, health: { current: hp, max: 100 }, ...changes }], ...extra });
}

test('native building fire is interrupted even in hold ground, lower the shield and fight from a new position', async t => {
  const step = await siegeBattle(t);
  const view = { enemies: [gunman] };
  const [shift] = await step(
    3,
    85,
    { alternateMode: true, stance: 'hold_ground', movement: { state: 'moving', target } },
    view,
  );
  assert.ok(shift.type === 'move' && shift.target && shift.task?.id === 'under-fire');
  const position = shift.target;
  assert.ok(distance(position, target) > distance(breacher.position, target));
  assert.ok(distance(position, gunman.position) <= 125 && distance(position, gunman.position) >= 65);
  const [lower] = await step(4, 85, { position, alternateMode: true }, view);
  assert.ok(lower.type === 'set_mode' && !lower.alternate);
  const [hold] = await step(5, 85, { position, alternateMode: false }, view);
  assert.ok(hold.type === 'set_stance' && hold.stance === 'hold_ground');
  const [retreat] = await step(6, 75, { position, alternateMode: false, stance: 'hold_ground' }, view);
  assert.ok(
    retreat.type === 'move' &&
      retreat.target &&
      distance(retreat.target, gunman.position) > distance(position, gunman.position),
  );
});

test('with direct attack, return fire immediately instead of raising a shield or attacking a building', async t => {
  const step = await siegeBattle(t);
  const view = {
    source: 'demo' as const,
    enemies: [gunman],
    capabilities: { ...snapshot(1).capabilities, directAttack: true },
  };
  const [shot] = await step(3, 80, { alternateMode: false }, view);
  assert.ok(shot.type === 'attack' && shot.targetId === gunman.id && shot.task?.priority === 94);
  const [escape] = await step(4, 35, {}, view);
  assert.ok(escape.type === 'move' && escape.target && distance(escape.target, gunman.position) > 100);
});

test('unseen damage without a shield reading survives a busy frame and interrupts siege until quiet', async t => {
  const step = await siegeBattle(t);
  assert.deepEqual(await step(3, 85, { available: false }), []);
  const [withdraw] = await step(4, 85);
  assert.ok(withdraw.type === 'move' && withdraw.target && withdraw.target.x < breacher.position.x);
  const position = withdraw.target;
  const going = await step(5, 85, { movement: { state: 'moving', target: position } });
  assert.ok(going.every(a => a.type !== 'move'));
  assert.deepEqual(await step(6, 85, { position, stance: 'hold_ground' }), []);
  const [resume] = await step(9, 85, { position });
  assert.ok(resume.type === 'move' && resume.target && resume.task?.source === 'wave-1/attack');
  assert.ok(Math.abs(distance(resume.target, target) - rush.firingDistance.peacekeeper) < 1);
});

test('withdraw from ranged threats without entering a tower or retrying a failed spot, dodge still wins', async t => {
  const step = await siegeBattle(t);
  const danger = { ...tower, position: { x: 1190, y: 1200 } };
  const car = vehicle(1790);
  const view = { buildings: [yard, base, danger], enemies: [car] };
  const [escape] = await step(3, 80, { alternateMode: false }, view);
  assert.ok(escape.type === 'move' && escape.target && escape.task?.id === 'under-fire');
  assert.ok(distance(escape.target, car.position) > distance(breacher.position, car.position));
  assert.ok(clearance(breacher.position, escape.target, danger.position) >= rush.tower.radius);
  const [alternate] = await step(4, 80, { movement: { state: 'failed', target: escape.target } }, view);
  assert.ok(alternate.type === 'move' && alternate.target && distance(alternate.target, escape.target) > 30);
  const [dodge] = await step(5, 60, {}, { ...view, enemies: [vehicle(1710)] });
  assert.ok(dodge.type === 'move' && dodge.task?.id === 'dodge');
  assert.deepEqual(await step(6, 45, {}, { manualUnits: ['pk0'] }), []);
});

test('a hit only pulls the affected peacekeeper off a building, leaving the javelins on laser lock', async t => {
  const step = battle(t);
  const buildings = [yard, base];
  await step(1, { units: wave, buildings });
  const units = wave.map(u => ({
    ...u,
    position: u.kind === 'javelin' ? { x: 1500, y: 1200 } : breacher.position,
    alternateMode: u.kind === 'javelin',
    health: { current: 100, max: 100 },
  }));
  await step(2, { units, buildings });
  const result = await step(3, {
    buildings,
    units: units.map(u => (u.id === 'pk0' ? { ...u, health: { current: 80, max: 100 } } : u)),
  });
  assert.deepEqual(
    result.map(a => [a.unitId, a.type]),
    [['pk0', 'move']],
  );
});

test('a move out of tower range must be redirected if the destination is now occupied', async t => {
  const step = await siegeBattle(t);
  const danger = { ...tower, position: { x: 1562, y: 1378 } };
  const car = vehicle(1625, 1015);
  const [move] = await step(
    3,
    85,
    { movement: { state: 'moving', target: { x: 1661, y: 1042 } } },
    { buildings: [yard, base, danger], enemies: [car] },
  );
  assert.ok(move.type === 'move' && move.target && move.task?.id === 'tower-retreat');
  assert.ok(distance(move.target, danger.position) > rush.tower.radius);
  assert.ok(clearance(breacher.position, move.target, car.position) >= rush.dodge.halfWidth);
});

test('pinned beside a vehicle and a newly placed tower, take a short exit clear of a second tower', async t => {
  const step = await siegeBattle(t);
  const far = { ...tower, id: 'far', position: { x: 1544, y: 1589 } };
  const near = { ...tower, position: { x: 1586, y: 1207 } };
  const car = vehicle(1549, 1190);
  const [move] = await step(3, 20, {}, { buildings: [yard, near, far], enemies: [car] });
  assert.ok(move?.type === 'move' && move.target);
  assert.ok(distance(move.target, car.position) > distance(breacher.position, car.position) + 30);
  assert.ok(distance(move.target, near.position) > distance(breacher.position, near.position));
  assert.ok(clearance(breacher.position, move.target, far.position) >= rush.tower.radius);
});

test('approaching armor redirects only the threatened fighters, preserves the dodge, then resumes', async t => {
  const step = battle(t);
  await step(1, { units: wave });
  const units = wave.map((u, i) => ({
    ...u,
    available: i !== 1,
    position: { x: 1200, y: i < 3 || i === 5 ? 1200 : 1300 },
    alternateMode: false,
  }));
  const contact = { units, manualUnits: ['pk2'] };
  const first = await step(2, { ...contact, enemies: [vehicle(1430)] });
  assert.ok(first.every(a => a.task?.id !== 'dodge'));
  const moves = await step(3, { ...contact, enemies: [vehicle(1360)] });
  assert.deepEqual(moves.map(a => a.unitId).sort(), ['j0', 'pk0']);
  const moving = units.map(u => {
    const move = moves.find(m => m.unitId === u.id);
    if (!move) return u;
    assert.ok(move.type === 'move' && move.target && move.task?.priority === 100);
    assert.ok(Math.abs(move.target.x - u.position.x) < 1 && Math.abs(move.target.y - u.position.y) > 100);
    return { ...u, movement: { state: 'moving', target: move.target } as const };
  });
  const going = await step(4, { ...contact, units: moving, enemies: [vehicle(1290)] });
  assert.ok(!going.some(a => a.unitId === 'pk0' || a.unitId === 'j0'));
  assert.ok((await step(6, contact)).some(a => a.unitId === 'pk0' && a.task?.source === 'wave-1/attack'));
});

test('receding, passing and lost vehicles do not cause false alarms, point blank contacts need no ID', async t => {
  const step = battle(t);
  const units = [unit('pk', 'peacekeeper', { x: 1200, y: 1200 })];
  const alarm = async (n: number, enemies: Snapshot['enemies']) =>
    (await step(n, { units, enemies })).some(a => a.task?.id === 'dodge');
  assert.equal(await alarm(1, [vehicle(1290)]), false);
  assert.equal(await alarm(2, [vehicle(1350)]), false);
  assert.equal(await alarm(3, [vehicle(1330, 1300)]), false);
  assert.equal(await alarm(4, [vehicle(1260, 1300)]), false);
  assert.equal(await alarm(5, []), false);
  assert.equal(await alarm(6, [vehicle(1300)]), false);
  assert.equal(await alarm(7, [{ ...vehicle(1240), health: { current: 0, max: 500 } }]), false);
  assert.equal(await alarm(8, [{ ...vehicle(1240), id: undefined }]), true);
});

test('dodge rejects water, a failed destination and the path into a tower', async t => {
  const step = battle(t);
  const from = { x: 1200, y: 1200 };
  const units = [unit('j', 'javelin', from)];
  const coast = {
    ...terrain,
    elevations: terrain.elevations.map((z, i) => (Math.floor(i / terrain.columns) < 29 ? 180 : z)),
  };
  const danger = { ...tower, position: { x: 1200, y: 820 } };
  await step(1, { units, enemies: [vehicle(1430)] });
  const [move] = await step(2, { units, enemies: [vehicle(1360)], terrain: coast, buildings: [yard, danger] });
  assert.ok(move.type === 'move' && move.target && move.task?.id === 'dodge' && move.target.y > 1200);
  const previous = move.target;
  const [retry] = await step(3, {
    enemies: [vehicle(1290)],
    terrain: coast,
    buildings: [yard, danger],
    units: [{ ...units[0], movement: { state: 'failed', target: previous } }],
  });
  assert.ok(retry.type === 'move' && retry.target && retry.target.y > 1200 && distance(previous, retry.target) > 30);
});

test('predict crossing motion even when the soldier is outside the current vehicle lane', async t => {
  const step = battle(t);
  const moving = (y: number) => ({
    ...unit('pk', 'peacekeeper', { x: 1200, y }),
    movement: { state: 'moving', target: { x: 1200, y: 1500 } } as const,
  });
  await step(1, { units: [moving(1040)], enemies: [vehicle(1420)] });
  const [dodge] = await step(2, { units: [moving(1090)], enemies: [vehicle(1350)] });
  assert.ok(dodge.type === 'move' && dodge.task?.id === 'dodge' && dodge.target && dodge.target.y < 1090);
});

for (const { interval, returning } of [
  { interval: 200, returning: false },
  { interval: 250, returning: false },
  { interval: 200, returning: true },
])
  test(
    'a whole wave clears a ' +
      (returning ? 'returning' : 'charging') +
      ' harvester with one order every ' +
      interval +
      ' ms',
    async t => {
      const step = battle(t),
        scheduler = new Scheduler();
      await step(1, { units: wave, capturedAt: 0, buildings: [yard, base] });
      // In the return case the wave reaches the crossing just as the truck stops.
      if (returning)
        for (let n = 2; n <= 7; n++) {
          await step(n, { units: wave, capturedAt: (n - 1) * 400, enemies: [vehicle(1210 + (n - 2) * 20)] });
        }
      const units: Unit[] = wave.map((u, i) => ({
        ...u,
        position: { x: 1200 + 12 * (i % 3), y: 1188 + 12 * Math.floor(i / 3) },
      }));
      const exits = new Map<string, number>();
      let closest = Infinity,
        lastExitMs = 0;
      // Synthetic motion at 50 units/s, 100 for the straight charge. Proximity
      // measures exposure only. No engine collision, damage or automatic fire.
      for (let n = 0; n <= 100; n++) {
        const car = vehicle(returning ? 1330 - 2.5 * Math.max(0, n - 18) : 1550 - 5 * n);
        const capturedAt = (returning ? 2800 : 50) + n * 50;
        const actions = await step(n + 8, { units, capturedAt, enemies: [car], buildings: [yard, base] });
        const busy = ((n - 1) * 50) % interval !== 0;
        const chosen = scheduler
          .choose(
            actions,
            actions.map(a => a.unitId),
            actions.map(() => (busy ? unitLaneBusy : undefined)),
            capturedAt,
          )
          .find(c => c.selected)?.action;
        for (const [i, u] of units.entries()) {
          closest = Math.min(closest, distance(u.position, car.position));
          if (chosen && 'unitId' in chosen && chosen.unitId === u.id) {
            if (chosen.type === 'move' && chosen.target) {
              if (chosen.task?.id === 'dodge' && !exits.has(u.id)) {
                exits.set(u.id, chosen.target.y - 1200);
                lastExitMs = n * 50;
              }
              units[i] = { ...u, movement: { state: 'moving', target: chosen.target } };
            }
            if (chosen.type === 'set_stance') units[i] = { ...u, stance: chosen.stance };
          }
          const movement = units[i].movement;
          if (movement?.state !== 'moving') continue;
          const p = movement.target,
            d = distance(p, u.position);
          const position = {
            x: u.position.x + ((p.x - u.position.x) * 2.5) / d,
            y: u.position.y + ((p.y - u.position.y) * 2.5) / d,
          };
          units[i] = { ...units[i], position, movement: { target: p, state: d <= 32.5 ? 'arrived' : 'moving' } };
        }
      }
      t.diagnostic(
        'Minimum distance ' +
          closest.toFixed(1) +
          ', issued dodges to ' +
          exits.size +
          ' units by ' +
          lastExitMs +
          ' ms',
      );
      assert.ok(closest > rush.dodge.halfWidth);
      assert.equal(exits.size, wave.length);
      assert.ok(Math.min(...exits.values()) < -100 && Math.max(...exits.values()) > 100);
    },
  );

test('harvester turns back after unloading, remembered only while continuously observed', async t => {
  const step = battle(t);
  const units = [unit('pk', 'peacekeeper', { x: 1200, y: 1200 })];
  const check = async (n: number, x: number) =>
    (await step(n, { units, enemies: [vehicle(x)] })).some(a => a.task?.id === 'dodge');
  await check(1, 1200);
  await check(2, 1280);
  assert.equal(await check(3, 1360), false); // Still travelling away.
  assert.ok(await check(4, 1360));
  assert.ok(await check(5, 1320));
  await step(6, { units, enemies: [] });
  assert.equal(await check(7, 1300), false);
});

test('detour around a parked harvester on both outstanding and new building approaches', async t => {
  const step = battle(t);
  await step(1, { units: wave, buildings: [yard, base] });
  const from = { x: 1200, y: 1200 },
    car = vehicle(1400);
  const units = [
    { ...wave[0], position: from, movement: { state: 'moving' as const, target } },
    { ...wave[1], position: from },
  ];
  const moves = await step(2, { units, buildings: [yard, base], enemies: [car] });
  assert.deepEqual(
    moves.map(a => a.task?.id),
    ['avoid-mine-run', 'flank-mine-run'],
  );
  for (const move of moves) {
    assert.ok(
      move.type === 'move' && move.target && clearance(from, move.target, car.position) >= rush.harvester.buffer,
    );
  }
  const clear = await step(3, { units, buildings: [yard, base] });
  assert.ok(clear.some(a => a.task?.source === 'wave-1/attack'));
});

test('early warning is specific to harvesters, safe gunners can restore missiles during a dodge', async t => {
  const step = battle(t);
  await step(1, { units: wave, buildings: [yard, base] });
  const units = [
    unit('pk0', 'peacekeeper', { x: 1200, y: 1200 }),
    { ...unit('j0', 'javelin', { x: 1500, y: 1350 }), alternateMode: true },
  ];
  const frame = (n: number, x: number, typeId: string) =>
    step(n, { units, buildings: [yard, base], enemies: [{ ...vehicle(x), typeId, targetKind: undefined }] });
  await frame(2, 1550, '0x92CDE50F');
  const result = await frame(3, 1500, '0x92CDE50F');
  assert.ok(result.some(a => a.unitId === 'pk0' && a.task?.id === 'dodge'));
  assert.ok(result.some(a => a.unitId === 'j0' && a.type === 'set_mode' && !a.alternate));
  await step(4, { units, enemies: [] });
  await step(5, { units, enemies: [{ ...vehicle(1550), typeId: 'tank' }] });
  const ordinary = await step(6, { units, enemies: [{ ...vehicle(1500), typeId: 'tank' }] });
  assert.ok(!ordinary.some(a => a.task?.id === 'dodge'));
});

test('exposed power with defenses, production without, finish weak targets, ignore walls and AA cover', () => {
  const power = { ...tower, id: 'power', typeId: '0x309480DD', position: { x: 1220, y: 950 } };
  const barracks = { ...tower, id: 'dojo', typeId: '0x04F32965', position: { x: 1250, y: 1200 } };
  const factory = { ...tower, id: 'factory', typeId: 'war_factory', position: { x: 1720, y: 1860 } };
  const wall = { ...tower, id: 'wall', typeId: '0xF8C50039', position: { x: 880, y: 1200 } };
  const choose = (...buildings: Snapshot['buildings'][number][]) =>
    new Intelligence().update(snapshot(1, { buildings: [yard, wall, base, ...buildings] }), origin);
  assert.deepEqual(choose(barracks, power, tower).destination, power.position);
  assert.deepEqual(choose(barracks, power, { ...tower, typeId: '0x1769BE29' }).destination, barracks.position);
  assert.deepEqual(
    choose(barracks, { ...power, position: { x: 1550, y: 1250 } }, tower).destination,
    barracks.position,
  );
  assert.deepEqual(choose(barracks, { ...factory, health: { current: 100, max: 1000 } }).destination, factory.position);
  assert.deepEqual(choose({ ...tower, position: { x: 2300, y: 2300 } }).destination, target);
});

test('new tower interrupts a deep order, retreats infantry and scout, then releases them when destroyed', async t => {
  const step = battle(t);
  const dog = unit('dog', 'attack_dog');
  await step(1, { units: [...wave, dog], buildings: [yard, base] });
  const units = [...wave, dog].map(u => ({
    ...u,
    position: { x: u.id === 'pk0' ? 1000 : 1520, y: 1200 },
    movement: { state: 'moving', target: { x: 2120, y: 1200 } } as const,
  }));
  const actions = await step(2, { units, buildings: [yard, tower] });
  for (const u of units.filter(u => u.kind !== 'javelin')) {
    const move = actions.find(a => a.unitId === u.id);
    assert.ok(move?.type === 'move' && move.target && move.task?.id === 'tower-retreat');
    assert.ok(distance(move.target, target) > rush.tower.radius && move.target.x < target.x);
  }
  const resume = await step(3, {
    units: wave,
    buildings: [yard, base, { ...tower, health: { current: 0, max: 1000 } }],
  });
  assert.equal(resume.filter(a => a.type === 'move' && a.task?.source === 'wave-1/attack').length, 9);
});

test('stage outside the tower, commit healthy javelins together, lock, withdraw on casualties', async t => {
  const step = battle(t);
  const buildings = [yard, tower];
  const march = await step(1, { buildings, units: wave });
  assert.equal(march.length, 9);
  const staging = new Set<number>();
  for (const a of march) {
    assert.ok(a.type === 'move' && a.target && a.task?.id === 'tower-stage');
    assert.ok(clearance(origin, a.target, target) >= rush.tower.radius);
    staging.add(Math.round(a.target.y));
  }
  assert.ok(staging.size >= 5);
  const ring = wave.map(u => ({
    ...u,
    position: { x: 1285, y: 1200 },
    stance: 'hold_ground' as const,
    alternateMode: false,
  }));
  const split = [...ring.slice(0, 7), ...wave.slice(7)];
  assert.ok((await step(2, { buildings, units: split })).every(a => a.task?.id === 'tower-stage'));
  const assault = await step(3, { buildings, units: ring });
  assert.equal(assault.length, 4);
  for (const a of assault) {
    assert.ok(a.type === 'move' && a.target && a.unitId.startsWith('j'));
    assert.ok(Math.abs(distance(a.target, target) - rush.firingDistance.javelin) < 1);
  }
  const near = ring.map(u => (u.kind === 'javelin' ? { ...u, position: { x: 1500, y: 1200 } } : u));
  const firing = await step(4, { buildings, units: near });
  assert.equal(firing.filter(a => a.type === 'set_mode' && a.alternate).length, 4);
  const hurt = near.map(u => ({ ...u, health: { current: ['j0', 'j1'].includes(u.id) ? 40 : 100, max: 100 } }));
  const retreat = await step(5, { buildings, units: hurt });
  assert.equal(retreat.filter(a => a.type === 'move' && a.task?.id === 'tower-retreat').length, 4);
});

test('use a flank for exposed power beyond a tower, never walk the straight line across its range', async t => {
  const step = battle(t);
  const danger = { ...tower, position: { x: 1340, y: 1200 } };
  const power = { ...tower, id: 'p', typeId: 'power_plant', position: { x: 1750, y: 1200 } };
  const buildings = [yard, danger, power];
  const actions = await step(1, { buildings, units: wave });
  const turn = actions.find(a => a.unitId === 'pk2');
  assert.ok(turn?.type === 'move' && turn.target && Math.abs(turn.target.y - origin.y) > 150);
  assert.ok(clearance(origin, turn.target, danger.position) >= rush.tower.radius);
  assert.ok(distance(turn.target, power.position) < distance(origin, power.position));
  let position = turn.target;
  for (let n = 2; n < 10 && distance(position, power.position) > 125; n++) {
    const units = wave.map(u => ({ ...u, position, stance: 'hold_ground' as const }));
    const move = (await step(n, { units, buildings })).find(a => a.unitId === 'pk2');
    assert.ok(move?.type === 'move' && move.target);
    assert.ok(clearance(position, move.target, danger.position) >= rush.tower.radius);
    position = move.target;
  }
  assert.ok(distance(position, power.position) <= 125);
});

test('a trapped peacekeeper escapes across the gap between two towers', async t => {
  const step = battle(t);
  const second = { ...tower, id: 'second', position: { x: 1980, y: 1200 } };
  const units = [unit('pk', 'peacekeeper', { x: 1830, y: 1200 })];
  const [exit] = await step(1, { units, buildings: [yard, tower, second] });
  assert.ok(exit.type === 'move' && exit.target && exit.task?.id === 'tower-retreat');
  assert.ok(
    distance(exit.target, target) >= rush.tower.radius && distance(exit.target, second.position) >= rush.tower.radius,
  );
});

test('overlapping towers require a fourth gunner and never permit moving through both circles', async t => {
  const step = battle(t);
  const second = { ...tower, id: 'second', position: { x: 1980, y: 1200 } };
  const buildings = [yard, tower, second];
  await step(1, { buildings, units: wave });
  const ring = wave.map(u => ({ ...u, position: { x: 1285, y: 1200 }, stance: 'hold_ground' as const }));
  const short = await step(2, { buildings, units: ring.map(u => ({ ...u, available: u.id !== 'j3' })) });
  assert.deepEqual(short, []);
  const ready = await step(3, { buildings, units: ring });
  assert.equal(ready.length, 4);
  for (const a of ready) {
    assert.ok(a.type === 'move' && a.target && a.unitId.startsWith('j'));
    assert.ok(clearance(ring[0].position, a.target, second.position) >= rush.tower.radius);
  }
  const blind = await step(4, { units: ring });
  assert.equal(blind.length, 0);
  assert.ok((await step(8, { units: ring, buildings: [yard, base] })).every(a => a.task?.id !== 'tower-retreat'));
});

test('a tower missing from fog is retained until a sustained perimeter check', () => {
  const intel = new Intelligence();
  const check = (n: number, changes: Partial<Snapshot>) => intel.update(snapshot(n, changes), origin).towers;
  assert.equal(check(1, { buildings: [yard, tower] }).length, 1);
  assert.equal(check(80, {}).length, 1);
  const units = [unit('pk', 'peacekeeper', { x: 1285, y: 1200 })];
  assert.equal(check(81, { units }).length, 1);
  assert.equal(check(84, { units }).length, 1);
  assert.equal(check(85, { units }).length, 0);
});

test('nearby armor breaks a building lock and permits it again once clear', async t => {
  const step = battle(t);
  await step(1, { units: wave, buildings: [yard, base] });
  const units = wave.map(u => ({
    ...u,
    position: { x: 1500, y: 1200 },
    alternateMode: u.kind === 'javelin',
    stance: 'hold_ground' as const,
  }));
  const alarm = await step(2, { units, buildings: [yard, base], enemies: [vehicle(1650)] });
  assert.equal(alarm.filter(a => a.type === 'set_mode' && !a.alternate).length, 4);
  const clear = await step(3, { units: units.map(u => ({ ...u, alternateMode: false })), buildings: [yard, base] });
  assert.equal(clear.filter(a => a.type === 'set_mode' && a.alternate).length, 4);
});

for (const config of suite.cases)
  test('two production queues, four mixed waves and deterministic replay · ' + config.name, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'ra3-rush-'));
    t.after(() => rm(dir, { recursive: true }));
    const rows: Recording[] = [];
    const result = await runMatch(entry, config.name, { config, seed: suite.seed, write: row => rows.push(row) });
    assert.equal(result.outcome, 'goal_met', JSON.stringify(result));
    assert.equal(result.credits, 0);
    assert.equal(result.units, 37);
    const frames = rows.filter((r): r is Step => !('type' in r)).map(s => s.snapshot);
    assert.ok(
      frames.some(
        s =>
          s.producers.length === 2 &&
          s.producers.every(p => p.queue?.length === 1) &&
          s.economy.power?.generated === s.economy.power?.consumed,
      ),
    );
    const actions = rows.flatMap(r =>
      'type' in r && r.type === 'arbitration'
        ? r.trace.candidates.filter(c => c.selected).map(c => ({ time: r.trace.validatedAt, a: c.action }))
        : [],
    );
    assert.deepEqual(
      actions.filter(({ a }) => a.type === 'build' || a.type === 'place').map(({ a }) => 'kind' in a && a.kind),
      Array(4).fill('barracks'),
    );
    const train = actions.flatMap(({ a }) => (a.type === 'train' ? [a.kind] : []));
    assert.equal(train[0], 'attack_dog');
    assert.equal(train.length, 37);
    assert.ok(actions.find(({ a }) => a.task?.id === 'scout')!.time <= 20000);
    assert.ok(actions.find(({ a }) => a.task?.source === 'wave-1/attack')!.time <= 55000);
    const file = join(dir, 'rush.jsonl');
    await writeFile(file, rows.map(r => JSON.stringify(r)).join('\n'));
    const launches: string[] = [];
    let matched = 0;
    await replay(entry, file, f => {
      if (f.matchesRecording) matched++;
      for (const log of f.logs.filter(l => l.includes('出击'))) {
        const name = log.split(' ')[0];
        const ids = f.squads!.find(g => g.id === name)!.memberIds;
        const kinds = frames[f.sequence - 1].units.filter(u => ids.includes(u.id)).map(u => u.kind);
        assert.equal(kinds.filter(k => k === 'peacekeeper').length, 5);
        assert.equal(kinds.filter(k => k === 'javelin').length, 4);
        launches.push(name);
      }
    });
    assert.equal(matched, config.frames);
    assert.deepEqual(launches, ['wave-1', 'wave-2', 'wave-3', 'wave-4']);
  });

test('first dog, alternate barracks after refusal, late confirmation, casualties and queue budget', () => {
  const plan = new Training();
  const dog = plan.step(snapshot(1), true).action!;
  assert.ok(dog.type === 'train' && dog.kind === 'attack_dog' && dog.buildingId === 'a');
  plan.feedback({ id: 'a', status: 'rejected', action: dog });
  const alternate = plan.step(snapshot(2), true).action!;
  assert.ok(alternate.type === 'train' && alternate.kind === 'attack_dog' && alternate.buildingId === 'b');
  for (const status of ['submitted', 'unknown', 'confirmed'] as const)
    plan.feedback({ id: 'b', status, action: alternate });
  const seen = [unit('dog', 'attack_dog'), ...wave.slice(0, 5)];
  plan.step(snapshot(3, { units: seen }), true);
  const next = plan.step(snapshot(4), true).action!;
  assert.ok(next.type === 'train' && next.kind === 'javelin');
  const economy = { ...snapshot(5).economy, credits: 340, remainingQueueCost: 150 };
  assert.equal(plan.step(snapshot(5, { economy }), true).action, undefined);
  assert.equal(plan.step(snapshot(6, { producers: [{ ...producer('a'), queue: null }] }), true).action, undefined);
});

test('scout rules out a checked empty slot, remembers enemy buildings in fog and clears revisited sites', () => {
  const intel = new Intelligence();
  const slot = { x: 1100, y: 1200, slot: 3, z: 210 };
  const map = { ...terrain, landmarks: { starts: [...terrain.landmarks!.starts, slot], oreNodes: [] } };
  const check = (n: number, changes: Partial<Snapshot>) =>
    intel.update(snapshot(n, { terrain: map, ...changes }), origin);
  assert.equal(check(1, {}).scout?.x, slot.x);
  const units = [unit('dog', 'attack_dog', slot)];
  check(2, { units });
  assert.equal(check(4, { units }).scout?.x, target.x);
  const turret = { ...base, id: 'vx', typeId: '0x89AE48EA', constructionYard: false, position: { x: 1900, y: 1200 } };
  assert.deepEqual(check(5, { buildings: [yard, base, turret] }).destination, turret.position);
  assert.deepEqual(check(60, {}).destination, turret.position);
  const inspect = { units: [unit('pk', 'peacekeeper', turret.position)] };
  check(61, inspect);
  assert.deepEqual(check(63, inspect).destination, base.position);
  assert.notEqual(
    check(64, { buildings: [yard, { ...base, health: { current: 0, max: 4000 } }] }).destination?.x,
    slot.x,
  );
});

test('initial deployment, no partial launch, local defense, no recall after 90 s, manual release and final survivors', async t => {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  const step = async (n: number, changes: Partial<Snapshot>) =>
    (await bot.step({ snapshot: snapshot(n, changes), results: [] })).actions;
  const deploy = await step(1, {
    yards: [],
    structures: [],
    buildings: [],
    producers: [],
    deployment: [{ id: 'mcv', position: origin, available: true }],
  });
  assert.equal(deploy[0].type, 'deploy');
  const source = (a: Action) => a.task?.source;
  assert.ok(!(await step(2, { units: wave.slice(0, 8) })).some(a => source(a) === 'wave-1/attack'));
  const intruder = { position: { x: 980, y: 1200 }, targetKind: 'infantry' as const };
  assert.ok((await step(3, { units: wave, enemies: [intruder] })).some(a => source(a) === 'wave-1/defend'));
  const launch = await step(4, { units: wave, buildings: [yard, base] });
  assert.equal(launch.filter(a => source(a) === 'wave-1/attack').length, 9);
  const next = await step(200, {
    units: [...wave, unit('new', 'peacekeeper')],
    manualUnits: ['pk0'],
    enemies: [intruder],
  });
  assert.ok(!next.some(a => 'unitId' in a && a.unitId === 'pk0'));
  assert.ok(next.some(a => source(a) === 'wave-1/attack'));
  assert.ok(next.some(a => source(a) === 'wave-2/defend'));
  const finish = await step(201, { units: [unit('new', 'peacekeeper')], producers: [], yards: [], structures: [] });
  assert.ok(finish.some(a => source(a) === 'wave-2/attack'));
});

test('attack preferences respect infantry and armor, native without weapon modes still uses stances', async t => {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  const enemies = (['infantry', 'vehicle'] as const).map((targetKind, i) => ({
    id: targetKind,
    playerId: 2,
    targetKind,
    position: { x: 1550 + i * 15, y: 1200 },
    health: { current: 50, max: 50 },
  }));
  await bot.step({ snapshot: snapshot(1, { units: wave }), results: [] });
  const units = wave.map(u => ({ ...u, position: { x: 1450, y: 1200 } }));
  const direct = await bot.step({
    snapshot: snapshot(2, {
      source: 'demo',
      units,
      enemies,
      capabilities: { ...snapshot(1).capabilities, directAttack: true },
    }),
    results: [],
  });
  const attacks = direct.actions.filter(a => a.type === 'attack');
  assert.equal(attacks.length, 9);
  for (const attack of attacks) assert.equal(attack.targetId, attack.unitId.startsWith('pk') ? 'infantry' : 'vehicle');
  const native = await bot.step({
    snapshot: snapshot(3, { enemies, units: units.map(u => ({ ...u, stance: 'guard' })) }),
    results: [],
  });
  assert.ok(!native.actions.some(a => a.type === 'attack'));
  assert.equal(native.actions.filter(a => a.type === 'set_stance').length, 9);
  const stance = native.actions.find(a => a.type === 'set_stance')!;
  assert.equal(stance.stance, 'hold_ground');
  const next = await bot.step({
    snapshot: snapshot(4, { units: wave.map(u => ({ ...u, stance: 'guard' })) }),
    results: [{ id: 'stance', action: stance, status: 'rejected' }],
  });
  const aggressive = next.actions.find(a => a.type === 'set_stance' && a.unitId === stance.unitId);
  assert.ok(aggressive?.type === 'set_stance' && aggressive.stance === 'aggressive');
  const retry = await bot.step({
    snapshot: snapshot(5, { units: wave.map(u => ({ ...u, stance: 'guard' })) }),
    results: [{ id: 'next', action: aggressive, status: 'rejected' }],
  });
  assert.ok(retry.actions.some(a => a.type === 'move' && a.unitId === stance.unitId));
});

const direct = { ...snapshot(1).capabilities, directAttack: true, directBuildingAttack: true };
const full = { current: 100, max: 100 };
const nativeWave = wave.map((u, i) => ({
  ...u,
  id: String(100 + i),
  health: full,
  directAttack: true,
  alternateMode: false,
}));
const enemyYard = { ...base, id: '210', health: full };
const enemyRifle = { ...gunman, id: '220' };
const truck = { ...vehicle(1650), id: '230', health: full };
const directView = { capabilities: direct, buildings: [yard, enemyYard] };
const report = (action: Action, status: Step['results'][number]['status']) => ({ id: 'command', action, status });

test('peacekeepers and scout focus a dangerous infantry target, then switch on a new threat or refusal', async t => {
  const step = battle(t);
  await step(1, { ...directView, units: nativeWave });
  const pk = { ...nativeWave[0], position: breacher.position };
  const dog = { ...pk, kind: 'attack_dog' as const, id: '109' };
  const units = [pk, { ...pk, id: '101', position: { x: 1560, y: 1210 } }, dog];
  const engineer = { ...enemyRifle, typeId: '0x20DBDFCC', position: { x: 1570, y: 1210 } };
  const buster = { ...enemyRifle, id: '221', typeId: '0x7D0549DD', position: { x: 1570, y: 1240 } };
  const warrior = { ...enemyRifle, id: '222', typeId: '0x0FB02C55', position: { x: 1570, y: 1280 } };
  const hero = { ...warrior, id: '223', typeId: '0x6586A5A0', position: { x: 1570, y: 1340 } };
  const enemies = [engineer, buster, warrior, hero];
  const shots = await step(2, { ...directView, units, enemies });
  assert.equal(shots.length, 3);
  assert.ok(shots.every(a => a.type === 'attack' && a.targetId === warrior.id));
  const feedback = shots.map(a => report(a, 'confirmed'));
  const hidden = { ...hero, position: buster.position, targetable: false };
  const hold = await step(3, { ...directView, units, enemies: [hidden, warrior, engineer, buster] }, feedback);
  assert.deepEqual(hold, []);
  const close = { ...hero, position: buster.position };
  const switchTo = await step(4, { ...directView, units, enemies: [warrior, close] });
  assert.equal(switchTo.length, 3);
  assert.ok(switchTo.every(a => a.type === 'attack' && a.targetId === hero.id));
  const [next] = await step(5, { ...directView, units: [pk], enemies: [engineer, close, buster] }, [
    report(switchTo.find(a => a.unitId === pk.id)!, 'rejected'),
  ]);
  assert.ok(next.type === 'attack' && next.targetId === buster.id);
});

test('a dog threatening a teammate takes precedence when returning fire during a siege', async t => {
  const step = battle(t);
  await step(1, { ...directView, units: nativeWave });
  const pk = { ...nativeWave[0], position: breacher.position };
  const ally = { ...pk, id: '101', available: false, position: { x: 1570, y: 1300 } };
  const warrior = { ...enemyRifle, typeId: '0x0FB02C55', position: { x: 1570, y: 1250 } };
  const dog = { ...enemyRifle, id: '221', typeId: '0xDDFC28DE', position: { x: 1570, y: 1320 } };
  const view = { ...directView, enemies: [warrior, dog] };
  const [first] = await step(2, { ...view, units: [pk] });
  assert.ok(first.type === 'attack' && first.targetId === warrior.id);
  const hit = { ...pk, health: { ...full, current: 80 } };
  const [shot] = await step(3, { ...view, units: [hit, ally] }, [report(first, 'confirmed')]);
  assert.ok(shot.type === 'attack' && shot.task?.id === 'under-fire' && shot.targetId === dog.id);
});

test('equal infantry threats share a wounded target and break ties by ID across firing positions', async t => {
  const step = battle(t);
  await step(1, { ...directView, units: nativeWave });
  const units = nativeWave.slice(0, 2).map((u, i) => ({ ...u, position: { x: 1570, y: 1200 + i * 80 } }));
  const other = { ...enemyRifle, id: '221', position: { x: 1570, y: 1180 } };
  const wounded = { ...other, health: { ...full, current: 30 } };
  for (const [i, enemy] of [other, wounded].entries()) {
    const shots = await step(2 + i, { ...directView, units, enemies: [enemy, enemyRifle] });
    assert.equal(shots.length, 2);
    assert.ok(shots.every(a => a.type === 'attack' && a.targetId === (i ? wounded.id : enemyRifle.id)));
  }
});

test('safe gunners switch from a Tengu to incoming armor, then return when the crush risk passes', async t => {
  const step = battle(t);
  await step(1, { ...directView, units: nativeWave });
  const pk = { ...nativeWave[0], position: { x: 1500, y: 1200 } };
  const gunners = nativeWave.slice(5, 7).map((u, i) => ({ ...u, position: { x: 1500, y: 1300 + i * 10 } }));
  const parked = { ...truck, position: { x: 1500, y: 1440 }, health: { ...full, current: 5 } };
  const tengu = { ...truck, id: '231', typeId: '0xC3986ED4', position: { x: 1640, y: 1300 } };
  const view = (x: number) => ({
    ...directView,
    units: [pk, ...gunners],
    enemies: [parked, tengu, { ...vehicle(x), id: '232', typeId: '0xCEB7DA1F', health: full }],
  });
  const shots = (await step(2, view(1680))).filter(a => a.type === 'attack');
  assert.equal(shots.length, 2);
  assert.ok(shots.every(a => a.targetId === tengu.id));
  const cover = await step(
    3,
    view(1630),
    shots.map(a => report(a, 'confirmed')),
  );
  assert.ok(cover.some(a => a.unitId === pk.id && a.task?.id === 'dodge'));
  const missiles = cover.filter(a => a.type === 'attack');
  assert.equal(missiles.length, 2);
  assert.ok(missiles.every(a => a.targetId === '232'));
  const resume = await step(
    4,
    view(1650),
    missiles.map(a => report(a, 'confirmed')),
  );
  assert.equal(resume.filter(a => a.type === 'attack' && a.targetId === tengu.id).length, 2);
});

test('cover a busy teammate against the earliest reachable collision, even with two vehicles in the lane', async t => {
  const step = battle(t);
  await step(1, { ...directView, units: nativeWave });
  const units = [
    { ...nativeWave[0], position: { x: 1500, y: 1200 }, available: false },
    { ...nativeWave[5], position: { x: 1500, y: 1300 } },
    { ...nativeWave[6], position: { x: 1440, y: 1300 } },
  ];
  const view = (tankX: number, minerX: number) => ({
    ...directView,
    units,
    enemies: [
      { ...vehicle(minerX), id: '230', health: { ...full, current: 5 } },
      { ...vehicle(1560, 1410), id: '231', typeId: '0xC3986ED4', health: full },
      { ...vehicle(tankX), id: '232', typeId: '0xCEB7DA1F', health: full },
    ],
  });
  await step(2, view(1680, 1610));
  // The tank reaches the danger margin in 650 ms and the nearer truck in 750 ms.
  // The second gunner can only reach the truck and the stationary Tengu.
  const shots = await step(3, view(1630, 1600));
  assert.deepEqual(
    shots.filter(a => a.type === 'attack').map(a => [a.unitId, a.targetId]),
    [
      ['105', '232'],
      ['106', '230'],
    ],
  );
});

test('native gunners switch off lasers and focus the same harvester, then reacquire a live target', async t => {
  const step = battle(t);
  await step(1, { ...directView, units: nativeWave });
  const gunners = nativeWave.slice(5).map((u, i) => ({ ...u, position: { x: 1500, y: 1170 + i * 20 } }));
  const other = { ...truck, id: '231', position: { x: 1650, y: 1170 } };
  const tank = { ...vehicle(1600), id: '232', typeId: 'tank', health: full };
  const view = { ...directView, units: gunners, enemies: [other, tank, truck, enemyRifle] };
  const unlock = await step(2, { ...view, units: gunners.map(u => ({ ...u, alternateMode: true })) });
  assert.equal(unlock.length, 4);
  assert.ok(unlock.every(a => a.type === 'set_mode' && !a.alternate));
  const shots = await step(3, view);
  assert.equal(shots.length, 4);
  assert.ok(
    shots.every(
      a =>
        a.type === 'attack' &&
        a.targetId === truck.id &&
        a.playerId === 2 &&
        !a.targetType &&
        a.task?.id === 'anti-armor',
    ),
  );
  const repeat = await step(4, view, [
    report(shots[0], 'submitted'),
    report(shots[0], 'confirmed'),
    report(shots[1], 'skipped'),
  ]);
  assert.deepEqual(
    repeat.map(a => a.unitId),
    gunners.slice(1).map(u => u.id),
  );
  const lost = await step(5, { ...view, enemies: [other, { ...truck, health: { ...full, current: 0 } }] });
  assert.equal(lost.length, 4);
  assert.ok(lost.every(a => a.type === 'attack' && a.targetId === other.id));
  const distant = await step(6, { ...view, enemies: [{ ...other, position: { x: 1750, y: 1170 } }] });
  assert.equal(distant.length, 4);
  assert.ok(distant.every(a => a.type === 'set_mode' && a.alternate));
});

test('native laser attacks use the selected visible structure, preserve progress, and release on fog or refusal', async t => {
  const step = battle(t);
  const dojo = {
    ...enemyYard,
    id: '211',
    constructionYard: false,
    typeId: '0x04F32965',
    position: { x: 1675, y: 1200 },
  };
  const view = { ...directView, buildings: [yard, enemyYard, dojo] };
  await step(1, { ...view, units: nativeWave });
  const j = { ...nativeWave[5], position: { x: 1495, y: 1200 }, stance: 'hold_ground' as const };
  const [lock] = await step(2, { ...view, units: [j] });
  assert.ok(lock.type === 'set_mode' && lock.alternate);
  const units = [{ ...j, alternateMode: true }];
  const [shot] = await step(3, { ...view, units });
  assert.ok(
    shot.type === 'attack' && shot.targetType === 'building' && shot.targetId === dojo.id && shot.playerId === 2,
  );
  assert.deepEqual(await step(4, { ...view, units }, [report(shot, 'confirmed')]), []);
  const damaged = { ...dojo, health: { ...full, current: 80 } };
  assert.deepEqual(await step(18, { ...view, units, buildings: [yard, enemyYard, damaged] }), []);
  const [retry] = await step(31, { ...view, units, buildings: [yard, enemyYard, damaged] });
  assert.ok(retry.type === 'attack' && retry.targetId === dojo.id);
  const [fallback] = await step(32, { ...view, units }, [report(retry, 'rejected')]);
  assert.ok(fallback.type === 'set_stance' && fallback.stance === 'aggressive');
  const [release] = await step(33, { ...directView, units, buildings: [yard] });
  assert.ok(release.type === 'set_mode' && !release.alternate);
  const [next] = await step(34, {
    ...directView,
    units,
    buildings: [yard, enemyYard, { ...dojo, health: { ...full, current: 0 } }],
  });
  assert.ok(next.type === 'attack' && next.targetType === 'building' && next.targetId === enemyYard.id);
});

test('native Javelins preview building lock-on reach and switch back at point blank range', async t => {
  const step = battle(t);
  await step(1, { ...directView, units: nativeWave });
  const at = (n: number, gap: number, alternateMode: boolean, veterancy: 0 | 3 = 0) =>
    step(n, {
      ...directView,
      units: [{ ...nativeWave[5], position: { ...target, x: target.x - gap }, alternateMode, veterancy }],
    });
  assert.ok(!(await at(2, 251, false)).some(a => a.type === 'set_mode'));
  assert.ok((await at(3, 250, false)).some(a => a.type === 'set_mode' && a.alternate));
  assert.ok((await at(4, 250, true)).some(a => a.type === 'attack' && a.targetId === enemyYard.id));
  assert.ok((await at(5, 312.5, false, 3)).some(a => a.type === 'set_mode' && a.alternate));
  assert.ok((await at(6, 312.5, true, 3)).some(a => a.type === 'attack' && a.targetId === enemyYard.id));
  assert.ok((await at(7, 50, true)).some(a => a.type === 'attack'));
  assert.ok((await at(8, 49, true)).some(a => a.type === 'set_mode' && !a.alternate));
  assert.ok((await at(9, 49, false)).some(a => a.type === 'attack'));
});

test('native Javelins interrupt a siege when the primary missile reaches a flying or ground vehicle', async t => {
  const step = battle(t);
  await step(1, { ...directView, units: nativeWave });
  const position = { x: 1500, y: 1200 };
  for (const [i, [veterancy, airborne, gap]] of (
    [
      [0, true, 300],
      [3, true, 375],
      [3, false, 218.75],
    ] as const
  ).entries()) {
    const enemy = {
      ...truck,
      id: String(230 + i),
      typeId: '0xC3986ED4',
      position: { ...position, y: position.y + gap },
      airborne,
    };
    const gunner = { ...nativeWave[5], position, veterancy };
    const view = { ...directView, enemies: [enemy] };
    const [lower] = await step(2 + 2 * i, { ...view, units: [{ ...gunner, alternateMode: true }] });
    assert.ok(lower.type === 'set_mode' && !lower.alternate);
    const [shot] = await step(3 + 2 * i, { ...view, units: [gunner] });
    assert.ok(shot.type === 'attack' && shot.targetId === enemy.id);
  }
});

test('native peacekeepers break a building order for infantry and withdraw when critically hit', async t => {
  const step = battle(t);
  await step(1, { ...directView, units: nativeWave });
  const pk = { ...nativeWave[0], position: breacher.position };
  const [breach] = await step(2, { ...directView, units: [pk] });
  assert.ok(breach.type === 'attack' && breach.targetType === 'building');
  const hit = { ...pk, health: { ...full, current: 88 } };
  const view = {
    ...directView,
    enemies: [{ ...enemyRifle, id: '221', targetable: false, position: { x: 1570, y: 1290 } }, enemyRifle],
  };
  const [lower] = await step(3, { ...view, units: [{ ...hit, alternateMode: true }] }, [report(breach, 'confirmed')]);
  assert.ok(lower.type === 'set_mode' && !lower.alternate);
  const [shot] = await step(4, { ...view, units: [hit] });
  assert.ok(shot.type === 'attack' && shot.targetId === enemyRifle.id && shot.task?.id === 'under-fire');
  const [escape] = await step(5, { ...view, units: [{ ...pk, health: { ...full, current: 30 } }] }, [
    report(shot, 'confirmed'),
  ]);
  assert.ok(escape.type === 'move' && escape.target && distance(escape.target, enemyRifle.position) > 100);
});

test('native attack availability is per actor and target, dog only bites nearby infantry, manual control wins', async t => {
  const step = battle(t);
  await step(1, { ...directView, units: nativeWave });
  const position = { x: 1570, y: 1210 };
  const pk = { ...nativeWave[0], position };
  const dog = { ...pk, kind: 'attack_dog' as const, id: '109' };
  const units = [pk, { ...pk, id: '101', directAttack: false }, { ...pk, id: '102' }, dog];
  const view = { ...directView, units, manualUnits: ['102'], enemies: [enemyRifle] };
  const shot = await step(2, view);
  assert.deepEqual(
    shot.filter(a => a.type === 'attack').map(a => a.unitId),
    [pk.id, dog.id],
  );
  assert.ok(shot.some(a => a.unitId === '101' && a.type === 'set_stance'));
  assert.ok(!shot.some(a => a.unitId === '102'));
  const blocked = await step(3, { ...view, enemies: [], capabilities: { ...direct, directBuildingAttack: false } });
  assert.ok(!blocked.some(a => a.type === 'attack'));
  const untrusted = await step(4, { ...view, enemies: [{ ...enemyRifle, targetKind: undefined }], buildings: [yard] });
  assert.ok(!untrusted.some(a => a.type === 'attack'));
});

test('native dodge and tower retreat preempt targeted attacks, safe rear gunners can still shoot', async t => {
  const step = battle(t);
  await step(1, { ...directView, units: nativeWave });
  const pk = { ...nativeWave[0], position: { x: 1500, y: 1200 } };
  const gunner = { ...nativeWave[5], position: { x: 1500, y: 1320 } };
  const [dodge, cover] = await step(2, {
    ...directView,
    units: [pk, gunner],
    enemies: [{ ...truck, position: { x: 1550, y: 1200 } }],
  });
  assert.ok(dodge.type === 'move' && dodge.unitId === pk.id && dodge.task?.id === 'dodge');
  assert.ok(cover.type === 'attack' && cover.unitId === gunner.id && cover.targetId === truck.id);
  const [leave] = await step(3, {
    ...directView,
    units: [gunner],
    buildings: [yard, { ...tower, id: '212', health: full, position: { x: 1680, y: 1320 } }],
  });
  assert.ok(leave.type === 'move' && leave.task?.id === 'tower-retreat');
});

test('native cleanup attacks a power plant inside tower coverage after the final approach', async t => {
  const step = battle(t);
  await step(1, { ...directView, units: nativeWave });
  const units = [{ ...nativeWave[5], position: survivors[0].position }];
  const power = { ...plant, id: '213' };
  const view = {
    ...directView,
    units,
    buildings: [yard, { ...tower, id: '212', health: full }, power, { ...enemyYard, health: { ...full, current: 0 } }],
  };
  await step(2, view);
  const [approach] = await step(16, view);
  assert.ok(approach.type === 'move' && approach.target && approach.task?.id === 'cleanup');
  const j = { ...units[0], position: approach.target };
  const [lock] = await step(17, { ...view, units: [j] });
  assert.ok(lock.type === 'set_mode' && lock.alternate);
  const [fire] = await step(18, { ...view, units: [{ ...j, alternateMode: true }] });
  assert.ok(
    fire.type === 'attack' &&
      fire.targetType === 'building' &&
      fire.targetId === power.id &&
      fire.task?.id === 'cleanup',
  );
});

test('approach firing arcs, redirect deep moves and stop chasing once in range', async t => {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  await bot.step({ snapshot: snapshot(1, { units: wave }), results: [] });
  const enemies = [{ id: 'foe', playerId: 2, position: { x: 1460, y: 1200 } }];
  const step = async (n: number, units: Unit[]) =>
    (
      await bot.step({
        snapshot: snapshot(n, { units, enemies }),
        results: [],
      })
    ).actions.filter(a => a.type === 'move');
  const marching = (x: number) =>
    wave.map(u => ({ ...u, position: { x, y: 1200 }, movement: { state: 'moving', target } as const }));
  for (const [n, x] of [
    [2, 1150],
    [3, 1360],
  ]) {
    const moves = await step(n, marching(x));
    assert.equal(moves.length, 9);
    for (const move of moves) {
      assert.ok(move.target && move.target.x < enemies[0].position.x);
      const radius = move.unitId.startsWith('pk') ? 110 : 180;
      assert.ok(Math.abs(distance(move.target, enemies[0].position) - radius) < 1);
    }
  }
  const stopped = wave.map(u => ({ ...u, position: { x: 1360, y: 1200 } }));
  assert.equal((await step(4, stopped)).length, 0);
  assert.equal(
    (
      await step(
        5,
        stopped.map(u => ({ ...u, stance: 'hold_ground' })),
      )
    ).length,
    0,
  );
});

test('only hit peacekeepers raise shields, then resume fire even under sustained damage', async t => {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  const step = async (n: number, hp: number, alternateMode: boolean, available = true) => {
    const units = wave.map(u => ({
      ...u,
      alternateMode: u.id === 'pk0' && alternateMode,
      available: u.id !== 'pk0' || available,
      health: { current: u.id === 'pk0' ? hp : 100, max: 100 },
    }));
    return (await bot.step({ snapshot: snapshot(n, { units }), results: [] })).actions.filter(
      a => a.type === 'set_mode',
    );
  };
  assert.deepEqual(await step(1, 95, false), []);
  assert.deepEqual(await step(2, 75, false, false), []);
  const up = await step(3, 75, false);
  assert.deepEqual(
    up.map(a => [a.unitId, a.alternate]),
    [['pk0', true]],
  );
  assert.deepEqual(await step(4, 65, true), []);
  assert.deepEqual(
    (await step(7, 55, true)).map(a => [a.unitId, a.alternate]),
    [['pk0', false]],
  );
  assert.deepEqual(await step(8, 45, false), []);
  assert.equal((await step(15, 35, false))[0]?.alternate, true);
});

test('javelins lock visible buildings from range and restore missiles after losing sight', async t => {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  const step = async (n: number, units: Unit[], visible = true, results: Step['results'] = []) =>
    (await bot.step({ snapshot: snapshot(n, { units, buildings: visible ? [yard, base] : [yard] }), results })).actions;
  const approach = wave.map(u => ({ ...u, alternateMode: false }));
  assert.ok(!(await step(1, approach)).some(a => a.type === 'set_mode'));
  const near = approach.map(u => ({ ...u, position: { x: 1500, y: 1200 } }));
  const modes = (await step(2, near)).filter(a => a.type === 'set_mode');
  assert.equal(modes.length, 4);
  assert.ok(modes.every(a => a.unitId.startsWith('j') && a.alternate));
  const locked = near.map(u => ({ ...u, alternateMode: u.kind === 'javelin' }));
  const shooting = await step(3, locked);
  assert.ok(!shooting.some(a => 'unitId' in a && a.unitId.startsWith('j')));
  const release = await step(4, locked, false);
  assert.equal(release.filter(a => a.type === 'set_mode' && !a.alternate).length, 4);
  const retry = await step(5, near, true, [{ id: 'failed', action: modes[0], status: 'rejected' }]);
  assert.ok(!retry.some(a => a.type === 'set_mode' && a.unitId === modes[0].unitId));
  assert.ok(
    !(
      await step(
        6,
        near.map(u => ({ ...u, alternateMode: undefined })),
      )
    ).some(a => a.type === 'set_mode'),
  );
});

test('split ranks wait locally for support, then resume and steer around a failed approach', async t => {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  const start = await bot.step({ snapshot: snapshot(1, { units: wave, buildings: [yard, base] }), results: [] });
  const order = start.actions.find(a => a.type === 'move' && a.unitId === 'pk0');
  assert.ok(order?.type === 'move' && order.target);
  const front = {
    ...wave[0],
    position: { x: 1200, y: 1200 },
    movement: { state: 'moving', target: order.target },
  } as const;
  const close = await bot.step({ snapshot: snapshot(2, { units: [front, ...wave.slice(1)] }), results: [] });
  const slow = close.actions.find(a => a.type === 'move' && a.unitId === 'pk0');
  assert.ok(slow?.type === 'move' && slow.target && slow.target.x === 1270);
  const together = wave.map(u => ({ ...u, position: front.position }));
  const resumed = await bot.step({ snapshot: snapshot(3, { units: together }), results: [] });
  const resumedMove = resumed.actions.find(a => a.type === 'move' && a.unitId === 'pk0');
  assert.ok(resumedMove?.type === 'move' && resumedMove.target && resumedMove.target.x < target.x);
  assert.ok(Math.abs(distance(resumedMove.target, target) - rush.firingDistance.peacekeeper) < 1);
  const detour = await bot.step({
    snapshot: snapshot(4, {
      units: [{ ...front, movement: { state: 'failed', target: order.target } }, ...together.slice(1)],
    }),
    results: [],
  });
  const alternative = detour.actions.find(a => a.type === 'move' && a.unitId === 'pk0');
  assert.ok(alternative?.type === 'move' && alternative.target && distance(alternative.target, order.target) > 30);
  assert.ok(Math.abs(distance(alternative.target, target) - rush.firingDistance.peacekeeper) < 1);
});
