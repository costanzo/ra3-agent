import { describe, expect, it } from 'vitest';
import battle from '@/prototypes/battle';
import { formatRoute, parseRoute } from './route';

describe('评审链接', () => {
  const catalog = [battle, { ...battle, id: 'example', label: '示例' }];
  it('首屏与失效链接回退到可用版本和场景', () => {
    expect(formatRoute(parseRoute(catalog, ''))).toBe('#/battle/map/observe');
    expect(formatRoute(parseRoute(catalog, '#/example/old/stale'))).toBe('#/example/map/stale');
    expect(parseRoute(catalog, '#/removed/units/stale?bot=rush')).toEqual(parseRoute(catalog, ''));
  });
  it('切换版本后，可以还原同一个场景和原型参数', () => {
    const initial = parseRoute(catalog, '#/battle/map/stale?bot=rush');
    const link = formatRoute({ ...initial, version: 'units' });
    expect(link).toBe('#/battle/units/stale?bot=rush');
    expect(parseRoute(catalog, link)).toEqual({ ...initial, version: 'units' });
  });
});
