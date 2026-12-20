import { describe, expect, it } from 'vitest';
import { battleState, scenes, type Scene } from './model';

describe('对局原型', () => {
  it('每次入局先观察，明确授权后才接管，暂停后可恢复观察', () => {
    const primary = (scene: Scene) => battleState(scene).actions[0]?.to;
    expect(primary('setup')).toBe('menu');
    expect(primary('menu')).toBe('observe');
    expect(primary('waiting')).toBe('observe');
    expect(primary('observe')).toBe('control');
    expect(primary('control')).toBe('paused');
    expect(primary('paused')).toBe('observe');
    expect(primary('offline')).toBe('setup');
  });

  it('快照过期保留上一帧，恢复后仍需重新授权', () => {
    const stale = battleState('stale');
    expect(stale.snapshot).not.toBeNull();
    expect(stale.snapshot).toEqual(battleState('observe').snapshot);
    expect(stale.actions[0]?.to).toBe('observe');
    const canControl = scenes.filter(({ id }) => battleState(id).actions.some(action => action.to === 'control'));
    expect(canControl.map(scene => scene.id)).toEqual(['observe']);
  });

  it.each(['observe', 'control', 'paused', 'stale'] as const)('在 %s 停止机器人后清空战况', scene => {
    const state = battleState(scene);
    expect(state.snapshot).not.toBeNull();
    expect(state.actions.at(-1)?.to).toBe('setup');
    expect(battleState('setup').snapshot).toBeNull();
  });

  it.each(['menu', 'waiting', 'offline'] as const)('在 %s 不展示上局数据', scene => {
    expect(battleState(scene).snapshot).toBeNull();
  });
});
