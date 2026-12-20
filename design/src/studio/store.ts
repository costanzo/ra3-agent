import { create } from 'zustand';
import { formatRoute, parseRoute, type Prototype, type Route } from './route';

const entries = import.meta.glob<Prototype>('../prototypes/*/index.ts', { eager: true, import: 'default' });
export const catalog = Object.values(entries);
if (!catalog.length || new Set(catalog.map(entry => entry.id)).size !== catalog.length) {
  throw new Error('请至少注册一个原型，并使用唯一的原型 ID。');
}

type Studio = {
  route: Route;
  focused: boolean;
  revision: number;
  navigate: (patch: Partial<Route>) => void;
  reset: () => void;
  focus: (focused: boolean) => void;
};

function readRoute() {
  const route = parseRoute(catalog, location.hash);
  const hash = formatRoute(route);
  if (location.hash !== hash) history.replaceState(null, '', hash);
  return route;
}

export const useStudio = create<Studio>((set, get) => ({
  route: readRoute(),
  focused: false,
  revision: 0,
  navigate(patch) {
    const { route } = get();
    const next =
      patch.prototype && patch.prototype !== route.prototype
        ? parseRoute(catalog, '#/' + patch.prototype)
        : { ...route, ...patch };
    // hashchange is asynchronous. A second edit must see the first one immediately.
    location.hash = formatRoute(next);
    set({ route: next });
  },
  reset() {
    const { route, revision } = get();
    const current = catalog.find(entry => entry.id === route.prototype)!;
    get().navigate({ scene: current.scenes[0].id, params: {} });
    set({ revision: revision + 1 });
  },
  focus: focused => set({ focused }),
}));

function syncRoute() {
  if (formatRoute(useStudio.getState().route) === location.hash) return;
  useStudio.setState({ route: readRoute() });
}
window.addEventListener('hashchange', syncRoute);
if (import.meta.hot) import.meta.hot.dispose(() => window.removeEventListener('hashchange', syncRoute));
