import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type MatchRecord = {
  id: string;
  map: string;
  bot: string;
  profile: string;
  version: string;
  modelName: string;
  mode: 'demo' | 'native';
  result: '胜利' | '战败' | '已结束';
  startedAt: number;
  seconds: number;
  reserve: number;
  strategy: string;
  events: { time: number; text: string }[];
};

const baseline = {
  map: '无限岛',
  bot: '盟军自动对战',
  profile: '默认方案',
  version: 'v1.0.0',
  modelName: '本地策略',
  reserve: 600,
  strategy: '均衡',
  mode: 'demo',
} as const;

const samples: MatchRecord[] = [
  {
    ...baseline,
    id: 'sample-1',
    startedAt: Date.parse('2026-12-19T20:18:00+08:00'),
    seconds: 402,
    result: '胜利',
    events: [
      { time: 0, text: '进入对局，机器人仅观察' },
      { time: 23, text: '启用自动指挥' },
      { time: 72, text: '警犬侦察北侧通道' },
      { time: 164, text: '步兵向中央道路集结' },
      { time: 330, text: '标枪导弹兵掩护前线' },
      { time: 402, text: '对局结束，取得胜利' },
    ],
  },
  {
    ...baseline,
    id: 'sample-2',
    startedAt: Date.parse('2026-12-19T19:35:00+08:00'),
    bot: '双兵营快攻',
    profile: '激进快攻',
    strategy: '激进',
    reserve: 300,
    seconds: 298,
    result: '战败',
    events: [
      { time: 0, text: '进入对局，机器人仅观察' },
      { time: 18, text: '启用自动指挥' },
      { time: 98, text: '两座训练营开始补员' },
      { time: 178, text: '步兵沿中路推进' },
      { time: 298, text: '基地失守，对局结束' },
    ],
  },
  {
    ...baseline,
    id: 'sample-3',
    startedAt: Date.parse('2026-12-18T18:30:00+08:00'),
    seconds: 121,
    result: '已结束',
    events: [
      { time: 0, text: '进入对局，机器人仅观察' },
      { time: 102, text: '快照已过期，保留上次观测' },
      { time: 121, text: '手动结束对局' },
    ],
  },
];

type HistoryState = {
  records: MatchRecord[];
  add: (record: MatchRecord) => void;
};

export const useHistory = create<HistoryState>()(
  persist(
    set => ({
      records: samples,
      add: record => set(({ records }) => ({ records: [record, ...records.filter(item => item.id !== record.id)] })),
    }),
    { name: 'ra3-design-history' },
  ),
);
