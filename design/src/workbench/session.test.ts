import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Profile } from './bots/store';

beforeEach(() => {
  vi.stubGlobal('window', { localStorage: { getItem: () => null, setItem: vi.fn() } });
  vi.resetModules();
});
afterEach(() => vi.unstubAllGlobals());

async function setup() {
  const { useSession } = await import('./session');
  const { useHistory } = await import('./history/store');
  const profile: Profile = { id: 'default', name: '方案', reserve: 725, strategy: '均衡', version: 'v1', modelId: '' };
  const { start, advance, finish } = useSession.getState();
  return {
    profile,
    start,
    advance,
    finish,
    current: () => useSession.getState().current,
    records: () => useHistory.getState().records,
  };
}

it('未进入对局前取消启动不会生成对战记录', async () => {
  const { profile, start, advance, finish, current, records } = await setup();
  const before = records();
  start('机器人', profile, 'native', '本地策略');
  expect(current()?.phase).toBe('offline');
  advance('control');
  expect(current()?.phase).toBe('offline');
  advance('menu');
  advance('waiting');
  expect(finish()).toBeUndefined();
  advance('observe');
  expect(current()).toBeNull();
  expect(records()).toEqual(before);
});

it('新局、暂停与快照恢复后均需经过观察才能接管', async () => {
  const { profile, start, advance, finish, current } = await setup();
  start('机器人', profile, 'demo', '本地策略');
  advance('waiting');
  advance('control');
  expect(current()?.phase).toBe('waiting');
  advance('observe');
  advance('control');
  expect(current()?.phase).toBe('control');
  for (const phase of ['paused', 'stale'] as const) {
    advance(phase);
    advance('control');
    expect(current()?.phase).toBe(phase);
    advance('observe');
    expect(current()?.phase).toBe('observe');
    advance('control');
  }
  finish();
  start('机器人', profile, 'demo', '本地策略');
  expect(current()?.phase).toBe('menu');
});

it('进行中的对战保留启动时的配置，历史仅写一次并记录各事件的时间', async () => {
  const { profile, start, advance, finish, current, records } = await setup();
  const count = records().length;
  start('机器人', profile, 'demo', '本地策略');
  const id = current()?.id;
  advance('waiting');
  advance('observe');
  profile.reserve = 500;
  start('另一个机器人', profile, 'native', '其他模型');
  expect(current()).toMatchObject({ id, bot: '机器人', reserve: 725 });
  expect(finish()).toBe(id);
  expect(finish()).toBeUndefined();
  expect(records()).toHaveLength(count + 1);
  const saved = records()[0];
  expect(saved).toMatchObject({ id, reserve: 725, version: 'v1', modelName: '本地策略' });
  expect(saved.events.at(-1)?.time).toBe(saved.seconds);
  expect(saved.events.every((event, i) => !i || event.time > saved.events[i - 1].time)).toBe(true);
});

async function battle() {
  const { profile, start, advance, current, records } = await setup();
  const { useSession } = await import('./session');
  function enter() {
    start('机器人', profile, 'demo', '本地策略');
    advance('waiting');
    advance('observe');
  }
  enter();
  return { ...useSession.getState(), enter, records, match: () => current()!, command: () => current()!.command! };
}

it('观察时拟令，启用指挥后仍须单独确认，重复确认只执行一次', async () => {
  const { ask, advance, confirm, command, match } = await battle();
  const original = command().field.squads[1].task;
  ask('让第 2 组回防');
  confirm();
  advance('control');
  expect(command().pending).toEqual({ squad: 2, task: '回防基地' });
  expect(command().field.squads[1].task).toBe(original);
  confirm();
  confirm();
  expect(command().pending).toBeUndefined();
  expect(command().field.squads[1].task).toBe('回防基地');
  expect(
    command()
      .field.friendly.filter(unit => unit.squad === 2)
      .every(unit => unit.status === '回防基地'),
  ).toBe(true);
  expect(match().logs.filter(log => log.kind === '指令')).toHaveLength(1);
});

it('换组、取消和暂停清除待发指令，暂停机器人时战场仍继续更新', async () => {
  const { advance, ask, select, cancel, command, match, tick } = await battle();
  advance('control');
  ask('进攻');
  select(2);
  expect(command().pending).toBeUndefined();
  ask('进攻');
  cancel();
  expect(command().pending).toBeUndefined();
  ask('进攻');
  advance('paused');
  expect(command().pending).toBeUndefined();
  const pausedAt = match().seconds;
  tick();
  expect(match().seconds).toBe(pausedAt + 1);
});

it('快照过期丢弃提案，冻结采集、聊天和指令，恢复后不会自动补发', async () => {
  const { ask, advance, tick, confirm, command, match } = await battle();
  advance('control');
  ask('进攻');
  advance('stale');
  expect(command().pending).toBeUndefined();
  const stale = structuredClone(match());
  tick();
  ask('让第 2 组回防');
  confirm();
  expect(match()).toEqual(stale);
  advance('observe');
  advance('control');
  confirm();
  expect(command().field).toEqual(stale.command!.field);
});

it('历史保留战报，排除采集日志和私聊，下一局不继承草稿、提案和选中编组', async () => {
  const { ask, edit, tick, command, match, records, finish, enter } = await battle();
  const initial = structuredClone(command());
  ask('私聊内容');
  ask('让第 2 组回防');
  edit('未发送的草稿');
  for (let t = 0; t < 5; t++) tick();
  const { time, text } = command().field.broadcasts[0];
  expect(time).toBe(match().seconds);
  expect(match().logs[0]).toMatchObject({ time, kind: '采集' });
  finish();
  const saved = records()[0];
  expect(saved.events).toContainEqual({ time, text });
  expect(saved).not.toHaveProperty('command');
  expect(saved).not.toHaveProperty('logs');
  expect(JSON.stringify(saved)).not.toMatch(/私聊内容|未发送的草稿|同步我方/);
  enter();
  expect(command()).toEqual(initial);
});
