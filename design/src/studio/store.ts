import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { formatRoute, parseRoute, type Prototype, type Route } from './route';

const entries = import.meta.glob<Prototype>('../prototypes/*/index.ts', { eager: true, import: 'default' });
export const catalog = Object.values(entries);
if (!catalog.length || new Set(catalog.map(entry => entry.id)).size !== catalog.length) {
  throw new Error('请至少注册一个原型，并使用唯一的原型 ID。');
}

// Product and studio share one HashRouter. The studio never rewrites a product URL.
export function studioRoute(path: string) {
  return parseRoute(catalog, path.replace(/^#?\/studio\/?/, ''));
}

export function studioPath(route: Route, patch: Partial<Route>) {
  const next =
    patch.prototype && patch.prototype !== route.prototype
      ? parseRoute(catalog, patch.prototype)
      : { ...route, ...patch };
  return '/studio' + formatRoute(next).slice(1);
}

export function useStudio() {
  const { pathname, search } = useLocation();
  const go = useNavigate();
  const route = studioRoute(pathname + search);
  const [focused, focus] = useState(false);
  const [revision, revise] = useState(0);

  function navigate(patch: Partial<Route>) {
    // The hash already reflects the last edit even when React has not rendered it yet.
    go(studioPath(studioRoute(location.hash), patch));
  }

  function reset() {
    const current = catalog.find(entry => entry.id === route.prototype)!;
    navigate({ scene: current.scenes[0].id, params: {} });
    revise(value => value + 1);
  }
  return { route, focused, revision, navigate, reset, focus };
}
