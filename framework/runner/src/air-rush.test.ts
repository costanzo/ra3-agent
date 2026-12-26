import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { configureAgent } from '../../runtime/src';
import { externalProfile } from '../../runtime/src/bot/manager';
import type { Recording } from '../../runtime/src/bot/protocol';
import type { Intent } from '../../runtime/src/core/contracts';
import { replay } from '../../runtime/src/bot/replay';
import {
  alliedProtocols,
  canSelectProtocol,
  selectProtocol,
  createWorld,
  unitActionReason,
  type Action,
  type Aircraft,
  type Snapshot,
  type Structure,
  type Unit,
  type CommandResult,
} from '@ra3-agent/sdk';
import { BotProcess } from '../../runtime/src/bot/process';
import { layout } from '../../runtime/src/bot/scenario-config';
import { Scheduler } from '../../runtime/src/bot/scheduler';
import { AirWing } from '../../examples/allied-air-rush/src/air';
import { Threats } from '../../examples/allied-air-rush/src/threats';
import { Base } from '../../examples/allied-air-rush/src/economy';
import { readFrame, sendIntent } from '../../runtime/src/adapters/bridge-adapter';
import { snapshotForBot, toIntent, validAction } from '../../runtime/src/bot/actions';
import type { Feed } from '../../runtime/src/feed';
import { CommandExecutor } from '../../runtime/src/core/command-executor';
import { UnitRoleManager } from '../../runtime/src/core/managers/unit-role-manager';

const entry = resolve('examples/allied-air-rush/dist/bot.cjs');
const { origin, terrain } = layout(
  { name: 'air', map: 'plain', credits: 10000, income: 0, frames: 600, events: [], spawn: 1 },
  42,
);
const health = { current: 350, max: 350 };
const plane: Aircraft = {
  id: '40',
  kind: 'vindicator',
  position: origin,
  health,
  available: true,
  directAttack: true,
  canReturn: true,
};
const enemy = {
  id: '201',
  playerId: 2,
  typeId: '0xC3986ED4',
  targetKind: 'vehicle' as const,
  health,
  position: { x: 1640, y: 1200, z: 210 },
};
const headquarters = {
  ownership: 'local',
  id: '10',
  position: origin,
  typeId: '0x61A093F6',
  constructionYard: true,
} as const;
const factory = { ...enemy, id: '301', ownership: 'enemy', typeId: '0xA689B39A', constructionYard: false } as const;
const costs = { power_plant: 800, barracks: 500, refinery: 2000, airfield: 1000 };
const tuition = { attack_dog: 200, peacekeeper: 200, javelin: 300 };
const line = { id: '20', available: true, costs: tuition, queue: [] };
const strip = { id: '25', available: true, costs: { vindicator: 1200 }, queue: [] };
const wave: Unit[] = Array.from({ length: 9 }, (_, i) => ({
  kind: i < 5 ? 'peacekeeper' : 'javelin',
  id: String(i + 70),
  position: origin,
  available: true,
  health,
  directAttack: true,
  stance: 'aggressive',
  alternateMode: false,
}));
const buildings: Structure[] = ['barracks', 'barracks', 'power_plant', 'airfield', 'refinery'];
function snapshot(n: number, patch: Partial<Snapshot> = {}): Snapshot {
  return {
    source: 'native',
    mode: 'control',
    matchId: 'air',
    sequence: n,
    capturedAt: n * 250,
    terrain,
    capabilities: {
      canBuild: true,
      canTrain: true,
      canControl: true,
      directAttack: true,
      directBuildingAttack: true,
      moveTo: true,
    },
    roster: { self: { id: 1, unitsComplete: true }, enemies: [{ id: 2 }], allies: [] },
    yards: [{ id: '10', position: origin, available: true, costs, queue: [] }],
    constructionComplete: true,
    units: wave,
    aircraft: [plane],
    observedUnits: [],
    buildings: [headquarters, factory],
    enemies: [enemy],
    structures: buildings.map(kind => ({ kind, position: origin })),
    producers: [line, strip],
    economy: {
      complete: true,
      credits: 1600,
      remainingQueueCost: 0,
      power: { generated: 150, consumed: 150 },
      owned: { peacekeeper: 5, javelin: 4 },
      queued: { peacekeeper: 0, javelin: 0 },
    },
    ...patch,
  };
}

const aviation = alliedProtocols.advancedAeronautics;
const ownedAviation = { id: aviation, name: '先进航空学', state: 'passive' } as const;
const offered = { protocolPoints: 1, protocols: [], selectableProtocols: Object.values(alliedProtocols) };

test('built air bot opens on 10000, moves 5+4 and fields two bombers without mining income', async t => {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  const scheduler = new Scheduler();
  const structures: Snapshot['structures'][number][] = [];
  const aircraft: Aircraft[] = [],
    units: Unit[] = [];
  let purchases = 0;
  let credits = 10000,
    seqId = 50,
    firstJet = Infinity;
  let build: { order: Extract<Action, { type: 'build' | 'place' }>; finish: number } | undefined;
  const training = new Map<string, { kind: Unit['kind'] | 'vindicator'; finish: number }>();
  const march = new Set<string>();
  let results: CommandResult[] = [];
  for (let n = 1; n <= 420; n++) {
    for (const [id, job] of training)
      if (n >= job.finish) {
        const unitId = String(seqId++);
        if (job.kind === 'vindicator') {
          firstJet = Math.min(n, firstJet);
          aircraft.push({ ...plane, id: unitId, position: structures.find(b => b.kind === 'airfield')!.position });
        } else
          units.push({
            id: unitId,
            kind: job.kind,
            position: origin,
            health,
            available: true,
            stance: 'aggressive',
            directAttack: true,
          });
        training.delete(id);
      }
    const producers = structures
      .map(({ kind }, i) => ({ ...(kind === 'barracks' ? line : strip), id: String(i + 20), kind }))
      .filter(p => p.kind === 'barracks' || p.kind === 'airfield')
      .map(p => {
        const job = training.get(p.id);
        return { ...p, queue: job ? [job.kind] : [] };
      });
    const count = (kind: Structure) => structures.filter(s => s.kind === kind).length;
    const queue = (kind: Unit['kind']) => [...training.values()].filter(j => j.kind === kind).length;
    const owned = (kind: Unit['kind']) => units.filter(u => u.kind === kind).length;
    const s = snapshot(n, {
      ...offered,
      ...(purchases && { protocolPoints: 0, protocols: [ownedAviation], selectableProtocols: [] }),
      units,
      aircraft,
      structures,
      producers,
      enemies: [],
      buildings: [headquarters],
      yards: [
        {
          id: '10',
          available: true,
          costs,
          position: origin,
          queue: build ? [{ kind: build.order.kind, ready: n >= build.finish }] : [],
        },
      ],
      economy: {
        complete: true,
        credits,
        remainingQueueCost: 0,
        power: {
          generated: 50 + 100 * count('power_plant'),
          consumed: 25 * count('barracks') + 50 * (count('airfield') + count('refinery')),
        },
        owned: { peacekeeper: owned('peacekeeper'), javelin: owned('javelin') },
        queued: { peacekeeper: queue('peacekeeper'), javelin: queue('javelin') },
      },
    });
    const { actions } = await bot.step({ snapshot: s, results });
    const rows = scheduler.choose(
      actions,
      actions.map((_, i) => n + '/' + i),
      actions.map(() => undefined),
      s.capturedAt,
    );
    results = rows.map(r => ({
      id: r.id,
      action: r.action,
      sequence: n,
      status: r.selected ? 'confirmed' : 'skipped',
    }));
    const a = rows.find(r => r.selected)?.action;
    if (!a) continue;
    assert.ok(validAction(a));
    if (a.type === 'select_protocol') {
      assert.equal(a.protocolId, aviation);
      assert.ok(n <= 4, 'buy before the first barracks finishes');
      purchases++;
    } else if (a.type === 'build' || a.type === 'place') {
      if (a.type === 'build') {
        assert.equal(build, undefined);
        credits -= costs[a.kind as keyof typeof costs];
        build = { order: a, finish: n + (a.kind === 'refinery' ? 80 : a.kind === 'airfield' ? 60 : 40) };
      } else {
        assert.ok(build && n >= build.finish && a.kind === build.order.kind);
        structures.push({ kind: a.kind, position: a.position });
        build = undefined;
      }
    } else if (a.type === 'train') {
      assert.ok(a.kind !== 'riptide' && a.kind !== 'engineer');
      assert.ok(!training.has(a.buildingId));
      credits -= a.kind === 'vindicator' ? 1200 : tuition[a.kind];
      training.set(a.buildingId, {
        kind: a.kind,
        finish: n + (a.kind === 'vindicator' ? 60 : a.kind === 'attack_dog' ? 11 : 23),
      });
    } else if (a.type === 'move') {
      const u = units.find(u => u.id === a.unitId)!;
      if (u.kind !== 'attack_dog' && s.capturedAt <= 55000) march.add(u.id);
      if (a.target) units[units.indexOf(u)] = { ...u, position: a.target };
    }
    assert.ok(credits >= 0);
  }
  assert.deepEqual(
    structures.map(b => b.kind),
    buildings,
  );
  assert.equal(purchases, 1);
  assert.equal(march.size, 9);
  assert.ok(firstJet * 250 < 90000);
  assert.equal(aircraft.length, 2);
  assert.equal(credits, 400);
  assert.equal(units.filter(u => u.kind === 'peacekeeper').length, 5);
  assert.equal(units.filter(u => u.kind === 'javelin').length, 4);
  t.diagnostic('first aircraft ' + firstJet / 4 + 's, balance ' + credits + ', aircraft ' + aircraft.length);
});

function wing() {
  const air = new AirWing(),
    threats = new Threats();
  return {
    air,
    step(n: number, p: Partial<Snapshot> = {}) {
      const s = snapshot(n, p);
      threats.update(s);
      return air.step(s, threats);
    },
  };
}
test('flight starts only when submitted, avoids duplicate light targets and waits for a return and reload', () => {
  const { air, step } = wing();
  assert.deepEqual(step(0, { enemies: [{ ...enemy, typeId: '0x12E7D7A4' }] }), []);
  const [a] = step(1);
  assert.ok(a.type === 'attack' && a.targetId === enemy.id);
  air.feedback({ action: a, id: '1', status: 'skipped' });
  const [b] = step(2);
  assert.equal(b.type, 'attack');
  air.feedback({ action: b, id: '2', status: 'submitted' });
  const flying = { ...plane, position: { ...origin, x: 1100, z: 500 } };
  assert.deepEqual(step(10, { aircraft: [flying, { ...plane, id: '41' }] }), []);
  assert.deepEqual(step(20), []);
  assert.deepEqual(step(50), []);
  step(61);
  assert.equal(step(62)[0]?.type, 'attack');
});

test('flak on route or airborne Tengu blocks takeoff, fog during attack triggers recall, manual control wins', () => {
  const { air, step } = wing();
  const flak = { ...enemy, id: '202', typeId: '0x522BCB61', position: { ...origin, x: 1100 } };
  assert.deepEqual(step(1, { enemies: [enemy, flak] }), []);
  assert.deepEqual(step(2), []);
  assert.deepEqual(step(30, { enemies: [{ ...enemy, targetKind: undefined }] }), []);
  const [a] = step(31);
  air.feedback({ action: a, id: '3', status: 'submitted' });
  const flying = { ...plane, position: { ...origin, x: 1200, z: 420 } };
  const [recall] = step(43, { aircraft: [flying], enemies: [] });
  assert.equal(recall.type, 'return_to_base');
  air.feedback({ action: recall, id: '4', status: 'submitted' });
  assert.deepEqual(step(44, { aircraft: [flying] }), []);
  assert.deepEqual(step(45, { manualUnits: ['40'] }), []);
});

test('do not launch at hidden, airborne or dead contacts or take over a manual aircraft', () => {
  const shot = { type: 'attack', unitId: '40', playerId: 2, targetId: '201' } as const;
  assert.equal(unitActionReason(snapshot(1), shot), undefined);
  for (const target of [
    { ...enemy, targetable: false },
    { ...enemy, targetKind: undefined },
    { ...enemy, health: { current: 0, max: 100 } },
  ]) {
    assert.equal(unitActionReason(snapshot(1, { enemies: [target] }), shot), 'target_unavailable');
  }
  assert.equal(unitActionReason(snapshot(1, { manualUnits: ['40'] }), shot), 'unit_unavailable');
  assert.equal(
    unitActionReason(snapshot(1, { aircraft: [{ ...plane, canReturn: false }] }), {
      type: 'return_to_base',
      unitId: '40',
    }),
    'return_unavailable',
  );
  assert.equal(unitActionReason(snapshot(1), { type: 'move', unitId: '40', target: origin }), 'unit_unavailable');
});

test('early armor changes reinforcements, loss of power preempts training and reserves protect the first mine', () => {
  const base = new Base(() => {}),
    threats = new Threats();
  const s = snapshot(1, { structures: snapshot(1).structures.slice(0, 4) });
  threats.update(s);
  assert.equal(base.step(s, threats, false).length, 0);
  const low = snapshot(2, { economy: { ...s.economy, power: { generated: 50, consumed: 150 } } });
  const [build] = base.step(low, threats, false);
  assert.ok(build.type === 'build' && build.kind === 'power_plant');
  const denied = snapshot(3, { enemies: [{ ...enemy, typeId: '0x522BCB61' }] });
  threats.update(denied);
  assert.ok(threats.airDenied);
  const order = base.step(denied, threats, false).find(a => a.type === 'train');
  assert.equal(order?.kind, 'javelin');
});

test('a broken spearhead retreats to regroup, but does not override human orders', async t => {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  await bot.step({ snapshot: snapshot(1, { enemies: [] }), results: [] });
  const units = wave.slice(0, 7).map(u => ({ ...u, position: { x: 1430, y: 1200 } }));
  const { actions } = await bot.step({
    snapshot: snapshot(2, { units, manualUnits: ['71'], aircraft: [] }),
    results: [],
  });
  assert.ok(actions.some(a => a.type === 'move' && a.task?.id === 'regroup' && a.target!.x < 1430));
  assert.ok(!actions.some(a => 'unitId' in a && a.unitId === '71'));
  const joined = wave.map(u => ({ ...u, position: { x: 1020, y: 1200 } }));
  const resume = await bot.step({ snapshot: snapshot(3, { units: joined, enemies: [] }), results: [] });
  assert.ok(resume.logs.includes('恢复推进'));
  assert.ok(resume.actions.some(a => a.type === 'move' && a.target!.x > 1020));
});

test('native adapter maps airfield, queues, visible targets and aircraft. Attack and recall release the command lane', async () => {
  const feed: Extract<Feed, { connection: 'connected' }> = {
    connection: 'connected',
    sound: null,
    snapshotReason: null,
    status: {
      gamePhase: 'in_match',
      matchId: 'air',
      snapshotState: 'fresh',
      source: 'native',
      buildSupport: 'supported',
      gameBuild: null,
    },
    snapshot: {
      sequence: 3,
      capturedAt: new Date(1000).toISOString(),
      freshness: 'fresh',
      matchId: 'air',
      player: { id: 1, faction: 'allies', credits: 4000 },
      unitCount: 1,
      units: [
        {
          name: 'Bomber',
          typeId: '0xB74F8348',
          nativeId: 40,
          position: origin,
          health,
          nativeControl: { directAttack: true, abilities: [{ id: 'return', target: 'none', label: '返回机场' }] },
        },
      ],
      buildingCount: 2,
      buildings: [
        {
          name: 'yard',
          health,
          typeId: '0x61A093F6',
          instanceId: '10',
          position: origin,
          production: [],
          trainable: [{ typeId: '0x5B3008B7', name: 'Airfield', structure: true, cost: 1000 }],
        },
        {
          name: 'airfield',
          health,
          typeId: '0x02463532',
          instanceId: '25',
          position: origin,
          production: [{ typeId: '0xB74F8348', name: 'Bomber', state: 'producing', progress: 25 }],
          trainable: [{ typeId: '0xB74F8348', name: 'Bomber', cost: 1200 }],
        },
      ],
      enemies: [
        {
          playerId: 2,
          unitCount: 1,
          units: [
            {
              name: 'Tengu',
              typeId: enemy.typeId,
              observationId: '201',
              targetId: 201,
              health,
              targetKind: 'vehicle',
              position: enemy.position,
              localVisibility: 'visible',
            },
          ],
        },
      ],
    },
  };
  const frame = readFrame(feed, 1000, true);
  assert.ok(frame.world);
  const roles = new UnitRoleManager(() => []);
  const units = roles.forTask('external-bot', frame.world);
  assert.ok(units.claim('40'));
  units.release('40');
  const s = snapshotForBot({ frame, mode: 'control', units }, new Set(), new Set());
  assert.equal(s.units.length, 0);
  assert.deepEqual(s.aircraft, [plane]);
  assert.equal(s.structures[0].kind, 'airfield');
  assert.equal(s.economy.remainingQueueCost, 900);
  assert.equal(s.yards[0].costs.airfield, 1000);
  assert.deepEqual(s.producers[0].queue, ['vindicator']);
  const shot = { type: 'attack', unitId: '40', targetId: '201', playerId: 2 } as const;
  const recall = { type: 'return_to_base', unitId: '40' } as const;
  const fire = toIntent(shot, s, frame, 'sortie'),
    rtb = toIntent(recall, s, frame, 'recall');
  assert.ok(fire && rtb);
  const requests: unknown[] = [];
  const executor = new CommandExecutor(
    intent =>
      sendIntent(
        {
          feed,
          orderNativeUnit: async request => {
            requests.push(request);
            return { ok: true };
          },
          orderUnit: async () => assert.fail('demo order'),
          orderProduction: async () => assert.fail('production order'),
        },
        intent,
        1000,
        true,
      ),
    () => frame.world,
    () => assert.fail('submission failed'),
    () => {},
    () => 1000,
  );
  assert.ok(executor.dispatch('external-bot', fire, frame));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(executor.unitBusy('external-bot'), false);
  const next = readFrame({ ...feed, snapshot: { ...feed.snapshot!, sequence: 4 } }, 1000, true);
  assert.ok(next.world);
  const back = toIntent(recall, s, next, 'recall');
  assert.ok(back);
  // The client must see the new sequence too.
  feed.snapshot = { ...feed.snapshot!, sequence: 4 };
  assert.ok(executor.dispatch('external-bot', back, next));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(executor.unitBusy('external-bot'), false);
  assert.deepEqual(requests, [
    { matchId: 'air', unitId: 40, action: { type: 'attack', playerId: 2, targetId: 201, targetType: 'unit' } },
    { matchId: 'air', unitId: 40, action: { type: 'use_ability', abilityId: 'return', target: { type: 'none' } } },
  ]);
  roles.takeOver('40');
  assert.ok(!units.claim('40'));
  assert.equal(snapshotForBot({ frame, mode: 'control', units }, new Set(), new Set()).aircraft?.[0].available, false);
  const before = feed.snapshot!.enemies![0].units[0];
  for (const change of [{ localVisibility: 'hidden' as const }, { weaponMode: '战机形态' }]) {
    const changed = readFrame(
      {
        ...feed,
        snapshot: {
          ...feed.snapshot!,
          enemies: [{ ...feed.snapshot!.enemies![0], units: [{ ...before, ...change }] }],
        },
      },
      1000,
      true,
    );
    assert.ok(changed.world);
    assert.equal(toIntent(shot, s, changed, 'sortie'), undefined);
  }
});

test('a missile team does not run ahead of its screen or keep locking a factory when Tengu closes', async t => {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  const units = wave.map(u => ({
    ...u,
    position: { x: u.kind === 'javelin' ? 1320 : 1210, y: 1200 },
    movement: { state: 'moving' as const, target: enemy.position },
  }));
  const { actions } = await bot.step({ snapshot: snapshot(1, { units }), results: [] });
  assert.ok(actions.some(a => a.task?.id === 'screen' && a.type === 'move' && a.target!.x < 1320));
  const locked = units.map(u => ({
    ...u,
    alternateMode: u.kind === 'javelin',
    position: { x: u.kind === 'javelin' ? 1460 : 1500, y: 1200 },
    movement: undefined,
  }));
  const contact = await bot.step({ snapshot: snapshot(2, { units: locked }), results: [] });
  assert.ok(contact.actions.some(a => a.type === 'set_mode' && !a.alternate));
  assert.ok(!contact.actions.some(a => a.type === 'attack' && a.targetId === factory.id));
});

test('one bomber against scouted infantry, two against armor, no blind attack through anti-air', () => {
  const s = snapshot(1, {
    aircraft: [plane],
    buildings: [
      headquarters,
      ...[1, 2, 3].map(n => ({ ...factory, id: String(n + 7), typeId: '0x04F32965', constructionYard: n === 1 })),
    ],
    enemies: [{ ...enemy, typeId: '0x0FB02C55', targetKind: 'infantry' }],
  });
  const base = new Base(() => {}),
    threats = new Threats();
  threats.update(s);
  const pick = base.step(s, threats, false).find(a => a.type === 'train');
  assert.equal(pick?.kind, 'peacekeeper');
  const armor = snapshot(2);
  threats.update(armor);
  assert.equal(base.step(armor, threats, false).find(a => a.type === 'train')?.kind, 'vindicator');
  const airborne = snapshot(3, { enemies: [{ ...enemy, airborne: true }] });
  threats.update(airborne);
  assert.ok(threats.airDenied);
  assert.deepEqual(new AirWing().step(airborne, threats), []);
});

test('the rear rank can catch up at first contact and fire before retreating to regroup', async t => {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  const formation = (gaps: number[]) =>
    wave.map((u, i) => ({ ...u, position: { x: enemy.position.x - gaps[i], y: enemy.position.y } }));
  // First Tengu approach in 2c24d66c. Only two gunners initially within 520.
  const units = formation([449, 584, 601, 620, 634, 464, 491, 527, 569]);
  const first = await bot.step({ snapshot: snapshot(1, { units, aircraft: [] }), results: [] });
  assert.ok(first.logs.includes('首队出发'));
  assert.ok(!first.actions.some(a => a.task?.id === 'regroup'));
  const close = formation([204, 316, 337, 352, 366, 194, 221, 265, 299]);
  const fight = await bot.step({ snapshot: snapshot(2, { units: close, aircraft: [] }), results: [] });
  assert.ok(fight.actions.some(a => a.task?.id === 'anti-armor' && a.type === 'attack' && a.targetId === enemy.id));
  const survivors = close.slice(0, 7);
  for (const [i, typeId] of ['0xCEDA61FD', '0x1C2EF767', '0xA02E31D3', '0x12E7D7A4'].entries()) {
    const s = snapshot(i + 3, {
      units: survivors,
      aircraft: [],
      buildings: [headquarters],
      enemies: [{ ...enemy, typeId }],
    });
    const result = await bot.step({ snapshot: s, results: [] });
    assert.ok(!result.actions.some(a => a.task?.id === 'regroup'), typeId);
    const threats = new Threats();
    threats.update(s);
    assert.equal(threats.armorExpected, typeId === '0xA02E31D3');
  }
  const lost = await bot.step({ snapshot: snapshot(7, { units: survivors, aircraft: [] }), results: [] });
  assert.ok(lost.actions.some(a => a.task?.id === 'regroup'));
});

test('missing observations break the rearming interval and missing attack authority holds back the second bomber', () => {
  const { air, step } = wing();
  const [a] = step(1);
  air.feedback({ action: a, id: '1', status: 'submitted' });
  step(2, { aircraft: [{ ...plane, position: { ...origin, z: 500 } }] });
  step(3);
  step(30, { aircraft: [] });
  assert.deepEqual(step(45), []);
  assert.deepEqual(step(46), []);
  step(85);
  assert.equal(step(86)[0]?.type, 'attack');
  const logs: string[] = [];
  const base = new Base(line => logs.push(line)),
    threats = new Threats();
  for (const n of [1, 18]) {
    const s = snapshot(n, { aircraft: [{ ...plane, directAttack: false }] });
    threats.update(s);
    const training = base.step(s, threats, false).find(a => a.type === 'train');
    assert.equal(training?.kind, 'javelin');
  }
  assert.ok(logs.some(l => l.includes('攻击权限')));
});

test('a pair of Tengus cannot repeatedly bait the same four gunners out of their assembly point', async t => {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  const enemies = [enemy, { ...enemy, id: '202', position: { ...enemy.position, y: 1250 } }];
  const at = (x: number) => wave.map(u => ({ ...u, position: { x, y: 1200 } }));
  const push = await bot.step({ snapshot: snapshot(1, { units: at(1410), enemies, aircraft: [] }), results: [] });
  assert.ok(push.actions.some(a => a.task?.id === 'regroup'));
  const units = at(1020);
  const wait = await bot.step({ snapshot: snapshot(2, { units, enemies, aircraft: [] }), results: [] });
  assert.ok(!wait.logs.includes('恢复推进'));
  const extra = { ...units[8], id: '79' };
  const next = await bot.step({
    snapshot: snapshot(3, { units: [...units, extra], enemies, aircraft: [] }),
    results: [],
  });
  assert.ok(next.logs.includes('恢复推进'));
});

test('two bomber losses stop replacements and prolonged regrouping prompts expansion with power first', () => {
  const base = new Base(() => {}),
    threats = new Threats();
  const s = snapshot(1, { aircraft: [plane, { ...plane, id: '41' }] });
  threats.update(s);
  base.step(s, threats, true);
  const economy = { ...s.economy, credits: 4000 };
  const lost = base.step(snapshot(2, { aircraft: [], economy }), threats, true);
  assert.equal(lost.find(a => a.type === 'train')?.kind, 'javelin');
  const [power] = base.step(snapshot(62, { aircraft: [], economy }), threats, true);
  assert.ok(power.type === 'build' && power.kind === 'power_plant');
  const restored = snapshot(63, {
    aircraft: [],
    structures: [...s.structures, { kind: 'power_plant', position: power.position }],
    economy: { ...economy, power: { generated: 250, consumed: 150 } },
  });
  base.step(restored, threats, true);
  const [mine] = base.step({ ...restored, sequence: 64 }, threats, true);
  assert.ok(mine.type === 'build' && mine.kind === 'refinery');
});

test('SDK requires a native, readable, affordable, unowned protocol offered in the current snapshot', () => {
  const s = snapshot(1, offered);
  assert.deepEqual(createWorld(s).self.selectableProtocols, offered.selectableProtocols);
  assert.equal(createWorld(s).self.protocolPoints, 1);
  assert.deepEqual(createWorld(s).self.protocols, []);
  for (const protocolId of offered.selectableProtocols) {
    const action = selectProtocol(s, protocolId);
    assert.deepEqual(action, { type: 'select_protocol', protocolId });
    assert.ok(action && validAction(action));
    for (const actor of [{ unitId: '10' }, { buildingId: '10' }]) assert.ok(!validAction({ ...action, ...actor }));
  }
  assert.equal(selectProtocol(snapshot(2), aviation), undefined);
  for (const patch of [
    { source: 'demo' as const },
    { protocolPoints: 0 },
    { protocolPoints: undefined },
    { protocols: undefined },
    { protocols: [ownedAviation] },
    { selectableProtocols: undefined },
    { selectableProtocols: [alliedProtocols.highTechnology] },
  ])
    assert.equal(selectProtocol({ ...s, ...patch }, aviation), undefined);
  assert.ok(!canSelectProtocol(s, 99));
  assert.ok(!canSelectProtocol({ ...s, selectableProtocols: [99] }, 99));
  for (const protocolId of [NaN, 1.2, 0, -1, 2 ** 32]) assert.ok(!validAction({ type: 'select_protocol', protocolId }));
});

test('air rush waits for points, retries a lost turn and leaves remaining points for the player', async t => {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  const step = (n: number, patch: Partial<Snapshot>, results: CommandResult[] = []) =>
    bot.step({ snapshot: snapshot(n, { ...offered, ...patch }), results });
  const purchase = (actions: readonly Action[]) => actions.find(a => a.type === 'select_protocol');
  const first = await step(1, { protocolPoints: 0 });
  assert.equal(purchase(first.actions), undefined);
  assert.ok(first.actions.some(a => a.type === 'train'));
  const action = purchase((await step(2, {})).actions);
  assert.ok(action && action.protocolId === aviation);
  const retry = purchase((await step(3, {}, [{ id: 'p', action, status: 'skipped' }])).actions);
  assert.equal(retry?.protocolId, aviation);
  assert.equal(purchase((await step(4, {}, [{ id: 'q', action, status: 'submitted' }])).actions), undefined);
  const done = await step(5, { protocols: [ownedAviation] }, [{ id: 'q', action, status: 'confirmed' }]);
  assert.ok(done.logs.includes('已确认先进航空学'));
  assert.equal(purchase(done.actions), undefined);
  assert.equal(purchase((await step(6, {})).actions), undefined);
});

test('manual selection, rejected orders and timeouts do not stop reinforcements or spend extra points', async t => {
  for (const outcome of ['manual', 'rejected', 'unknown'] as const) {
    const bot = new BotProcess(entry);
    t.after(() => bot.end());
    const s = snapshot(1, { ...offered, protocols: outcome === 'manual' ? [ownedAviation] : [] });
    const first = await bot.step({ snapshot: s, results: [] });
    const action = first.actions.find(a => a.type === 'select_protocol');
    assert.equal(!!action, outcome !== 'manual');
    const next = await bot.step({
      snapshot: snapshot(2, offered),
      results: action && outcome !== 'manual' ? [{ id: 'p', action, status: outcome }] : [],
    });
    assert.ok(!next.actions.some(a => a.type === 'select_protocol'));
    assert.ok(next.actions.some(a => a.type === 'train'));
    assert.ok(next.actions.some(a => a.type === 'attack'));
  }
});

test('a purchase uses a separate player order, rechecks eligibility, and confirms only subsequent ownership', async () => {
  const feed: Extract<Feed, { connection: 'connected' }> = {
    connection: 'connected',
    sound: null,
    snapshotReason: null,
    status: {
      gamePhase: 'in_match',
      matchId: 'air',
      snapshotState: 'fresh',
      source: 'native',
      buildSupport: 'supported',
      gameBuild: null,
    },
    snapshot: {
      sequence: 1,
      capturedAt: new Date(1000).toISOString(),
      freshness: 'fresh',
      matchId: 'air',
      player: { id: 1, faction: 'allies', credits: 4000, ...offered },
      unitCount: 0,
      units: [],
      buildingCount: 0,
      buildings: [],
    },
  };
  const frame = readFrame(feed, 1000, true);
  assert.ok(frame.world && !frame.canControl);
  const units = new UnitRoleManager(() => []).forTask('external-bot', frame.world);
  const view = (blocked: ReadonlySet<string>) => snapshotForBot({ frame, mode: 'control', units }, blocked, new Set());
  const s = view(new Set());
  const action = selectProtocol(s, aviation);
  assert.ok(action);
  const intent = toIntent(action, s, frame, '先进航空学');
  assert.ok(intent);
  const requests: unknown[] = [];
  const client: Parameters<typeof sendIntent>[0] = {
    feed,
    orderHud: async req => {
      requests.push(req);
      return { ok: true, receipt: { sequence: 2 } };
    },
    orderNativeUnit: async () => assert.fail('native unit order'),
    orderUnit: async () => assert.fail('demo unit order'),
    orderProduction: async () => assert.fail('production order'),
  };
  const original = feed.snapshot!;
  const player = original.player;
  for (const patch of [
    { selectableProtocols: undefined },
    { selectableProtocols: [] },
    { faction: 'soviet' as const },
    { protocolPoints: 0 },
    { protocols: [ownedAviation] },
  ]) {
    feed.snapshot = { ...original, player: { ...player, ...patch } };
    const changed = readFrame(feed, 1000, true);
    assert.ok(changed.world);
    assert.equal(toIntent(action, s, changed, 'test'), undefined);
    assert.equal((await sendIntent(client, intent, 1000, true)).kind, 'unavailable');
  }
  feed.snapshot = original;
  assert.equal((await sendIntent(client, intent, 1000, false)).kind, 'unavailable');
  assert.equal((await sendIntent(client, { ...intent, matchId: 'new' }, 1000, true)).kind, 'busy');
  assert.equal(
    (await sendIntent({ ...client, feed: { ...feed, status: { ...feed.status, source: 'demo' } } }, intent, 1000, true))
      .kind,
    'unavailable',
  );
  assert.equal(requests.length, 0);
  const states: string[] = [];
  let world = frame.world;
  const executor = new CommandExecutor(
    order => sendIntent(client, order, 1000, true),
    () => world,
    () => assert.fail('rejected'),
    () => {},
    () => 1000,
    (_, update) => states.push(update.state),
  );
  assert.ok(executor.dispatch('external-bot', intent, frame));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests, [{ matchId: 'air', action: { type: 'select_protocol', protocolId: 3714862171 } }]);
  assert.ok(!executor.productionBusy && !executor.unitBusy('external-bot'));
  assert.deepEqual(view(executor.externalReservations()).selectableProtocols, []);
  world = { ...world, sequence: 2, protocolPoints: 0, selectableProtocols: [] };
  executor.reconcile();
  world = { ...world, matchId: 'new', sequence: 3, protocols: [ownedAviation] };
  executor.reconcile();
  assert.deepEqual(states, ['sending', 'submitted']);
  world = { ...world, matchId: 'air', sequence: 4 };
  executor.reconcile();
  assert.deepEqual(states, ['sending', 'submitted', 'confirmed']);
  assert.ok(!executor.externalReservations().has('protocol'));
});

test(
  'a protocol-only frame can enter control, record one purchase and replay the same decisions',
  { timeout: 10000 },
  async t => {
    const records: Recording[] = [];
    const sent: Intent[] = [];
    const profile = externalProfile(entry, row => records.push(row));
    const dir = mkdtempSync(resolve(tmpdir(), 'ra3-protocol-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    let ready!: () => void;
    let sequence = 1;
    const agent = configureAgent([profile], profile.id)(
      async intent => {
        sent.push(intent);
        return { kind: 'submitted', sequence: 3 };
      },
      status => {
        if (status.bot?.trace?.sequence === sequence || status.bot?.error) ready();
      },
    );
    t.after(() => agent.close());
    for (; sequence <= 4; sequence++) {
      const accepted = new Promise<void>(done => {
        ready = done;
      });
      if (sequence === 2) agent.setMode('control', 'air');
      agent.receive({
        matchId: 'air',
        canBuild: false,
        canTrain: false,
        canControl: false,
        world: {
          ...offered,
          source: 'native',
          matchId: 'air',
          sequence,
          capturedAt: sequence * 250,
          soldiers: new Map(),
          visibleEnemies: [],
          ...(sequence >= 3 && { protocols: [ownedAviation], selectableProtocols: [alliedProtocols.highTechnology] }),
        },
      });
      await accepted;
      assert.equal(agent.status.bot?.error, undefined);
      assert.equal(sent.length, sequence === 1 ? 0 : 1);
    }
    assert.ok('protocolId' in sent[0] && sent[0].protocolId === aviation);
    assert.ok(agent.status.bot?.logs.includes('已确认先进航空学'));
    agent.close();
    const file = resolve(dir, 'aviation.jsonl');
    writeFileSync(file, records.map(r => JSON.stringify(r)).join('\n'));
    const feedback: string[] = [];
    let count = 0;
    await replay(entry, file, (row, input) => {
      count++;
      assert.equal(row.matchesRecording, true);
      assert.equal(input.protocolPoints, 1);
      feedback.push(...row.feedback.map(f => f.status));
    });
    assert.equal(count, 4);
    assert.deepEqual(feedback, ['submitted', 'confirmed']);
  },
);
