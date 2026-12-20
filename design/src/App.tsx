import { lazy, Suspense, useEffect } from 'react';
import { HashRouter, Link, Navigate, NavLink, Outlet, Route, Routes, useLocation } from 'react-router';
import {
  Bot,
  ChevronLeft,
  ChevronRight,
  History as HistoryIcon,
  Layers,
  Play,
  Radar,
  Settings as SettingsIcon,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PlayCenter } from './workbench/Play';
import { SessionBar, useSessionLifecycle } from './workbench/Battle';
import { useSettings } from './workbench/settings/store';

const Bots = lazy(() => import('./workbench/bots/Bots'));
const History = lazy(() => import('./workbench/history/History'));
const Settings = lazy(() => import('./workbench/settings/Settings'));
const Battle = lazy(() => import('./workbench/BattleLayout'));
const Studio = lazy(() => import('./studio/Studio'));

const navigation = [
  { path: '/play', label: '对战中心', icon: Play },
  { path: '/bots', label: '机器人', icon: Bot },
  { path: '/history', label: '对战记录', icon: HistoryIcon },
  { path: '/settings', label: '设置', icon: SettingsIcon },
];

function AppLayout() {
  const collapsed = useSettings(state => state.sidebarCollapsed);
  const toggleLabel = collapsed ? '展开侧边栏' : '收起侧边栏';
  return (
    <div className="workspace" data-collapsed={collapsed}>
      <aside className="sidebar">
        <Link className="brand" to="/play" aria-label="RA3 Agent 首页">
          <Radar aria-hidden className="size-7 text-primary" />
          <span>
            RA3 <span className="text-muted-foreground">Agent</span>
          </span>
        </Link>
        <Button
          className="sidebar-toggle absolute top-8 -right-3.5 size-7 rounded-full bg-card text-muted-foreground hover:text-foreground"
          variant="outline"
          size="icon"
          title={toggleLabel}
          aria-label={toggleLabel}
          aria-controls="main-navigation"
          aria-expanded={!collapsed}
          onClick={() => useSettings.setState({ sidebarCollapsed: !collapsed })}
        >
          {collapsed ? <ChevronRight aria-hidden /> : <ChevronLeft aria-hidden />}
        </Button>
        <nav id="main-navigation" aria-label="主导航" className="side-nav">
          {navigation.map(({ path, label, icon: Icon }) => (
            <NavLink key={path} to={path} aria-label={label}>
              <Icon aria-hidden />
              <span>{label}</span>
            </NavLink>
          ))}
          <Link to="/studio" aria-label="原型库">
            <Layers aria-hidden />
            <span>原型库</span>
          </Link>
        </nav>
      </aside>
      <main className="min-w-0">
        <SessionBar />
        <Outlet />
      </main>
    </div>
  );
}

function WorkspaceRoutes() {
  const { pathname, search } = useLocation();
  const theme = useSettings(state => state.theme);
  useSessionLifecycle();
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => {
    if (pathname.startsWith('/studio')) return;
    const title = navigation.find(item => pathname.startsWith(item.path))?.label ?? '对战';
    document.title = title + ' · RA3 Agent 原型';
    window.scrollTo(0, 0);
  }, [pathname]);

  return (
    <Suspense
      fallback={
        <p role="status" className="p-10 text-center text-muted-foreground">
          正在载入…
        </p>
      }
    >
      <Routes>
        <Route element={<AppLayout />}>
          <Route path="/play" element={<PlayCenter />} />
          <Route path="/bots/*" element={<Bots />} />
          <Route path="/history/*" element={<History />} />
          <Route path="/settings/*" element={<Settings />} />
        </Route>
        <Route path="/battle/:version/:scene" element={<Navigate replace to={'/studio' + pathname + search} />} />
        <Route path="/battle/*" element={<Battle />} />
        <Route path="/studio/*" element={<Studio />} />
        <Route path="*" element={<Navigate replace to="/play" />} />
      </Routes>
    </Suspense>
  );
}

export function App() {
  // The URL drives controlled inputs, including the two history filters.
  return (
    <HashRouter useTransitions={false}>
      <WorkspaceRoutes />
    </HashRouter>
  );
}
