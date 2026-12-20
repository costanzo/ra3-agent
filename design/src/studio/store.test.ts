import { expect, it } from 'vitest';
import { studioPath, studioRoute } from './store';

it('评审路由带独立前缀，连续更新、历史记录和重置保留选中方案', () => {
  const start = studioRoute('#/studio/battle/map/observe?bot=rush');
  const first = studioPath(start, { version: 'units' });
  const second = studioPath(studioRoute(first), { scene: 'stale' });
  expect(second).toBe('/studio/battle/units/stale?bot=rush');
  expect(studioPath(studioRoute(second), { scene: 'observe', params: {} })).toBe('/studio/battle/units/observe');
  expect(studioRoute(first)).toEqual({ ...start, version: 'units' });
});
