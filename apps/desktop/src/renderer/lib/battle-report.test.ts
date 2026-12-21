import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentStatus } from '../../agent-api';
import type { Feed, Snapshot } from '../../feed';
import type { UnitRosterView } from '../../unit-roster';
import { battleGroups, BattleReportTracker, emptyReport, saveObservation, type RecordRow } from './battle-report';

test('重连只合并同来源同局的观测时长与事件，保留中断，不跨段推断战损', () => {
  const tracker = new BattleReportTracker();
  function segment(start: number, end: number, interrupted: boolean): RecordRow {
    const units = [unit('unit-' + start)];
    tracker.receive(feed(sample(start, { units })));
    const { elapsed, events } = tracker.receive(feed(sample(end, { units })));
    tracker.receive({ connection: 'disconnected' });
    return {
      id: 'match',
      source: 'native',
      started: start * 1000,
      elapsed,
      events,
      interrupted,
      bot: start === 1 ? 'Bot' : '手动对局',
      map: start === 1 ? 'Map' : '对局地图',
    };
  }
  const first = segment(1, 61, true);
  const second = segment(61, 66, true);
  const last = segment(90, 93, false);
  const records = saveObservation(saveObservation([first], second), last);
  assert.equal(records.length, 1);
  const [row] = records;
  assert.equal(row.started, first.started);
  assert.equal(row.elapsed, 68);
  assert.equal(row.interrupted, true);
  assert.equal(row.bot, 'Bot');
  assert.equal(row.map, 'Map');
  assert.deepEqual(
    row.events.map(event => [event.id, event.time]),
    [
      ['93/0', 68],
      ['90/0', 65],
      ['66/0', 65],
      ['61/0', 60],
      ['1/0', 0],
    ],
  );
  assert.ok(row.events.every(event => event.kind === '观测'));
  assert.equal(first.elapsed, 60);
  assert.equal(last.events[0].time, 3);
  assert.equal(saveObservation(records, { ...last, source: 'demo' }).length, 2);
  assert.equal(saveObservation(records, { ...last, id: 'other' }).length, 2);
});

test('归档保留最近 30 局，每局保留最新 50 条事件', () => {
  const row: RecordRow = {
    id: 'id',
    source: 'native',
    started: 0,
    elapsed: 1,
    interrupted: true,
    bot: 'Bot',
    map: 'Map',
    events: [{ id: '0', time: 0, kind: '观测', text: '' }],
  };
  let records: RecordRow[] = [];
  for (let i = 0; i < 31; i++) records = saveObservation(records, { ...row, id: String(i) });
  for (let i = 0; i < 51; i++)
    records = saveObservation(records, { ...row, events: [{ ...row.events[0], id: String(i) }] });
  assert.equal(records.length, 30);
  assert.equal(records[0].events.length, 50);
  assert.equal(records[0].events.at(-1)?.id, '1');
  assert.equal(records.at(-1)?.id, '2');
});

function unit(observationId: string, x = 10): Snapshot['units'][number] {
  return {
    typeId: 'Peacekeeper',
    name: '维和步兵',
    observationId,
    position: { x, y: 50, z: 0 },
    health: { current: 100, max: 100 },
    control: { instanceId: observationId, stance: 'guard' },
  };
}

function sample(sequence: number, overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    matchId: 'match',
    sequence,
    freshness: 'fresh',
    capturedAt: new Date(sequence * 1000).toISOString(),
    player: { id: 1, credits: 1000 - sequence * 10 },
    units: [unit('a')],
    unitCount: 1,
    ...overrides,
  };
}

function feed(snapshot: Snapshot, source: 'native' | 'demo' = 'native'): Feed {
  return {
    connection: 'connected',
    status: {
      matchId: snapshot.matchId,
      source,
      gameBuild: 'test',
      buildSupport: 'supported',
      gamePhase: 'in_match',
      snapshotState: snapshot.freshness,
    },
    snapshot,
    snapshotReason: null,
    sound: null,
  };
}

test('按真实编组分配，兵种分组保留无 ID 的明细和名册中不带位置的单位', () => {
  const roster: UnitRosterView = {
    matchId: 'match',
    fresh: true,
    units: [],
    squads: [{ id: 'defense', name: '鹰眼一队', faction: 'allies', memberIds: ['a', 'b', 'c'], membershipVersion: 3 }],
  };
  const anonymous = unit('d');
  delete anonymous.observationId;
  delete anonymous.control;
  const snap = sample(1, {
    units: [unit('a'), unit('b', 30), anonymous],
    unitCount: 4,
    unitRoster: ['a', 'b', 'c'].map(observationId => ({
      observationId,
      typeId: 'Peacekeeper',
      name: '维和步兵',
      faction: 'allies',
    })),
  });
  const agent = { matchId: 'match', mode: 'observe', phase: 'rally', canObserve: true } as AgentStatus;
  const [group, free] = battleGroups(snap, roster, agent);
  assert.equal(group.name, '鹰眼一队');
  assert.equal(group.task, '计划集结');
  assert.deepEqual(group.memberIds, ['a', 'b', 'c']);
  assert.equal(group.count, 3);
  assert.deepEqual(group.position, { x: 20, y: 50, z: 0 });
  assert.equal(free.count, 1);
  assert.equal(free.task, '未编组');
  assert.deepEqual(free.members, [anonymous]);
  assert.deepEqual(free.memberIds, []);
  assert.equal(battleGroups(snap, { ...roster, matchId: 'other' })[0].squad, undefined);
});

test('只展示全组一致的姿态，忽略其他对局或已过期的机器人决策', () => {
  const snap = sample(5, { units: [unit('a'), unit('b')], unitCount: 2 });
  snap.units[0].control!.stance = 'hold_ground';
  assert.equal(battleGroups(snap)[0].task, '未编组');
  snap.units[1].control!.stance = 'hold_ground';
  assert.equal(battleGroups(snap)[0].task, '坚守阵地');
  const trace = {
    matchId: 'match',
    mode: 'control',
    validatedSequence: 4,
    validatedAt: 4000,
    candidates: [{ selected: true, action: { type: 'move', unitId: 'a' } }],
  };
  const agent = { matchId: 'match', mode: 'control', canObserve: true, bot: { trace } } as AgentStatus;
  assert.equal(battleGroups(snap, undefined, agent)[0].task, '计划移动');
  trace.matchId = 'other';
  assert.equal(battleGroups(snap, undefined, agent)[0].task, '坚守阵地');
  trace.matchId = 'match';
  trace.validatedAt = 1000;
  assert.equal(battleGroups(snap, undefined, agent)[0].task, '坚守阵地');
});

test('近 60 秒按实际时间计算净变化，余额不可读、中断或断线后重新采样', () => {
  const tracker = new BattleReportTracker();
  for (let sequence = 1; sequence <= 80; sequence++) {
    const report = tracker.receive(feed(sample(sequence)));
    const window = Math.min(sequence - 1, 60);
    assert.equal(report.windowSeconds, window);
    assert.equal(report.netCredits, window ? -10 * window : null);
    assert.equal(report.elapsed, sequence - 1);
  }
  const missing = tracker.receive(feed(sample(81, { player: { id: 1, credits: null } })));
  assert.equal(missing.netCredits, null);
  assert.equal(tracker.receive(feed(sample(82))).netCredits, null);
  assert.equal(tracker.receive(feed(sample(83))).netCredits, -10);
  assert.equal(tracker.receive(feed(sample(86))).netCredits, null);
  assert.deepEqual(tracker.receive({ connection: 'disconnected' }), emptyReport);
  assert.equal(tracker.receive(feed(sample(87))).elapsed, 0);
});

test('不把快照截断、失效恢复、重复帧或换局误报为战损', () => {
  const tracker = new BattleReportTracker();
  const start = tracker.receive(feed(sample(1)));
  const truncated = tracker.receive(feed(sample(2, { units: [] })));
  assert.equal(truncated.events, start.events);
  assert.equal(tracker.receive(feed(sample(1))), truncated);
  assert.equal(tracker.receive(feed(sample(3, { freshness: 'stale' }))), truncated);
  const resumed = tracker.receive(feed(sample(4, { units: [unit('b')] })));
  assert.equal(resumed.netCredits, null);
  assert.deepEqual(
    resumed.events.map(e => e.kind),
    ['观测', '观测'],
  );
  const next = tracker.receive(feed(sample(1, { matchId: 'other' })));
  assert.equal(next.elapsed, 0);
  assert.equal(next.events.length, 1);
  const menu = feed(sample(2));
  if (menu.connection === 'connected') menu.status.gamePhase = 'menu';
  assert.deepEqual(tracker.receive(menu), emptyReport);
});

test('隐藏目标不参与播报，只有连续可见且生命值归零才报告消灭', () => {
  const tracker = new BattleReportTracker();
  const enemy = unit('tank');
  const capture = (sequence: number, localVisibility: 'visible' | 'hidden', health: number) =>
    tracker.receive(
      feed(
        sample(sequence, {
          enemies: [
            {
              playerId: 2,
              unitCount: 2,
              units: [
                { ...enemy, localVisibility, health: { current: health, max: 100 } },
                { ...unit('hidden'), name: '不可见敌人', localVisibility: 'unknown' },
              ],
            },
          ],
        }),
      ),
    );
  assert.match(capture(1, 'visible', 100).events[0].text, /1 个敌方目标/);
  const lost = capture(2, 'hidden', 0);
  assert.equal(lost.events[0].kind, '视野');
  assert(!lost.events.some(e => e.kind === '消灭'));
  assert.equal(capture(3, 'visible', 50).events[0].kind, '发现');
  const destroyed = capture(4, 'visible', 0);
  assert.equal(destroyed.events[0].kind, '消灭');
  assert(!JSON.stringify(destroyed).includes('不可见敌人'));
});

test('核实训练完成标识、待放置订单与中立建筑归属，收入之外单独记录缺电', () => {
  const tracker = new BattleReportTracker();
  const yard = {
    instanceId: 'yard',
    typeId: 'yard',
    name: '建造场',
    position: { x: 20, y: 30, z: 0 },
    health: null,
    production: [],
  };
  const plant = { ...yard, instanceId: 'plant', typeId: 'power', name: '发电厂' };
  const oil = { ...yard, instanceId: 'oil', typeId: 'oil', name: '油井' };
  tracker.receive(
    feed(
      sample(1, {
        player: { id: 1, credits: 2000, power: { consumed: 10, generated: 20 } },
        buildings: [
          { ...yard, production: [{ typeId: 'power', name: '发电厂', state: 'ready_to_place', progress: 100 }] },
        ],
        buildingCount: 1,
        mapBuildings: [oil],
        mapBuildingCount: 1,
      }),
      'demo',
    ),
  );
  const report = tracker.receive(
    feed(
      sample(2, {
        player: { id: 1, credits: 1200, power: { consumed: 30, generated: 20 } },
        units: [unit('a'), unit('trained-2')],
        unitCount: 2,
        buildings: [yard, plant, oil],
        buildingCount: 3,
        mapBuildings: [],
        mapBuildingCount: 0,
      }),
      'demo',
    ),
  );
  assert.deepEqual(
    report.events.map(e => e.kind),
    ['占领', '建造', '生产', '电力', '观测'],
  );
  assert.equal(report.netCredits, -800);
});
