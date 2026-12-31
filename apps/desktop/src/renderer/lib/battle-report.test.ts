import { overlays } from './map-diagnostics';
import { i18n } from '../../i18n';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentStatus } from '../../agent-api';
import type { Feed, Snapshot } from '../../feed';
import { orderedFeed, watchFrames, type FeedBatch } from '../../feed-ipc';
import { DesktopUpdates } from '../../main/desktop-updates';
import type { UnitRosterView } from '../../unit-roster';
import { readObservations, recordingFilesForDeletion, saveObservation, type RecordRow } from '../../match-history';
import { battleGroups, BattleReportTracker, emptyReport } from './battle-report';

test('重连只合并同来源同局的观测时长和录制片段，保留中断标记', () => {
  const tracker = new BattleReportTracker();
  function segment(start: number, end: number, interrupted: boolean): RecordRow {
    const units = [unit('unit-' + start)];
    tracker.receive(feed(sample(start, { units })));
    const { elapsed } = tracker.receive(feed(sample(end, { units })));
    tracker.receive({ connection: 'disconnected' });
    return {
      id: 'match',
      source: 'native',
      started: start * 1000,
      elapsed,
      interrupted,
      bot: start === 1 ? 'Bot' : '手动对局',
      map: start === 1 ? 'Map' : '对局地图',
    };
  }
  const first = segment(1, 61, true);
  const second = segment(61, 66, true);
  const last = segment(90, 93, false);
  const clip = { file: 'first.jsonl', started: 1200, botId: 'allied-baseline', matchId: first.id };
  first.clips = [clip];
  second.clips = [clip, { ...clip, file: 'second.jsonl', started: 62000 }];
  const records = saveObservation(saveObservation([first], second), last);
  assert.deepEqual(
    records[0].clips?.map(c => c.file),
    ['first.jsonl', 'second.jsonl'],
  );
  assert.equal(records.length, 1);
  const [row] = records;
  assert.equal(row.started, first.started);
  assert.equal(row.elapsed, 68);
  assert.equal(row.interrupted, true);
  assert.equal(row.bot, 'Bot');
  assert.equal(row.map, 'Map');
  assert.ok(!('events' in row));
  assert.equal(first.elapsed, 60);
  assert.equal(last.elapsed, 3);
  assert.equal(saveObservation(records, { ...last, source: 'demo' }).length, 2);
  assert.equal(saveObservation(records, { ...last, id: 'other' }).length, 2);
});

test('删除只回收选中记录的独有片段，排除其他记录引用的归档、外部文件和重复项', () => {
  const shared = 'record-1798199076728-c069ed02-5efb-4cff-9c5f-496968c1dff9.jsonl';
  const single = 'record-1798199076842-fb3896d8-9c6d-4383-bf03-acc5d92c336a.jsonl.br';
  const row = (id: string, files: string[]): RecordRow => ({
    id,
    source: 'native',
    started: 0,
    elapsed: 1,
    interrupted: false,
    bot: 'Bot',
    map: 'Map',
    clips: files.map(file => ({ file, matchId: id, botId: 'a', started: 1 })),
  });
  const first = row('one', [single, single, shared, '../' + shared, 'file.RA3Replay']);
  const other = row('two', [shared + '.br']);
  const manual = row('three', []);
  const all = [first, other, manual];
  assert.deepEqual(recordingFilesForDeletion(all, [first, manual]), [single]);
  assert.deepEqual(recordingFilesForDeletion(all, [other]), []);
  assert.deepEqual(recordingFilesForDeletion(all, [manual]), []);
  assert.deepEqual(recordingFilesForDeletion(all, all), [single, shared]);
});

test('归档保留最近 30 局，无录制的对局也只保留摘要', () => {
  const row: RecordRow = {
    id: 'id',
    source: 'native',
    started: 0,
    elapsed: 1,
    interrupted: true,
    bot: 'Bot',
    map: 'Map',
  };
  let records: RecordRow[] = [];
  for (let i = 0; i < 31; i++) records = saveObservation(records, { ...row, id: String(i) });
  assert.equal(records.length, 30);
  assert.equal(records[0].id, '30');
  assert.equal(records.at(-1)?.id, '1');
  assert.ok(records.every(r => !('events' in r)));
});

test('归档保留录制入口，拒绝旧事件和跨局片段', () => {
  const row = { id: 'm', source: 'native', started: 0, elapsed: 75, interrupted: false, bot: 'Bot', map: 'Map' };
  const clip = {
    file: 'record-1798199076728-c069ed02-5efb-4cff-9c5f-496968c1dff9.jsonl',
    matchId: 'm',
    started: 1,
    botId: 'a',
  };
  const rows = [
    { ...row, clips: [clip] },
    { ...row, id: 'unrecorded' },
  ];
  assert.deepEqual(readObservations(rows), rows);
  for (const bad of [{ ...row, events: [] }, { ...row, id: 'other', clips: [clip] }, null]) {
    assert.throws(() => readObservations([...rows, bad]), /格式无效/);
  }
  assert.throws(() => readObservations({}), /格式无效/);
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

test('桌面批量发送帧差异，播报保留只出现一帧的目标和击杀', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const packets: FeedBatch[] = [];
  const updates = new DesktopUpdates(
    packet => packets.push(structuredClone(packet)),
    () => {},
    () => false,
  );
  const first = sample(1, {
    units: [unit('self'), unit('moving')],
    unitCount: 2,
    unitRoster: [],
    enemies: [{ playerId: 2, unitCount: 0, units: [] }],
  });
  const { unitRoster: _removed, ...rest } = first;
  const second = {
    ...rest,
    sequence: 2,
    units: [first.units[0], unit('moving', 20)],
    enemies: [{ playerId: 2, unitCount: 1, units: [{ ...unit('tank'), localVisibility: 'visible' as const }] }],
  };
  const third = {
    ...second,
    sequence: 3,
    enemies: [{ ...second.enemies[0], units: [{ ...second.enemies[0].units[0], health: { current: 0, max: 100 } }] }],
  };
  const last = { ...third, sequence: 4, units: [first.units[0]], unitCount: 1, enemies: null };
  for (const snapshot of [first, second, third, last]) updates.receive(feed(snapshot));
  assert.equal(packets.length, 1);
  t.mock.timers.tick(200);
  assert.equal(packets.length, 2);
  const packet = packets[1];
  assert.ok('patches' in packet);
  assert.deepEqual((packet.patches[0].snapshot as Partial<Snapshot>).units, [null, second.units[1]]);
  assert.ok(!Object.hasOwn(packet.patches[1].snapshot as object, 'units'));
  const tracker = new BattleReportTracker();
  const batches: Feed[][] = [];
  watchFrames(
    accept => {
      packets.forEach(accept);
      return () => {};
    },
    frames => batches.push(frames),
  );
  const frames = batches.flat();
  assert.deepEqual(
    frames,
    [first, second, third, last].map(snapshot => feed(snapshot)),
  );
  const report = frames.map(frame => tracker.receive(frame)).at(-1)!;
  assert.ok(report.events.some(event => event.kind === 'spotted'));
  assert.ok(report.events.some(event => event.kind === 'eliminated'));
});

test('最小化时每秒汇总显示，指挥权、过期、退局与换局立即送达，旧帧不会回流', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const frames: Feed[] = [];
  const statuses: AgentStatus[] = [];
  let receive!: (packet: FeedBatch) => void;
  watchFrames(
    accept => {
      receive = accept;
      return () => {};
    },
    batch => frames.push(batch.at(-1)!),
  );
  const updates = new DesktopUpdates(
    receive,
    status => statuses.push(status),
    () => true,
  );
  const agent: AgentStatus = {
    matchId: 'match',
    canControl: true,
    canObserve: true,
    mode: 'observe',
    reason: 'running',
    bot: { name: 'test', sequence: 1, actions: [], logs: [], skipped: [] },
  };
  updates.status(agent);
  updates.receive(feed(sample(1)));
  for (const sequence of [2, 3]) {
    updates.status({ ...agent, bot: { ...agent.bot!, sequence } });
    updates.receive(feed(sample(sequence)));
  }
  t.mock.timers.tick(500);
  assert.equal(frames.length, 1);
  assert.equal(statuses.length, 1);
  t.mock.timers.tick(500);
  assert.deepEqual(frames.at(-1), feed(sample(3)));
  assert.equal(statuses.at(-1)?.bot?.sequence, 3);
  updates.status({ ...agent, mode: 'control' });
  assert.equal(statuses.at(-1)?.mode, 'control');
  const stale = feed(sample(3, { freshness: 'stale' }));
  updates.receive(stale);
  assert.deepEqual(frames.at(-1), stale);
  updates.receive({ connection: 'disconnected' });
  assert.deepEqual(frames.at(-1), { connection: 'disconnected' });
  const next = feed(sample(1, { matchId: 'other' }));
  updates.receive(next);
  assert.deepEqual(frames.at(-1), next);
  const count = frames.length;
  t.mock.timers.tick(2000);
  assert.equal(frames.length, count);
});

test('重载等待全量状态，过期 IPC 包被忽略，序号不连续只请求一次重同步', () => {
  const seen: number[] = [];
  let resync = 0;
  const accept = orderedFeed(
    batch => seen.push(batch.revision),
    () => resync++,
  );
  const first = { revision: 2, feed: feed(sample(7)) };
  const next = { revision: 3, patches: [{ mapReady: true }] };
  accept(next);
  accept(first);
  accept(next);
  accept(first);
  accept(next);
  accept({ ...next, revision: 5 });
  accept({ ...next, revision: 6 });
  assert.deepEqual(seen, [2, 3]);
  assert.equal(resync, 1);
  accept({ revision: 6, feed: feed(sample(10)) });
  accept({ ...next, revision: 7 });
  assert.deepEqual(seen, [2, 3, 6, 7]);
});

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
  const [group, free] = battleGroups(snap, roster);
  assert.equal(group.name, '鹰眼一队');
  assert.equal(group.task, '已编组');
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
  trace.candidates[0].action.type = 'evacuate';
  assert.equal(battleGroups(snap, undefined, agent)[0].task, '计划全员撤出');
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
    ['observation', 'observation'],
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
  const first = capture(1, 'visible', 100);
  assert.equal(first.events[0].text, '发现敌方维和步兵');
  assert.equal(first.events[0].shortText, '敌方维和步兵');
  const lost = capture(2, 'hidden', 0);
  assert.equal(lost.events, first.events);
  const returned = capture(3, 'visible', 50);
  assert.equal(returned.events[0].kind, 'spotted');
  assert.notEqual(returned.events[0].id, first.events[0].id);
  const destroyed = capture(4, 'visible', 0);
  assert.equal(destroyed.events[0].kind, 'eliminated');
  assert.equal(destroyed.events[0].text, '敌方维和步兵');
  assert(!JSON.stringify(destroyed).includes('不可见敌人'));
});

function enemyPlant(current: number): NonNullable<Snapshot['buildings']>[number] {
  return {
    typeId: 'power',
    name: '瞬息发电机',
    instanceId: 'plant',
    localVisibility: 'visible',
    health: { current, max: 100 },
    position: { x: 50, y: 50, z: 0 },
    production: null,
  };
}

function plantFrame(sequence: number, buildings: Snapshot['buildings'], overrides: Partial<Snapshot> = {}) {
  return feed(
    sample(sequence, {
      capturedAt: new Date(sequence * 250).toISOString(),
      enemies: [{ playerId: 2, unitCount: 0, units: [], buildingCount: buildings?.length, buildings }],
      ...overrides,
    }),
  );
}

test('敌方建筑清零只播报一次摧毁，我方单位和建筑只显示阵营和名称', () => {
  const tracker = new BattleReportTracker();
  const frame = (sequence: number, current: number) =>
    plantFrame(sequence, [enemyPlant(current)], {
      units: [{ ...unit('a'), health: { current, max: 100 } }],
      buildings: [{ ...enemyPlant(current), instanceId: 'own', name: '发电厂' }],
      buildingCount: 1,
    });
  tracker.receive(frame(1, 100));
  tracker.receive(frame(2, 10));
  const { events } = tracker.receive(frame(3, 0));
  assert.deepEqual(
    events.slice(0, 3).map(e => [e.kind, e.text]),
    [
      ['destroyed', '敌方瞬息发电机'],
      ['lost', '我方发电厂'],
      ['lost', '我方维和步兵'],
    ],
  );
  assert.equal(tracker.receive(frame(4, 0)).events, events);
  for (let i = 5; i <= 10; i++) assert.equal(tracker.receive(plantFrame(i, [])).events, events);
});

test('残血建筑跳过零血帧时，需要最近受击且连续近距离确认原址空置一秒', () => {
  const tracker = new BattleReportTracker();
  tracker.receive(plantFrame(1, [enemyPlant(60)]));
  tracker.receive(plantFrame(2, [enemyPlant(15)]));
  const before = tracker.receive(plantFrame(3, [enemyPlant(15)]));
  for (let i = 4; i < 8; i++) assert.equal(tracker.receive(plantFrame(i, [])).events, before.events);
  const { events } = tracker.receive(plantFrame(8, []));
  assert.equal(events[0].kind, 'destroyed');
  assert.equal(events[0].text, '敌方瞬息发电机');
  assert.equal(tracker.receive(plantFrame(9, [])).events, events);
});

test('失去视野、名册不全、侦察中断、占领和采集间断都不会推断摧毁', () => {
  const plant = enemyPlant(10);
  for (const frame of [
    plantFrame(4, [{ ...plant, localVisibility: 'hidden' }]),
    plantFrame(4, [{ ...plant, localVisibility: 'unknown' }]),
    plantFrame(4, [plant]),
    plantFrame(4, [], { enemies: [{ playerId: 2, unitCount: 0, units: [], buildings: [], buildingCount: 1 }] }),
    plantFrame(4, [], { units: [unit('a', 300)] }),
    plantFrame(4, [], { units: [{ ...unit('a'), containment: 'garrisoned' }] }),
    plantFrame(4, [], { buildings: [plant], buildingCount: 1 }),
    plantFrame(4, [], { freshness: 'stale' }),
    plantFrame(4, [], { matchId: 'new' }),
    plantFrame(6, []),
  ]) {
    const tracker = new BattleReportTracker();
    tracker.receive(plantFrame(1, [enemyPlant(40)]));
    tracker.receive(plantFrame(2, [plant]));
    tracker.receive(plantFrame(3, []));
    tracker.receive(frame);
    for (let i = 5; i <= 11; i++)
      assert.ok(!tracker.receive(plantFrame(i, [])).events.some(e => e.kind === 'destroyed'));
  }
});

test('仅有低血量、未受重创或过早受击后消失都不播报摧毁', () => {
  for (const health of [
    [10, 10],
    [100, 90],
    [30, 10, 10, 10, 10, 10, 10],
  ]) {
    const tracker = new BattleReportTracker();
    health.forEach((hp, i) => tracker.receive(plantFrame(i + 1, [enemyPlant(hp)])));
    for (let i = 1; i <= 6; i++)
      assert.ok(!tracker.receive(plantFrame(health.length + i, [])).events.some(e => e.kind === 'destroyed'));
  }
});

test('同批敌军按名称汇总，忽略不可见单位、驻军和建筑，视野闪烁不重复计数', () => {
  const tracker = new BattleReportTracker();
  const enemy = (id: string, name = '坦克杀手') => ({
    ...unit(id),
    typeId: name,
    name,
    localVisibility: 'visible' as const,
  });
  const yard = {
    typeId: 'yard',
    name: '帝国建造场',
    position: { x: 2, y: 4, z: 0 },
    health: null,
    production: null,
  };
  const capture = (sequence: number, ms: number, units: Snapshot['units'], buildings: Snapshot['buildings'] = []) =>
    tracker.receive(
      feed(
        sample(sequence, {
          capturedAt: new Date(ms).toISOString(),
          enemies: [{ playerId: 2, unitCount: units.length, units, buildings }],
        }),
      ),
    );
  capture(1, 0, []);
  const a = enemy('a');
  const b = enemy('b');
  const c = enemy('c', '帝国武士');
  const first = capture(
    2,
    950,
    [a, b, { ...enemy('hidden'), localVisibility: 'hidden' }, { ...enemy('held'), containment: 'garrisoned' }],
    [{ ...yard, localVisibility: 'unknown' }],
  );
  assert.equal(first.events[0].text, '发现敌方坦克杀手 ×2');
  const second = capture(3, 1050, [b, c], [{ ...yard, localVisibility: 'visible' }]);
  assert.deepEqual(second.events, [
    {
      ...first.events[0],
      text: '发现敌方坦克杀手 ×2、帝国武士 ×1、帝国建造场 ×1',
      shortText: '敌方坦克杀手 ×2、帝国武士 ×1、帝国建造场 ×1',
    },
    first.events[1],
  ]);
  assert.equal(first.events[0].text, '发现敌方坦克杀手 ×2');
  assert.equal(capture(4, 1250, [a, b, c], [{ ...yard, localVisibility: 'hidden' }]).events, second.events);
  assert.equal(capture(5, 1650, [], []).events, second.events);
  const next = capture(6, 1950, [enemy('d')]);
  assert.equal(next.events.length, 3);
  assert.equal(next.events[0].text, '发现敌方坦克杀手');
  assert.equal(next.events[1], second.events[0]);
});

test('同批我方新增、训练完成、生产订单和敌方发现各自播报', () => {
  const tracker = new BattleReportTracker();
  const barracks = {
    instanceId: 'yard',
    typeId: 'yard',
    name: '兵营',
    position: { x: 2, y: 4, z: 0 },
    health: null,
  };
  tracker.receive(
    feed(
      sample(1, {
        enemies: [],
        buildingCount: 1,
        buildings: [{ ...barracks, production: [] }],
      }),
      'demo',
    ),
  );
  const units = ['a', 'b', 'c', 'trained-1', 'trained-2'].map(id => unit(id));
  const { events } = tracker.receive(
    feed(
      sample(2, {
        units,
        unitCount: units.length,
        enemies: [{ playerId: 2, unitCount: 1, units: [{ ...unit('b'), localVisibility: 'visible' }] }],
        buildingCount: 1,
        buildings: [{ ...barracks, production: [{ typeId: 'pk', name: '维和步兵', progress: 0 }] }],
      }),
      'demo',
    ),
  );
  assert.deepEqual(
    events.slice(0, -1).map(e => [e.kind, e.text]),
    [
      ['spotted', '发现敌方维和步兵'],
      ['production', '兵营新增订单「维和步兵」'],
      ['production', '训练完成，维和步兵 ×2'],
      ['added', '我方新增维和步兵 ×2'],
    ],
  );
  assert.deepEqual(
    events.slice(0, -1).map(e => [e.kind, e.shortText ?? e.text]),
    [
      ['spotted', '敌方维和步兵'],
      ['production', '维和步兵'],
      ['production', '维和步兵 ×2'],
      ['added', '维和步兵 ×2'],
    ],
  );
});

test('实机播报省略生产建筑和我方新增前缀，跨帧合并时保留名称和数量', () => {
  const tracker = new BattleReportTracker();
  const barracks = {
    instanceId: 'barracks',
    typeId: 'barracks',
    name: '新兵训练营',
    position: { x: 2, y: 4, z: 0 },
    health: null,
  };
  const capture = (sequence: number, units: Snapshot['units']) =>
    tracker.receive(
      feed(
        sample(sequence, {
          capturedAt: new Date(sequence * 200).toISOString(),
          units,
          unitCount: units.length,
          buildingCount: 1,
          buildings: [
            { ...barracks, production: sequence === 1 ? [] : [{ typeId: 'pk', name: '维和步兵', progress: 0 }] },
          ],
        }),
      ),
    );
  capture(1, []);
  const javelin = { ...unit('j1'), name: '标枪导弹兵' };
  const first = capture(2, [javelin]);
  assert.deepEqual(
    first.events.slice(0, 2).map(e => [e.kind, e.shortText, e.text]),
    [
      ['production', '维和步兵', '新兵训练营新增订单「维和步兵」'],
      ['added', '标枪导弹兵', '我方新增标枪导弹兵'],
    ],
  );
  const next = capture(3, [javelin, { ...unit('j2'), name: '标枪导弹兵' }, unit('p1')]);
  assert.equal(next.events[1].shortText, '标枪导弹兵 ×2、维和步兵 ×1');
});

test('首帧按可见目标汇总，过期恢复和换局都重新分批', () => {
  const tracker = new BattleReportTracker();
  const capture = (sequence: number, ids: string[], overrides: Partial<Snapshot> = {}) =>
    tracker.receive(
      feed(
        sample(sequence, {
          capturedAt: new Date(sequence * 100).toISOString(),
          enemies: [
            { playerId: 2, unitCount: ids.length, units: ids.map(id => ({ ...unit(id), localVisibility: 'visible' })) },
          ],
          ...overrides,
        }),
      ),
    );
  const initial = capture(1, ['a', 'b']);
  assert.equal(initial.events[0].text, '发现敌方维和步兵 ×2');
  capture(2, [], { freshness: 'stale' });
  const resumed = capture(3, ['c']);
  assert.equal(resumed.events.length, 4);
  assert.equal(resumed.events[0].text, '发现敌方维和步兵');
  const next = capture(4, ['c'], { matchId: 'next' });
  assert.equal(next.events.length, 2);
  assert.equal(next.events[0].text, '发现敌方维和步兵');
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
    ['captured', 'build', 'production', 'power', 'observation'],
  );
  assert.equal(report.netCredits, -800);
});

test('changing language reuses the same observation, group identity and membership', async t => {
  t.after(() => {
    void i18n.changeLanguage('zh-CN');
  });
  const tracker = new BattleReportTracker();
  const snapshot = sample(1);
  const { events } = tracker.receive(feed(snapshot));
  snapshot.buildings = [
    { typeId: 'AlliedRefinery', name: '精炼厂', position: { x: 100, y: 200, z: 0 }, health: null, production: null },
  ];
  const resources = () => overlays(snapshot, undefined, { resources: true, threats: false, tasks: false, sdk: false });
  const rings = resources();
  assert.equal(rings.length, 1);
  const original = events.map(e => e.text);
  const ids = events.map(e => e.id);
  const before = battleGroups(snapshot)[0];
  assert.equal(before.unit, '维和步兵');
  await i18n.changeLanguage('en-US');
  const after = battleGroups(snapshot)[0];
  assert.equal(after.unit, 'Peacekeeper');
  assert.deepEqual(resources(), rings);
  assert.equal(after.id, before.id);
  assert.deepEqual(after.memberIds, before.memberIds);
  assert.match(events[0].text, /Observing/);
  assert.deepEqual(
    events.map(e => e.id),
    ids,
  );
  await i18n.changeLanguage('zh-CN');
  assert.deepEqual(
    events.map(e => e.text),
    original,
  );
});
