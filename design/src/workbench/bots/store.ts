import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { bots as templates } from '@/prototypes/battle/model';

export type Profile = {
  id: string;
  name: string;
  version: string;
  reserve: number;
  strategy: string;
  modelId: string;
};

export type Bot = {
  id: string;
  name: string;
  description: string;
  profiles: Profile[];
  versions: { tag: string; notes: string }[];
};

const standard: Profile = {
  id: 'default',
  name: '默认方案',
  version: 'v1.0.0',
  reserve: 600,
  strategy: '均衡',
  modelId: '',
};

const seeds: Bot[] = templates.map(bot => ({
  ...bot,
  profiles:
    bot.id === 'baseline'
      ? [standard, { ...standard, id: 'steady', name: '稳健运营', reserve: 1200, strategy: '保守' }]
      : [
          { ...standard, reserve: 400 },
          { ...standard, id: 'aggressive', name: '激进快攻', reserve: 300, strategy: '激进' },
        ],
  versions: [
    {
      tag: standard.version,
      notes: bot.id === 'baseline' ? '增加侧翼侦察，优化扩矿时机。' : '步兵按威胁等级选择集火目标。',
    },
    { tag: 'v0.9.0', notes: '初始版本' },
  ],
}));

type BotStore = {
  bots: Bot[];
  selectedId: string;
  profileId: string;
  select: (botId: string, profileId?: string) => void;
  createBot: (name: string, templateId: string) => string;
  saveProfile: (botId: string, profile: Profile) => void;
};

export const useBots = create<BotStore>()(
  persist(
    (set, get) => ({
      bots: seeds,
      selectedId: seeds[0].id,
      profileId: standard.id,
      select(botId, profileId) {
        const bot = get().bots.find(item => item.id === botId);
        if (!bot) return;
        const profile = bot.profiles.find(item => item.id === profileId) ?? bot.profiles[0];
        set({ selectedId: bot.id, profileId: profile.id });
      },
      createBot(name, templateId) {
        const source = seeds.find(item => item.id === templateId) ?? seeds[0];
        const id = crypto.randomUUID();
        const bot = { ...source, id, name: name.trim(), profiles: [source.profiles[0]] };
        set({ bots: [...get().bots, bot], selectedId: id, profileId: bot.profiles[0].id });
        return id;
      },
      saveProfile(botId, profile) {
        const bot = get().bots.find(item => item.id === botId);
        if (!bot) return;
        const profiles = bot.profiles.some(item => item.id === profile.id)
          ? bot.profiles.map(item => (item.id === profile.id ? profile : item))
          : [...bot.profiles, profile];
        set({ bots: get().bots.map(item => (item === bot ? { ...bot, profiles } : item)) });
      },
    }),
    { name: 'ra3-design-bots' },
  ),
);
