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
      assert.ok(a.kind === 'vindicator' || a.kind === 'javelin' || a.kind === 'peacekeeper' || a.kind === 'attack_dog');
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

const dojo = { ...factory, typeId: '0x04F32965', health: { current: 1000, max: 1000 } };
const warriors = Array.from({ length: 6 }, (_, i) => ({
  ...enemy,
  targetKind: 'infantry' as const,
  typeId: '0x0FB02C55',
  id: String(501 + i),
  position: { ...enemy.position, x: 1550 + 10 * i, y: 1200 + 7 * i },
  health: { current: i === 1 ? 80 : 160, max: 160 },
}));
const advanceToDojo = { state: 'moving' as const, target: dojo.position };

test('a2d0: break siege, lower shields, focus warriors, fan out and hold missiles after losing sight', async t => {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  const units = wave.map(u => ({ ...u, position: { x: 1460, y: 1200 }, movement: advanceToDojo }));
  const step = (n: number, enemies: Snapshot['enemies'], actors: Unit[]) =>
    bot.step({
      snapshot: snapshot(n, {
        units: actors,
        enemies,
        aircraft: [],
        buildings: [headquarters, dojo],
      }),
      results: [],
    });
  const contact = await step(
    1,
    warriors,
    units.map(u => ({ ...u, alternateMode: u.id === '70' || u.id === '75' })),
  );
  assert.equal(contact.actions.filter(a => a.type === 'set_mode' && !a.alternate).length, 2);
  const fight = await step(2, warriors, units);
  const fire = fight.actions.filter(a => a.type === 'attack');
  assert.equal(fire.length, 5);
  assert.ok(fire.every(a => a.targetId === '502' && a.task?.id === 'intercept'));
  const fall = fight.actions.filter(a => a.type === 'move');
  assert.equal(fall.length, 4);
  assert.ok(fall.every(a => a.target!.x < 1460 && a.task?.id === 'protect-javelin'));
  assert.equal(new Set(fall.map(a => a.target!.y)).size, 4);
  const withdrawn = units.map(u => ({
    ...u,
    movement: undefined,
    position: u.kind === 'javelin' ? { x: 1260, y: 1200 } : u.position,
  }));
  const quiet = await step(12, [], withdrawn);
  const missile = (a: Action) => 'unitId' in a && wave.slice(5).some(u => u.id === a.unitId);
  assert.ok(!quiet.actions.some(missile));
  const safe = await step(18, [], withdrawn);
  assert.ok(safe.actions.some(a => missile(a) && a.type === 'move' && a.target!.x > 1260));
});

test('hold for an actual inbound anti-infantry sortie, still fire in range, honor manual takeover', async t => {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  const units = wave.map(u => ({ ...u, position: { x: 1260, y: 1200 }, movement: advanceToDojo }));
  const s = snapshot(1, { units, enemies: warriors, buildings: [headquarters, dojo] });
  const first = await bot.step({ snapshot: s, results: [] });
  const attack = first.actions.find(a => a.task?.id === 'sortie');
  assert.ok(attack?.type === 'attack' && warriors.some(e => e.id === attack.targetId));
  const next = await bot.step({
    snapshot: { ...s, sequence: 2, capturedAt: 500, manualUnits: ['76'] },
    results: [{ action: attack, status: 'submitted', id: '1' }],
  });
  assert.ok(next.actions.some(a => a.task?.id === 'wait-for-air' && a.type === 'move' && a.target!.x < 1260));
  assert.ok(!next.actions.some(a => 'unitId' in a && a.unitId === '76'));
  const close = await bot.step({
    snapshot: { ...s, sequence: 3, capturedAt: 750, units: units.map(u => ({ ...u, position: { x: 1460, y: 1200 } })) },
    results: [],
  });
  assert.ok(close.actions.some(a => a.task?.id === 'intercept' && a.type === 'attack'));
});

test('scout stops before the dojo and a moving column requests air cover beyond the old 430 limit', async t => {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  const dog: Unit = {
    ...wave[0],
    kind: 'attack_dog',
    id: '300',
    position: { x: 1200, y: 1200 },
    movement: advanceToDojo,
  };
  const s = snapshot(1, { enemies: [], units: [...wave, dog], buildings: [headquarters, dojo] });
  const scout = await bot.step({ snapshot: s, results: [] });
  assert.ok(scout.actions.some(a => a.task?.id === 'scout-cover' && a.type === 'move' && a.target!.x < 1200));
  assert.ok(!scout.actions.some(a => a.task?.id === 'sortie'));
  const { step } = wing();
  const units = wave.map(u => ({ ...u, position: { x: 1520, y: 1200 }, movement: advanceToDojo }));
  const distant = { ...dojo, position: { ...dojo.position, x: 2030 } };
  const onRoute = {
    units: units.map(u => ({ ...u, movement: { ...advanceToDojo, target: distant.position } })),
    enemies: [],
    buildings: [headquarters, distant],
  };
  assert.equal(step(1, { ...onRoute, buildings: [headquarters] }).length, 0);
  const [early] = step(2, onRoute);
  assert.ok(early?.type === 'attack' && early.targetId === dojo.id);
  assert.equal(step(3, { ...onRoute, units: units.map(u => ({ ...u, movement: undefined })) }).length, 0);
  assert.equal(
    step(4, {
      units: wave.map(u => ({ ...u, position: { x: 1520, y: 1200 } })),
      enemies: [],
      buildings: [headquarters, { ...dojo, health: { current: 45, max: 1000 } }],
    }).length,
    0,
  );
});

test('a2d0: low income cannot leak into peacekeepers, including while a training queue drains', () => {
  const base = new Base(() => {}),
    threats = new Threats();
  const sample = snapshot(1);
  base.step(sample, threats, false);
  const step = (n: number, credits: number, cost = 0, patch: Partial<Snapshot> = {}) => {
    const s = snapshot(n, {
      ...patch,
      economy: { ...sample.economy, owned: { peacekeeper: 1, javelin: 0 }, credits, remainingQueueCost: cost },
    });
    threats.update(s);
    return base.step(s, threats, true);
  };
  for (let n = 2; n < 25; n++) assert.deepEqual(step(n, n % 2 ? 200 : 250), []);
  assert.deepEqual(step(25, 325, 26), []);
  const [first] = step(26, 325, 25);
  assert.ok(first.type === 'train' && first.kind === 'javelin');
  const busy = { producers: [{ ...line, queue: ['peacekeeper' as const] }, strip], aircraft: [] };
  assert.deepEqual(step(27, 1499, 0, busy), []);
  const [extra] = step(28, 1500, 0, busy);
  assert.ok(extra?.type === 'train' && extra.kind === 'vindicator' && extra.task?.reserveCredits === 300);
  const adjusted = { producers: [{ ...line, costs: { ...tuition, javelin: 350 } }] };
  assert.deepEqual(step(29, 300, 0, adjusted), []);
  assert.equal(step(30, 350, 0, adjusted).find(a => a.type === 'train')?.kind, 'javelin');
});

test('count queued missiles, protect vital construction, never demand missiles from a missing barracks', () => {
  const base = new Base(() => {}),
    threats = new Threats(),
    s = snapshot(1);
  base.step(s, threats, false);
  const economy = {
    ...s.economy,
    credits: 200,
    owned: { peacekeeper: 1, javelin: 2 },
    queued: { peacekeeper: 0, javelin: 1 },
  };
  const ready = snapshot(2, { economy, producers: [line, { ...line, id: '21', queue: ['javelin'] }], enemies: [] });
  assert.equal(base.step(ready, threats, false).find(a => a.type === 'train')?.kind, 'peacekeeper');
  const disabled = snapshot(3, {
    economy: { ...economy, credits: 500, owned: { peacekeeper: 1, javelin: 0 } },
    structures: s.structures.filter(b => b.kind !== 'barracks'),
    producers: [strip],
  });
  const [barracksOrder] = base.step(disabled, threats, false);
  assert.ok(barracksOrder.type === 'build' && barracksOrder.kind === 'barracks');
  const noMine = snapshot(4, {
    economy: { ...economy, credits: 2000, queued: { peacekeeper: 0, javelin: 0 } },
    structures: s.structures.filter(b => b.kind !== 'refinery'),
  });
  const [mineOrder] = base.step(noMine, threats, false);
  assert.ok(mineOrder.type === 'build' && mineOrder.kind === 'refinery');
});

function arbitrate(scheduler: Scheduler, action: Action, n: number, status: CommandResult['status'], reason?: string) {
  const id = String(n);
  const [row] = scheduler.choose([action], [id], [undefined], n * 250);
  assert.ok(row.selected, row.reason);
  return scheduler.feedback({ id, action, status, reason, sequence: n });
}

test('744f: rejected recall recovers through the host, verifies altitude, permissions and landing', () => {
  const scheduler = new Scheduler();
  const { air, step } = wing();
  const [shot] = step(1);
  air.feedback(arbitrate(scheduler, shot, 1, 'submitted'));
  const circling = { ...plane, position: { ...origin, x: origin.x + 139, z: origin.z + 175 } };
  const fog = { aircraft: [circling], enemies: [] };
  const [recall] = step(3, fog);
  assert.equal(recall.type, 'return_to_base');
  const rejection = arbitrate(scheduler, recall, 3, 'rejected', 'command_rejected');
  assert.equal(rejection.retryable, true);
  air.feedback(rejection);
  assert.deepEqual(step(14, fog), []);
  assert.deepEqual(step(15, { ...fog, aircraft: [{ ...circling, canReturn: false }] }), []);
  const [retry] = step(16, fog);
  assert.equal(retry.task?.id, recall.task?.id);
  air.feedback(arbitrate(scheduler, retry, 16, 'submitted'));
  assert.deepEqual(step(17, fog), []);
  assert.deepEqual(step(20), []);
  assert.deepEqual(step(59), []);
  step(60);
  const [again] = step(61);
  air.feedback(arbitrate(scheduler, again, 61, 'submitted'));
  const [next] = step(62, fog);
  assert.equal(scheduler.choose([next], ['next'], [], 15500)[0].retries, 0);
  assert.deepEqual(step(64, { ...fog, manualUnits: [plane.id] }), []);
});

test('cooldowns and exhaustion apply to the failing plane and target only, hard refusals stay final', () => {
  const scheduler = new Scheduler();
  const { air, step } = wing();
  for (const [i, n] of [1, 13, 45].entries()) {
    const [shot] = step(n);
    assert.ok(shot.type === 'attack' && shot.targetId === enemy.id);
    const r = arbitrate(scheduler, shot, n, 'rejected', i === 0 ? 'target_unavailable' : 'command_rejected');
    assert.equal(r.retryable, i < 2);
    air.feedback(r);
    assert.deepEqual(step(n + 1), []);
  }
  assert.deepEqual(step(300), []);
  const [other] = step(301, { aircraft: [plane, { ...plane, id: '41' }] });
  assert.ok(other.type === 'attack' && other.unitId === '41');
  const [changed] = step(302, { enemies: [{ ...enemy, id: '202' }] });
  assert.ok(changed.type === 'attack' && changed.targetId === '202');
  air.feedback(arbitrate(scheduler, changed, 302, 'rejected', 'direct_attack_unsupported'));
  assert.deepEqual(step(501, { enemies: [{ ...enemy, id: '202' }] }), []);
  const legacy = { ...other, task: { ...other.task!, retryOnRejection: undefined } };
  assert.equal(arbitrate(scheduler, legacy, 301, 'rejected', 'command_rejected').retryable, undefined);
  assert.equal(scheduler.choose([legacy], ['old'], [], 301 * 250)[0].selected, false);
});

test('late visibility and anti-air still veto attack retries, unanswered recalls are finite', () => {
  const scheduler = new Scheduler(),
    { air, step } = wing();
  air.feedback(arbitrate(scheduler, step(1)[0], 1, 'rejected', 'target_unavailable'));
  assert.deepEqual(step(13, { enemies: [] }), []);
  assert.deepEqual(step(14, { enemies: [{ ...enemy, airborne: true }] }), []);
  assert.deepEqual(step(15, { aircraft: [{ ...plane, available: false }] }), []);
  assert.deepEqual(step(16, { aircraft: [{ ...plane, directAttack: false }] }), []);
  assert.deepEqual(step(17, { aircraft: [{ ...plane, position: { ...origin, z: 500 } }] }), []);
  assert.deepEqual(step(18, { enemies: [enemy, { ...enemy, id: '206', typeId: '0x522BCB61' }] }), []);
  assert.deepEqual(step(19), []);
  air.feedback(arbitrate(scheduler, step(45)[0], 45, 'submitted'));
  const lost = { aircraft: [{ ...plane, position: { ...origin, z: 385 } }], enemies: [] };
  for (const n of [46, 96, 146]) air.feedback(arbitrate(scheduler, step(n, lost)[0], n, 'submitted'));
  assert.deepEqual(step(200, lost), []);
});

const coast = layout(
  { name: 'sea', map: 'coast', credits: 10000, income: 0, frames: 600, events: [], spawn: 1 },
  42,
).terrain;
const mine = {
  ...dojo,
  id: '589',
  typeId: '0x5D02B20C',
  position: { ...origin, x: 2010 },
  health: { current: 2000, max: 2000 },
};
const port = { ...mine, id: '590', typeId: '0x263DA9AF', position: { ...origin, x: 2060 } };
const floating = { ...mine, id: '452', constructionYard: true, typeId: '0x356FA3A9', position: { ...origin, x: 2120 } };
const atSea = {
  terrain: coast,
  enemies: [],
  buildings: [headquarters, floating, port, mine],
  aircraft: [plane, { ...plane, id: '41' }],
};

test('744f: bombers independently converge on the offshore mine, then shipyard and yard, without blind attacks', () => {
  const { air, step } = wing();
  assert.deepEqual(step(1, { ...atSea, terrain: undefined }), []);
  assert.deepEqual(step(2, { ...atSea, terrain }), []);
  const [first] = step(3, atSea);
  assert.ok(first.type === 'attack' && first.targetId === '589');
  air.feedback({ id: 'a', status: 'submitted', action: first });
  const [second] = step(9, { ...atSea, aircraft: [{ ...plane, position: { ...origin, z: 385 } }, atSea.aircraft[1]] });
  assert.ok(second.type === 'attack' && second.unitId === '41' && second.targetId === '589');
  const isolated = wing();
  for (const [n, b] of [port, floating].entries()) {
    const [attack] = isolated.step(n, { ...atSea, units: [], buildings: [headquarters, b] });
    assert.ok(attack.type === 'attack' && attack.targetId === b.id);
  }
  const [urgent] = isolated.step(3, { ...atSea, enemies: [enemy] });
  assert.ok(urgent.type === 'attack' && urgent.targetId === enemy.id);
  assert.deepEqual(
    isolated.step(4, { ...atSea, buildings: [...atSea.buildings, { ...factory, typeId: '0x89AE48EA' }] }),
    [],
  );
});

test('reinforce to four after sustained offshore stalemate, respect treasury, progress, queue and flak', () => {
  const base = new Base(() => {}),
    threats = new Threats();
  const step = (n: number, credits: number, patch: Partial<Snapshot> = {}) => {
    const s = snapshot(n, {
      ...atSea,
      economy: { ...snapshot(n).economy, credits, owned: { peacekeeper: 9, javelin: 6 } },
      ...patch,
    });
    threats.update(s);
    return base.step(s, threats, false).find(a => a.type === 'train');
  };
  assert.equal(step(1, 3000), undefined);
  assert.equal(
    step(110, 3000, { buildings: [headquarters, { ...mine, health: { current: 1700, max: 2000 } }] }),
    undefined,
  );
  assert.equal(step(121, 3000), undefined);
  assert.equal(step(231, 2099), undefined);
  assert.equal(step(232, 2100)?.kind, 'vindicator');
  const aircraft = [...atSea.aircraft, { ...plane, id: '42' }];
  assert.equal(step(233, 3000, { aircraft })?.kind, 'vindicator');
  assert.equal(step(234, 3000, { aircraft, producers: [line, { ...strip, queue: ['vindicator'] }] }), undefined);
  assert.equal(step(235, 3000, { enemies: [{ ...enemy, typeId: '0x522BCB61' }] })?.kind, 'javelin');
  assert.equal(threats.seaStalled, false);
});

test(
  'control and recording: one failed recall can really reach the host again after cooldown',
  { timeout: 10000 },
  async t => {
    const records: Recording[] = [];
    const profile = externalProfile(entry, r => records.push(r));
    const dir = mkdtempSync(resolve(tmpdir(), 'ra3-recall-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const sent: Intent[] = [];
    let ready!: () => void;
    let sequence = 0;
    const agent = configureAgent([profile], profile.id)(
      async intent => {
        sent.push(intent);
        return sent.length === 2 ? { kind: 'rejected', reason: 'command_rejected' } : { kind: 'submitted' };
      },
      status => {
        if (status.bot?.trace?.sequence === sequence || status.bot?.error) ready();
      },
    );
    t.after(() => agent.close());
    const times = [0, 250, 500, 600, 3400, 3600, 3700];
    for (const capturedAt of times) {
      sequence++;
      if (sequence === 2) agent.setMode('control', 'air');
      const accepted = new Promise<void>(done => {
        ready = done;
      });
      const airborne = sequence >= 3 && sequence < 7;
      agent.receive({
        matchId: 'air',
        canBuild: false,
        canTrain: false,
        canControl: true,
        directAttack: true,
        world: {
          source: 'native',
          matchId: 'air',
          sequence,
          capturedAt,
          soldiers: new Map(),
          construction: { complete: true, yards: new Map(), owned: [{ kind: 'airfield', position: origin }] },
          aircraft: new Map([[plane.id, airborne ? { ...plane, position: { ...origin, z: 385 } } : plane]]),
          visibleEnemies: sequence <= 2 ? [enemy] : [],
        },
      });
      await accepted;
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(agent.status.bot?.error, undefined);
    }
    agent.close();
    assert.deepEqual(
      sent.map(i => [i.sequence, i.action.type]),
      [
        [2, 'attack'],
        [3, 'return_to_base'],
        [6, 'return_to_base'],
      ],
    );
    const file = resolve(dir, 'retry.jsonl');
    writeFileSync(file, records.map(r => JSON.stringify(r)).join('\n'));
    const results: CommandResult[] = [];
    await replay(entry, file, row => {
      assert.equal(row.matchesRecording, true);
      results.push(...row.feedback);
    });
    assert.deepEqual(
      results.map(r => r.status),
      ['submitted', 'rejected', 'submitted'],
    );
    assert.equal(results[1].retryable, true);
  },
);

test('a target reappearing does not cancel a pending recall or create a loop after three refusals', () => {
  const scheduler = new Scheduler(),
    { air, step } = wing();
  air.feedback(arbitrate(scheduler, step(1)[0], 1, 'submitted'));
  const aircraft = [{ ...plane, position: { ...origin, z: 385 } }];
  for (const n of [2, 14, 46]) {
    const [recall] = step(n, { aircraft, enemies: n === 2 ? [] : [enemy] });
    assert.equal(recall.type, 'return_to_base');
    air.feedback(arbitrate(scheduler, recall, n, 'rejected', 'command_rejected'));
  }
  for (let n = 47; n < 2500; n++) assert.deepEqual(step(n, { aircraft, enemies: [] }), []);
  step(2500);
  step(2540);
  assert.equal(step(2541)[0].type, 'attack');
});

test('while missile training is refused, even a fallback screen leaves the next missile funded', () => {
  const base = new Base(() => {}),
    threats = new Threats();
  base.step(snapshot(1), threats, false);
  const request = (n: number, credits: number) =>
    base
      .step(
        snapshot(n, {
          economy: { ...snapshot(n).economy, credits, owned: { peacekeeper: 1, javelin: 0 } },
          aircraft: atSea.aircraft,
        }),
        threats,
        false,
      )
      .find(a => a.type === 'train');
  const action = request(2, 300);
  assert.ok(action?.kind === 'javelin');
  base.feedback({ id: 'x', action, sequence: 2, status: 'rejected' });
  assert.equal(request(3, 499), undefined);
  const guarded = request(4, 500);
  assert.ok(guarded?.kind === 'peacekeeper' && guarded.task?.reserveCredits === 300);
});

test('airborne fighters cover routes and a transformed Tengu keeps the missile reserve active', () => {
  const threats = new Threats();
  const s = snapshot(1, { buildings: [headquarters], enemies: [{ ...enemy, airborne: true }] });
  threats.update(s);
  assert.ok(threats.armorExpected && threats.airDenied);
  threats.update(snapshot(30, { buildings: [headquarters], enemies: [] }));
  assert.ok(threats.armorExpected && !threats.airDenied);
  const { step } = wing();
  assert.deepEqual(step(1, { ...atSea, enemies: [{ ...enemy, typeId: '0x3C82B910', airborne: true }] }), []);
});

test('1de3333e: at 360 seconds the three assembled missiles fire at 313 and the other troops spread out', async t => {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  const front = wave.map(u => ({ ...u, position: { x: 1430, y: 1200 } }));
  const enemies = [
    enemy,
    { ...enemy, id: '202', position: { x: 1720, y: 1200 } },
    { ...enemy, id: '203', position: { x: 1840, y: 1200 } },
  ];
  const start = await bot.step({ snapshot: snapshot(1, { units: front, enemies, aircraft: [] }), results: [] });
  const moves = start.actions.filter(a => a.type === 'move').filter(a => a.task?.id === 'regroup');
  assert.equal(moves.length, 9);
  assert.equal(new Set(moves.map(a => JSON.stringify(a.target))).size, 9);
  assert.ok(moves.every(a => a.target!.x < 1430));
  const posted = front.map(u => ({ ...u, position: moves.find(a => a.unitId === u.id)!.target! }));
  const hold = await bot.step({ snapshot: snapshot(2, { units: posted, enemies: [], aircraft: [] }), results: [] });
  assert.equal(hold.actions.filter(a => a.type === 'set_stance' && a.stance === 'hold_ground').length, 9);
  // Translate the two in-range Tengu and three gunners from snapshot 3597 onto the test map.
  // The last two gunners are closer to 308, but all three have a shot on the weaker 313.
  const positions = [
    { x: 1499.5, y: 1119.5 },
    { x: 1520.7, y: 1078.1 },
    { x: 1518.2, y: 1067.2 },
  ];
  const units = front.map((u, i) => ({ ...u, position: positions[i - 5] ?? { x: 1370, y: 1200 } }));
  const near = [
    { ...enemy, id: '308', position: { x: 1680, y: 1121.8 } },
    { ...enemy, id: '313', health: { current: 249.5, max: 350 } },
    enemies[2],
  ];
  const result = await bot.step({ snapshot: snapshot(3, { enemies: near, units, aircraft: [] }), results: [] });
  const shots = result.actions.filter(a => a.type === 'attack').filter(a => a.task?.id === 'anti-armor');
  assert.equal(shots.length, 3);
  assert.ok(shots.every(a => a.targetId === '313' && a.task?.retryOnRejection));
  const covered = await bot.step({
    snapshot: snapshot(4, { enemies: near, units, aircraft: [], manualUnits: ['75'] }),
    results: [
      { action: shots[1], status: 'submitted', id: 'a' },
      { action: shots[2], status: 'rejected', reason: 'command_rejected', retryable: true, id: 'b' },
    ],
  });
  assert.ok(!covered.actions.some(a => 'unitId' in a && ['75', '76'].includes(a.unitId)));
  assert.ok(!covered.actions.some(a => a.type === 'attack' && a.unitId === '77' && a.targetId === '313'));
  const retry = await bot.step({ snapshot: snapshot(9, { enemies: near, units, aircraft: [] }), results: [] });
  assert.ok(retry.actions.some(a => a.type === 'attack' && a.unitId === '77' && a.targetId === '313'));
});

test('the scheduler can dispatch all three regrouping gunners against one Tengu across successive turns', async t => {
  const bot = new BotProcess(entry),
    scheduler = new Scheduler();
  t.after(() => bot.end());
  const units = wave.map((u, i) => ({ ...u, position: { x: i >= 5 && i < 8 ? 1470 : 1370, y: 1200 } }));
  const enemies = [
    enemy,
    { ...enemy, id: '202', position: { x: 1750, y: 1200 } },
    { ...enemy, id: '203', position: { x: 1810, y: 1200 } },
  ];
  const fired = new Set<string>();
  let results: CommandResult[] = [];
  for (let n = 1; n <= 12 && fired.size < 3; n++) {
    const s = snapshot(n, { units, enemies, aircraft: [], producers: [line] });
    const { actions } = await bot.step({ snapshot: s, results });
    const rows = scheduler.choose(
      actions,
      actions.map((_, i) => n + '/' + i),
      actions.map(() => undefined),
      s.capturedAt,
    );
    results = rows.map(r =>
      scheduler.feedback({ id: r.id, action: r.action, sequence: n, status: r.selected ? 'submitted' : 'skipped' }),
    );
    const shot = rows.find(r => r.selected)?.action;
    if (shot?.type === 'attack') {
      assert.equal(shot.targetId, enemy.id);
      assert.equal(shot.task?.id, 'anti-armor');
      assert.ok(!fired.has(shot.unitId));
      fired.add(shot.unitId);
    }
  }
  assert.deepEqual(fired, new Set(['75', '76', '77']));
});

test('an overrun spearhead waits for a complete second wave and a quiet approach, airborne Tengu can be engaged', async t => {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  const place = (x: number) => wave.map(u => ({ ...u, position: { x, y: 1200 } }));
  const targets = [enemy, { ...enemy, id: '202' }, { ...enemy, id: '203' }].map(e => ({ ...e, airborne: true }));
  const start = await bot.step({ snapshot: snapshot(1, { units: place(1480), enemies: targets }), results: [] });
  assert.ok(start.actions.some(a => a.task?.id === 'anti-armor' && a.type === 'attack'));
  assert.ok(!start.actions.some(a => a.task?.id === 'sortie'));
  const next = async (n: number, units: Unit[]) =>
    bot.step({ snapshot: snapshot(n, { units, enemies: [], aircraft: [] }), results: [] });
  const together = place(1160);
  await next(2, together);
  const wait = await next(36, together);
  assert.ok(!wait.logs.includes('恢复推进'));
  assert.ok(!wait.actions.some(a => a.type === 'move' && a.target!.x > 1400));
  const full = await next(37, [...together, { ...together[8], id: '79' }]);
  assert.ok(full.logs.includes('恢复推进'));
});

test('a single screened warrior does not interrupt the siege, a second closes the window', async t => {
  const bot = new BotProcess(entry);
  t.after(() => bot.end());
  const units = wave.map(u => ({ ...u, position: { x: u.kind === 'javelin' ? 1460 : 1580, y: 1200 } }));
  const step = async (n: number) => {
    const enemies = warriors.slice(0, n).map(e => ({ ...e, position: { x: 1690, y: 1200 } }));
    const result = await bot.step({ snapshot: snapshot(n, { units, enemies }), results: [] });
    return result.actions.filter(a => a.type === 'set_mode' && a.alternate);
  };
  assert.equal((await step(1)).length, 4);
  assert.equal((await step(2)).length, 0);
});

test('prioritize an exposed factory across the map over chasing Tengu, tolerate one missing building sample', () => {
  const { air, step } = wing();
  const distant = { ...enemy, position: { ...origin, x: 2250 } };
  const plant = { ...factory, position: { ...origin, x: 2300 }, health: { current: 2500, max: 2500 } };
  const s = { buildings: [headquarters, plant], enemies: [distant] };
  const [shot] = step(1, s);
  assert.ok(shot?.type === 'attack' && shot.targetId === plant.id);
  air.feedback({ id: '1', action: shot, status: 'submitted' });
  const airborne = { ...plane, position: { ...origin, x: 1150, z: 385 } };
  const moving = { ...s, aircraft: [airborne] };
  assert.deepEqual(step(2, moving), []);
  const fog = { ...moving, buildings: [headquarters] };
  assert.deepEqual(step(3, fog), []);
  assert.deepEqual(step(4, moving), []);
  assert.deepEqual(step(5, fog), []);
  assert.equal(step(8, fog)[0]?.type, 'return_to_base');
  assert.deepEqual(wing().step(1, { ...fog, aircraft: [plane] }), []);
  const protectedSite = { ...plant, id: '399', typeId: '0x89AE48EA' };
  assert.deepEqual(wing().step(1, { ...s, buildings: [...s.buildings, protectedSite] }), []);
});

test('launch discipline: do not cycle through a whole group on refusal or bomb a Tengu just as it lands', () => {
  const { air, step } = wing();
  const other = { ...enemy, id: '281' };
  const scheduler = new Scheduler();
  const deny = (n: number, a: Action) => air.feedback(arbitrate(scheduler, a, n, 'rejected', 'command_rejected'));
  deny(1, step(1)[0]);
  assert.deepEqual(step(2, { enemies: [other] }), []);
  const aircraft = [plane, { ...plane, id: '41' }];
  const [second] = step(3, { aircraft, enemies: [other] });
  assert.ok(second.type === 'attack' && second.unitId === '41');
  deny(3, second);
  assert.deepEqual(step(18, { aircraft, enemies: [{ ...enemy, id: '999' }] }), []);
  assert.equal(step(36)[0]?.type, 'attack');
  const flight = wing();
  assert.deepEqual(flight.step(1, { enemies: [{ ...enemy, airborne: true }] }), []);
  assert.deepEqual(flight.step(2), []);
  assert.deepEqual(flight.step(9), []);
  assert.equal(flight.step(10)[0].type, 'attack');
});

test('fund and place a second refinery before plane two with a scouted opponent and 250-credit deliveries', t => {
  const base = new Base(() => {}),
    threats = new Threats();
  const initial = snapshot(1);
  const structures = initial.structures.filter(b => b.kind !== 'refinery');
  let paid: { kind: Structure; ready: number } | undefined = { kind: 'refinery', ready: 70 };
  let cash = 1600;
  const history: string[] = [];
  for (let sec = 67; sec <= 180; sec++) {
    if (sec >= 80 && sec % 10 === 0) cash += 250 * structures.filter(b => b.kind === 'refinery').length;
    const placed = (kind: Structure) => structures.filter(b => b.kind === kind).length;
    const s = snapshot(sec, {
      capturedAt: sec * 1000,
      structures,
      buildings: [headquarters, dojo],
      yards: [{ ...initial.yards[0], queue: paid ? [{ kind: paid.kind, ready: sec >= paid.ready }] : [] }],
      economy: {
        ...initial.economy,
        credits: cash,
        power: { generated: 50 + 100 * placed('power_plant'), consumed: 100 + 50 * placed('refinery') },
      },
    });
    threats.update(s);
    const [order] = base.step(s, threats, false);
    if (!order) continue;
    if (order.type === 'train') {
      if (order.kind === 'vindicator') {
        assert.equal(placed('refinery'), 2);
        cash -= strip.costs.vindicator;
        assert.ok(cash >= 0);
        t.diagnostic('simulated second Vindicator funded at ' + sec + 's');
        history.push('pair');
        break;
      }
      assert.equal(placed('refinery'), 2, 'do not consume the bank before expansion');
    } else if (order.type === 'build') {
      assert.ok(!paid);
      cash -= costs[order.kind as keyof typeof costs];
      assert.ok(cash >= 0);
      paid = { kind: order.kind, ready: sec + (order.kind === 'power_plant' ? 10 : 20) };
    } else if (order.type === 'place') {
      assert.ok(paid && sec >= paid.ready);
      assert.equal(order.kind, paid.kind);
      structures.push({ kind: order.kind, position: order.position });
      paid = undefined;
      history.push(order.kind);
      if (placed('refinery') === 2) {
        assert.ok(sec <= 145);
        t.diagnostic('simulated second refinery at ' + sec + 's');
        assert.ok(cash >= 0);
      }
    }
    base.feedback({ action: order, status: 'confirmed', id: String(sec), sequence: sec });
  }
  assert.deepEqual(history, ['refinery', 'power_plant', 'refinery', 'pair']);
});

test('no viable second site leaves the pair available, and harassment never blocks emergency missiles', () => {
  const base = new Base(() => {}),
    threats = new Threats(),
    start = snapshot(1);
  const onlyOne = {
    ...terrain,
    landmarks: { starts: terrain.landmarks!.starts, oreNodes: terrain.landmarks!.oreNodes.slice(0, 1) },
  };
  const s = snapshot(1, {
    terrain: onlyOne,
    structures: start.structures.slice(0, 4),
    yards: [{ ...start.yards[0], queue: [{ kind: 'refinery', ready: false }] }],
  });
  threats.update(s);
  assert.equal(base.step(s, threats, false).find(a => a.type === 'train')?.kind, 'vindicator');
  const saving = new Base(() => {});
  saving.step({ ...s, terrain }, threats, false);
  const attacked = snapshot(2, {
    enemies: [{ ...enemy, position: { ...origin, x: 1030 } }],
    economy: { ...start.economy, credits: 300, owned: { peacekeeper: 2, javelin: 1 } },
  });
  threats.update(attacked);
  assert.equal(saving.step(attacked, threats, true).find(a => a.type === 'train')?.kind, 'javelin');
});
