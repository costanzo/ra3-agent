import { Monitor, Moon, Sun } from 'lucide-react';
import { Navigate, NavLink, Outlet, Route, Routes } from 'react-router';
import { Button } from '@/components/ui/button';
import { Models } from './Models';
import { useSettings } from './store';

function Toggle({
  label,
  setting,
}: {
  label: string;
  setting: 'launchOnStartup' | 'minimizeToTray' | 'backgroundSound';
}) {
  const value = useSettings(state => state[setting]);
  return (
    <label className="row cursor-pointer">
      {label}
      <input
        type="checkbox"
        role="switch"
        checked={value}
        onChange={() => useSettings.setState({ [setting]: !value })}
        className="h-6 w-11 cursor-pointer appearance-none rounded-full bg-muted-foreground p-1 transition-colors checked:bg-primary after:block after:size-4 after:rounded-full after:bg-background after:transition-transform checked:after:translate-x-5"
      />
    </label>
  );
}

function General() {
  return (
    <>
      <label className="row">
        界面语言
        <select className="field" disabled>
          <option>简体中文</option>
        </select>
      </label>
      <Toggle label="开机时启动" setting="launchOnStartup" />
      <Toggle label="关闭窗口时最小化到托盘" setting="minimizeToTray" />
      <p className="subtle pt-4">原型仅支持简体中文。系统选项只保存在当前浏览器。</p>
    </>
  );
}

function Appearance() {
  const theme = useSettings(state => state.theme);
  return (
    <div className="row">
      <span>主题</span>
      <div className="flex flex-wrap gap-2" role="group" aria-label="主题">
        {(
          [
            ['light', '浅色', Sun],
            ['dark', '深色', Moon],
            ['system', '跟随系统', Monitor],
          ] as const
        ).map(([value, label, Icon]) => (
          <Button
            key={value}
            variant={theme === value ? 'default' : 'outline'}
            size="sm"
            onClick={() => useSettings.setState({ theme: value })}
            aria-pressed={theme === value}
          >
            <Icon aria-hidden />
            {label}
          </Button>
        ))}
      </div>
    </div>
  );
}

function Game() {
  const path = useSettings(state => state.gamePath);
  return (
    <>
      <label className="row">
        游戏路径
        <input
          className="field sm:w-80"
          value={path}
          placeholder="自动检测"
          onChange={event => useSettings.setState({ gamePath: event.target.value })}
        />
      </label>
      <Toggle label="在后台播放游戏声音" setting="backgroundSound" />
      <p className="subtle pt-4">游戏选项仅用于预览，不会启动游戏或修改实际声音。</p>
    </>
  );
}

function Advanced() {
  const { dataPath, logLevel } = useSettings();
  return (
    <>
      <label className="row">
        日志级别
        <select
          className="field"
          value={logLevel}
          onChange={event => useSettings.setState({ logLevel: event.target.value })}
        >
          <option value="warn">仅警告和错误</option>
          <option value="info">常规</option>
          <option value="debug">详细调试</option>
        </select>
      </label>
      <label className="row">
        模拟数据目录
        <input
          className="field sm:w-80"
          value={dataPath}
          onChange={event => useSettings.setState({ dataPath: event.target.value })}
        />
      </label>
    </>
  );
}

function About() {
  return (
    <dl className="rows">
      <div className="row">
        <dt>RA3 Agent 桌面版</dt>
        <dd>0.1.0</dd>
      </div>
      <div className="row">
        <dt>TypeScript SDK</dt>
        <dd>0.1.0</dd>
      </div>
      <div className="row">
        <dt>开源许可</dt>
        <dd>MIT</dd>
      </div>
    </dl>
  );
}

const pages = [
  ['general', '常规', General],
  ['appearance', '外观', Appearance],
  ['game', '游戏', Game],
  ['models', 'AI 模型', Models],
  ['advanced', '高级', Advanced],
  ['about', '关于', About],
] as const;

function SettingsLayout() {
  return (
    <section className="page">
      <h1 className="page-title">设置</h1>
      <div className="settings-content">
        <nav className="tabs" aria-label="设置分类">
          {pages.map(([path, label]) => (
            <NavLink key={path} to={'/settings/' + path}>
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="rows min-w-0">
          <Outlet />
        </div>
      </div>
    </section>
  );
}

export default function Settings() {
  return (
    <Routes>
      <Route element={<SettingsLayout />}>
        <Route index element={<Navigate replace to="/settings/general" />} />
        {pages.map(([path, , Page]) => (
          <Route key={path} path={path} element={<Page />} />
        ))}
        <Route path="*" element={<Navigate replace to="/settings/general" />} />
      </Route>
    </Routes>
  );
}
