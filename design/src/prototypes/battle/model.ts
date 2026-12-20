export const scenes = [
  { id: 'observe', label: '仅观察' },
  { id: 'setup', label: '准备对战' },
  { id: 'menu', label: '游戏菜单' },
  { id: 'waiting', label: '等待快照' },
  { id: 'control', label: '自动指挥' },
  { id: 'paused', label: '已暂停' },
  { id: 'stale', label: '快照过期' },
  { id: 'offline', label: '启动器未连接' },
] as const;

export type Scene = (typeof scenes)[number]['id'];

export const bots = [
  { id: 'baseline', name: '盟军自动对战', description: '扩张采矿，组织小队侦察和防守。' },
  { id: 'rush', name: '双兵营快攻', description: '双兵营持续出兵，集结步兵进攻。' },
] as const;

export type BotId = (typeof bots)[number]['id'];

export type Snapshot = {
  map: string;
  time: string;
  funds: number;
  powerUsed: number;
  powerTotal: number;
  units: readonly { name: string; count: number; task: string; position: [number, number] }[];
};

export type BattleState = {
  status: string;
  hint: string;
  snapshot: Snapshot | null;
  actions: readonly { label: string; to: Scene }[];
};

const snapshot: Snapshot = {
  map: '无限岛',
  time: '06:42',
  funds: 8750,
  powerUsed: 80,
  powerTotal: 150,
  units: [
    { name: '维和步兵', count: 12, task: '前线集结', position: [47, 51] },
    { name: '标枪导弹兵', count: 6, task: '掩护步兵', position: [34, 61] },
    { name: '警犬', count: 2, task: '侧翼侦察', position: [34, 32] },
    { name: '采矿车', count: 2, task: '采集矿石', position: [24, 78] },
  ],
};

const stop = { label: '停止机器人', to: 'setup' } as const;
const pause = { label: '暂停', to: 'paused' } as const;
const observe = { label: '仅观察', to: 'observe' } as const;

const states: Record<Scene, BattleState> = {
  setup: {
    status: '准备对战',
    hint: '机器人入局后会先观察，等你授权后再指挥。',
    snapshot: null,
    actions: [{ label: '准备对战', to: 'menu' }],
  },
  menu: {
    status: '游戏菜单',
    hint: '等待开始单机遭遇战。',
    snapshot: null,
    actions: [{ label: '模拟入局', to: 'observe' }, stop],
  },
  waiting: {
    status: '等待快照',
    hint: '已进入对局，收到首帧数据后开始观察。',
    snapshot: null,
    actions: [{ label: '模拟收到快照', to: 'observe' }, stop],
  },
  observe: {
    status: '仅观察',
    hint: '启用后，机器人将使用本局资金并调度部队。',
    snapshot,
    actions: [{ label: '启用自动指挥', to: 'control' }, pause, stop],
  },
  control: {
    status: '自动指挥',
    hint: '机器人正在管理基地和部队。',
    snapshot,
    actions: [pause, observe, stop],
  },
  paused: {
    status: '已暂停',
    hint: '机器人已暂停，游戏仍在继续。',
    snapshot,
    actions: [{ label: '恢复观察', to: 'observe' }, stop],
  },
  stale: {
    status: '快照已过期',
    hint: '当前显示上次采集的数据，恢复更新前无法启用自动指挥。',
    snapshot,
    actions: [{ label: '模拟恢复', to: 'observe' }, stop],
  },
  offline: {
    status: '启动器未连接',
    hint: '无法获取对局数据，请重新连接启动器。',
    snapshot: null,
    actions: [{ label: '重新连接', to: 'setup' }],
  },
};

export function battleState(scene: Scene): BattleState {
  return states[scene];
}
