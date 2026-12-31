import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import type { AgentStatus } from '../../agent-api';
import type { DesktopApi, Feed, MatchMap, Snapshot, UnitOrder } from '../../feed';
import type { BattleGroup } from './battle-report';
import { executeOrder, planOrder } from './field-order';
import { availableMembers, inBox, refreshSelections, selectionGroup } from './control-groups';

function setup(native = false) {
  const units: Snapshot['units'] = [1, 2, 3].map(n => ({
    typeId: 'Peacekeeper',
    name: '维和步兵',
    observationId: 'u' + n,
    health: { current: 100, max: 100 },
    position: { x: 100, y: 200, z: 0 },
    ...(native
      ? { nativeId: n, nativeControl: { stance: 'guard' as const } }
      : { control: { instanceId: 'id' + n, stance: 'guard' as const } }),
  }));
  units[2].containment = 'garrisoned';
  const snapshot: Snapshot = {
    matchId: 'one',
    freshness: 'fresh',
    capturedAt: new Date().toISOString(),
    sequence: 1,
    player: { id: 1, credits: 100 },
    unitCount: units.length,
    units,
  };
  const feed: Feed = {
    connection: 'connected',
    status: {
      gameBuild: 'test',
      buildSupport: 'supported',
      gamePhase: 'in_match',
      source: native ? 'native' : 'demo',
      matchId: 'one',
      snapshotState: 'fresh',
    },
    snapshot,
    snapshotReason: null,
    sound: null,
  };
  const group: BattleGroup = {
    id: 'one',
    name: '一队',
    task: '警戒',
    unit: '维和步兵',
    count: 3,
    memberIds: ['u1', 'u2', 'u3'],
    members: units,
  };
  const agent = {
    mode: 'control',
    matchId: 'one',
    canObserve: true,
    canControl: true,
    bot: { sequence: 1 },
  } as AgentStatus;
  const map: MatchMap = {
    matchId: snapshot.matchId,
    terrain: {
      name: 'test',
      width: 400,
      height: 400,
      step: 50,
      columns: 9,
      rows: 9,
      waterHeight: 0,
      elevations: Array(81).fill(10),
    },
  };
  const read = () => ({ feed, agent, groups: [group], map });
  const plan = (task = 'hold_ground') => {
    const order = planOrder(feed, group, task, map);
    if (typeof order === 'string') assert.fail(order);
    return order;
  };
  return { feed, snapshot, group, agent, read, plan, map };
}

function stub(api: Partial<DesktopApi>) {
  Object.assign(globalThis, { window: { ra3: api } });
}
afterEach(() => {
  Reflect.deleteProperty(globalThis, 'window');
});

test('整组只提交一次，驻防与新加入的成员不参与，重复确认无效', async () => {
  const { plan, group, read, snapshot } = setup();
  const proposal = plan();
  assert.equal(proposal.count, 2);
  assert.match(proposal.description, /跳过 1/);
  const sent: UnitOrder[] = [];
  let sending = false;
  stub({
    orderUnit: async order => {
      assert.equal(sending, false);
      sending = true;
      await Promise.resolve();
      sent.push(order);
      group.memberIds.shift();
      delete snapshot.units[2].containment;
      sending = false;
      return { ok: true, receipt: { status: 'applied', sequence: sent.length + 1 } };
    },
  });
  assert.match(await executeOrder(proposal, read), /2\/2/);
  await executeOrder(proposal, read);
  assert.deepEqual(sent, [
    {
      matchId: 'one',
      unitId: 'id1',
      action: { type: 'group', members: ['id2'], order: { type: 'set_stance', stance: 'hold_ground' } },
    },
  ]);
});

test('手动框选只收编可控成员，明细截断保留编号，死亡和控制 ID 变化清理所有引用', () => {
  const { snapshot } = setup();
  const available = availableMembers(snapshot, false);
  const actors = [...available.values()];
  assert.deepEqual(
    actors.map(a => a.handle),
    ['id1', 'id2'],
  );
  const state = {
    current: { slot: 0, actors },
    saved: new Map([
      [0, actors],
      [9, actors],
    ]),
  };
  assert.equal(selectionGroup(state.current, snapshot)?.slot, 0);
  const incomplete = { ...snapshot, units: snapshot.units.slice(1) };
  assert.equal(refreshSelections(state, incomplete, availableMembers(incomplete, false)), state);
  snapshot.units[0].control!.instanceId = 'replacement';
  const changed = refreshSelections(state, snapshot, availableMembers(snapshot, false));
  assert.deepEqual(changed.current.actors, [actors[1]]);
  assert.deepEqual(changed.saved.get(9), [actors[1]]);
  snapshot.units[1].health = { current: 0, max: 100 };
  const lost = refreshSelections(changed, snapshot, availableMembers(snapshot, false));
  assert.equal(lost.saved.size, 0);
  assert.equal(selectionGroup(lost.current, snapshot), undefined);
  assert.ok(inBox({ x: 15, y: 2 }, { x: 2, y: 10 }, { x: 3, y: 10 }));
  assert.ok(!inBox({ x: 2, y: 10 }, { x: 15, y: 2 }, { x: 16, y: 9 }));
});

test('手动编组可统一混合姿态，选定的目标点不使用回防落点', async () => {
  const { read, plan, snapshot } = setup();
  const stance = plan();
  snapshot.units[0].control!.stance = 'hold_ground';
  const sent: UnitOrder[] = [];
  stub({
    orderUnit: async order => {
      sent.push(order);
      return { ok: true, receipt: { status: 'applied', sequence: 2 } };
    },
  });
  assert.match(await executeOrder(stance, read), /2\/2/);
  const move = { type: 'move' as const, mode: 'attack' as const, target: { x: 25, y: 31 } };
  assert.match(await executeOrder({ ...stance, task: '行进攻击', action: move }, read), /2\/2/);
  assert.deepEqual(sent[1].action, { type: 'group', members: ['id2'], order: move });
});

test('权限变更、快照过期、切局或成员身份变化时不发送，拒绝未知指令', async () => {
  let calls = 0;
  stub({
    orderUnit: async () => {
      calls++;
      return { ok: false, reason: 'input_busy' };
    },
  });
  for (const mode of ['observe', 'paused', 'stale', 'expired', 'switch', 'changed', 'missing'] as const) {
    const { feed, agent, group, snapshot, read, plan } = setup();
    assert.equal(typeof planOrder(feed, group, '随便进攻'), 'string');
    const proposal = plan();
    if (mode === 'stale') snapshot.freshness = 'stale';
    if (mode === 'expired') snapshot.capturedAt = new Date(0).toISOString();
    if (mode === 'switch') snapshot.matchId = 'two';
    if (mode === 'observe' || mode === 'paused') agent.mode = mode;
    if (mode === 'changed') snapshot.units[1].control!.instanceId = 'new';
    await executeOrder(proposal, mode === 'missing' ? () => null : read);
  }
  assert.equal(calls, 0);
});

test('没有机器人或未收到首次决策时，不允许通过编组指令发令', async () => {
  const { agent, plan, read } = setup();
  const pending = { ...agent, bot: { ...agent.bot!, sequence: undefined } };
  for (const status of [pending, { ...agent, bot: undefined }]) {
    assert.match(await executeOrder(plan(), () => ({ ...read(), agent: status })), /指挥权限或快照已变化/);
  }
});

test('超过 32 个单位时按批校验，暂停或指令未确认后停止发送并明示部分结果', async () => {
  const { agent, read, plan, group, snapshot } = setup();
  for (let i = 4; i <= 34; i++) {
    const id = 'u' + i;
    group.memberIds.push(id);
    snapshot.units.push({
      ...snapshot.units[0],
      observationId: id,
      control: { instanceId: 'id' + i, stance: 'guard' },
    });
  }
  snapshot.unitCount = group.count = snapshot.units.length;
  let calls = 0;
  stub({
    orderUnit: async () => {
      calls++;
      agent.mode = 'paused';
      return { ok: true, receipt: { status: 'applied', sequence: 2 } };
    },
  });
  assert.match(await executeOrder(plan(), read), /32\/33/);
  assert.equal(calls, 1);
  agent.mode = 'control';
  stub({
    orderUnit: async () => {
      calls++;
      throw new Error('offline');
    },
  });
  assert.match(await executeOrder(plan(), read), /0\/33.*可能已转为手动/);
  assert.equal(calls, 2);
});

test('原生操作只使用 nativeId，姿态不隐式攻击，确认回防时重新核对同局地形', async () => {
  const { feed, group, snapshot, plan, read, map } = setup(true);
  const sent: unknown[] = [];
  stub({
    orderUnit: async order => {
      sent.push(order);
      return { ok: true, receipt: { status: 'submitted', sequence: sent.length + 1 } };
    },
  });
  await executeOrder(plan('aggressive'), read);
  assert.deepEqual(sent, [
    {
      matchId: 'one',
      unitId: '1',
      action: { type: 'group', members: ['2'], order: { type: 'set_stance', stance: 'aggressive' } },
    },
  ]);
  snapshot.buildings = [
    { typeId: '0x61A093F6', name: '建造场', position: { x: 150, y: 150, z: 0 }, health: null, production: null },
  ];
  assert.equal(typeof planOrder(feed, group, 'defend_base'), 'string');
  const move = plan('defend_base');
  sent.length = 0;
  await executeOrder(move, read);
  assert.deepEqual(sent, [
    {
      matchId: 'one',
      unitId: '1',
      action: { type: 'group', members: ['2'], order: { type: 'move', target: { x: 350, y: 150 } } },
    },
  ]);
  const retry = plan('defend_base');
  map.matchId = 'two';
  assert.match(await executeOrder(retry, read), /0\/2/);
  assert.equal(sent.length, 1);
});

test('回防只采用唯一建造场附近有高程和水位依据的陆地，避开水面、陡坡和建筑', () => {
  const { feed, group, snapshot, plan, map } = setup();
  const yard = {
    typeId: 'AlliedConstructionYard',
    name: '建造场',
    position: { x: 150, y: 150, z: 10 },
    health: null,
    production: null,
  };
  snapshot.buildings = [yard];
  const refused = () => assert.equal(typeof planOrder(feed, group, 'defend_base', map), 'string');
  const { terrain } = map;
  terrain.waterHeight = null;
  refused();
  terrain.waterHeight = 0;
  snapshot.buildings.push(yard);
  refused();
  snapshot.buildings.pop();
  snapshot.buildingCount = 2;
  refused();
  snapshot.buildingCount = 1;
  // Only the east and north candidates are within the map.
  const north = { type: 'move', target: { x: 150, y: 350 } };
  terrain.elevations[3 * 9 + 5] = -10;
  assert.deepEqual(plan('defend_base').action, north);
  terrain.elevations[3 * 9 + 5] = 100;
  assert.deepEqual(plan('defend_base').action, north);
  terrain.elevations[3 * 9 + 5] = 10;
  snapshot.mapBuildings = [{ ...yard, typeId: 'OilDerrick', position: { x: 350, y: 150, z: 10 } }];
  assert.deepEqual(plan('defend_base').action, north);
  terrain.elevations[7 * 9 + 3] = 0;
  refused();
});
