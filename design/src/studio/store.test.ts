import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllGlobals());

it('连续切换不会丢失上一步，重置保留当前方案，历史导航复原场景', async () => {
  const browser = new EventTarget();
  vi.stubGlobal('window', browser);
  vi.stubGlobal('location', { hash: '#/battle/map/observe?bot=rush' });
  const { useStudio } = await import('./store');
  const { navigate, reset } = useStudio.getState();

  navigate({ version: 'units' });
  navigate({ scene: 'stale' });
  expect(location.hash).toBe('#/battle/units/stale?bot=rush');
  const previous = location.hash;
  reset();
  expect(location.hash).toBe('#/battle/units/observe');

  location.hash = previous;
  browser.dispatchEvent(new Event('hashchange'));
  expect(useStudio.getState().route).toEqual({
    prototype: 'battle',
    version: 'units',
    scene: 'stale',
    params: { bot: 'rush' },
  });
});
