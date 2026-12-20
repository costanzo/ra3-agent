import { afterEach, beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
    },
  });
  vi.resetModules();
});

afterEach(() => vi.unstubAllGlobals());

it('切换机器人时配置只取自对应脚本，模型引用和版本随已选方案保存', async () => {
  const { useBots } = await import('./store');
  const { bots, select, saveProfile } = useBots.getState();
  select('baseline', 'steady');
  select('rush', 'steady');
  expect(useBots.getState().profileId).toBe('default');
  const profile = { ...bots[1].profiles[0], version: 'v0.9.0', id: 'test', name: '测试', modelId: 'sample' };
  saveProfile('rush', profile);
  select('rush', 'test');
  vi.resetModules();
  const restored = (await import('./store')).useBots.getState();
  expect(restored.selectedId).toBe('rush');
  expect(restored.profileId).toBe('test');
  expect(restored.bots[1].profiles.at(-1)).toEqual(profile);
  expect(restored.bots[0]).toEqual(bots[0]);
});

it('编辑新机器人的方案不修改原始模板和已保存的旧对象', async () => {
  const { useBots } = await import('./store');
  const { createBot, saveProfile } = useBots.getState();
  const id = createBot('测试脚本', 'baseline');
  const original = useBots.getState().bots[0].profiles[0];
  saveProfile(id, { ...original, reserve: 0 });
  expect(useBots.getState().bots.at(-1)?.profiles[0].reserve).toBe(0);
  expect(original.reserve).toBe(600);
  expect(useBots.getState().bots[0].profiles[0].reserve).toBe(600);
});
