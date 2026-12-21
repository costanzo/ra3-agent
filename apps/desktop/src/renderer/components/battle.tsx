import { useState, type ReactNode } from 'react';
import { ArrowRight, Play, Radio } from 'lucide-react';
import type { Feed } from '../../feed';
import { battleStatus, botName, canTakeControl, type Battle } from '@/lib/use-battle';
import { BackgroundSound } from './background-sound';
import { AdvisorSettings } from './advisor';
import type { GameDockControls } from '@/lib/use-game-dock';

declare const __DESKTOP_VERSION__: string;

type Props = { battle: Battle; feed: Feed };

function guidance(feed: Feed) {
  if (feed.connection !== 'connected') return '连接启动器后，机器人会先观察对局。';
  if (feed.status.buildSupport === 'unsupported') return '请使用 Steam 终极典藏版 1.12。';
  if (feed.status.source === 'demo') return '演示会自动进入下一局。';
  switch (feed.status.gamePhase) {
    case 'waiting_for_game':
      return '请启动《红色警戒 3》，进入单机遭遇战。';
    case 'unknown':
      return '已检测到游戏，正在确认对局状态。';
    case 'menu':
      return '请在游戏中开始一局单机遭遇战。';
    case 'loading':
      return '地图载入后，机器人将先观察本局。';
    case 'in_match':
      return '启用自动指挥后，机器人会使用本局资金并调度部队。';
  }
}

export function BattleBar({
  battle,
  feed,
  back,
  setup,
  children,
}: Props & { back?: () => void; setup?: () => void; children?: ReactNode }) {
  const { active, agent, changingMode, changeMode, busy, request, pending } = battle;
  if (!active && !back && !setup && (!agent || agent.mode === 'paused' || agent.bot)) return null;
  const controlling = agent?.mode === 'control';
  const observing = agent?.mode === 'observe';
  const label = active ? botName(active) : agent?.mode === 'paused' ? '手动对局' : '内置小队';
  const ready = canTakeControl(feed, agent);
  return (
    <section className="battle-bar" aria-label="当前指挥">
      <strong title={label}>{label}</strong>
      <span
        role="status"
        data-live={controlling && ready}
        data-warning={!!agent?.bot?.error || agent?.reason === 'stale'}
      >
        <Radio size={15} />
        {battleStatus(feed, agent)}
      </span>
      {children}
      <div className="agent-actions">
        {controlling && (
          <button
            className="agent-button"
            data-tone="primary"
            disabled={changingMode}
            onClick={() => void changeMode('paused')}
          >
            暂停
          </button>
        )}
        {!observing && agent?.canObserve && (
          <button className="agent-button" disabled={busy} onClick={() => void changeMode('observe')}>
            仅观察
          </button>
        )}
        {!controlling && agent?.matchId && (active || observing) && (
          <button
            className="agent-button"
            data-tone="primary"
            title="允许使用本局资金并调度部队"
            disabled={busy || !ready}
            onClick={() => void changeMode('control')}
          >
            {active ? '启用自动指挥' : '小队自动指挥'}
          </button>
        )}
        {observing && (
          <button className="agent-button" disabled={changingMode} onClick={() => void changeMode('paused')}>
            暂停
          </button>
        )}
        {active && (
          <button
            className="agent-button"
            disabled={pending === 'stop-launcher'}
            onClick={() => void request({ type: 'stop' })}
          >
            停止机器人
          </button>
        )}
        {setup && !active && (
          <button className="agent-button" onClick={setup}>
            选择机器人
          </button>
        )}
        {setup && battle.library?.ownedLauncher === 'demo' && <Disconnect battle={battle} />}
        {back && (
          <button className="bot-text-button" onClick={back}>
            返回对战 <ArrowRight size={15} />
          </button>
        )}
      </div>
    </section>
  );
}

function Disconnect({ battle }: { battle: Battle }) {
  const mode = battle.library?.ownedLauncher;
  if (!mode) return <span className="external-note">切换模式请先关闭外部启动器。</span>;
  return (
    <button
      className="agent-button"
      disabled={battle.busy}
      title={mode === 'demo' ? '停止机器人并退出本次演示' : '停止机器人并断开实机'}
      onClick={() => void battle.request({ type: 'stop-launcher' })}
    >
      {battle.pending === 'stop-launcher' ? '正在断开…' : mode === 'demo' ? '结束演示' : '断开实机'}
    </button>
  );
}

export function BattleSetup({
  battle,
  feed,
  manage,
  resume,
  settings,
}: Props & { manage: () => void; resume: () => void; settings: () => void }) {
  const { library, selected, active, busy, request, pending, launchMode: mode } = battle;
  const status = feed.connection === 'connected' ? feed.status : undefined;
  const inMatch = status?.gamePhase === 'in_match';
  const connecting = pending === 'prepare' || pending === 'launcher';
  const building = selected && library?.work[selected.id]?.phase === 'building';
  if (active && status) {
    if (inMatch)
      return (
        <section className="setup waiting">
          <h2>{botName(active)}</h2>
          <p>{battleStatus(feed, battle.agent)}</p>
          <button className="agent-button prepare" data-tone="primary" onClick={resume}>
            继续当前对战
          </button>
        </section>
      );
    return (
      <section className="setup waiting">
        <h1>{battleStatus(feed, battle.agent)}</h1>
        <p>{guidance(feed)}</p>
        <Disconnect battle={battle} />
      </section>
    );
  }
  const current = active ?? selected;
  const title = active ? '恢复连接' : '机器人对战';
  return (
    <section className="setup" aria-label={title}>
      {active && <h2>{title}</h2>}
      <div className="setup-fields">
        <div className="setup-choice">
          <div className="field-title">
            <label htmlFor="battle-bot">选择机器人</label>
            {!inMatch && (
              <button className="bot-text-button" onClick={manage}>
                管理机器人
              </button>
            )}
          </div>
          <select
            id="battle-bot"
            disabled={!!active || busy || !library}
            value={current?.id ?? ''}
            onChange={event => void request({ type: 'select', id: event.target.value })}
          >
            {!current && <option value="">正在读取机器人…</option>}
            {library?.items.map(item => (
              <option key={item.id} value={item.id}>
                {botName(item)}
              </option>
            ))}
          </select>
        </div>
        {current && current.kind !== 'example' && !active && (
          <p className="trust-note">
            仅运行可信{current.kind === 'project' ? '项目，准备时会执行构建' : '脚本'}。{current.path}
          </p>
        )}
        <button
          type="button"
          className="agent-button prepare"
          data-tone="primary"
          disabled={busy || !current || feed.connection === 'connecting' || status?.buildSupport === 'unsupported'}
          onClick={async () => {
            if (!current) return;
            const result = await request(
              active ? { type: 'launcher', mode } : { type: 'prepare', mode, id: current.id },
            );
            if (result.ok && inMatch) resume();
          }}
        >
          <Play size={16} />
          {building
            ? '正在构建…'
            : connecting
              ? status
                ? '正在加载…'
                : '正在连接…'
              : active
                ? '重新连接'
                : inMatch
                  ? '启动观察'
                  : '准备对战'}
        </button>
      </div>
      {!inMatch && (
        <div className="setup-footer">
          <p>
            {status
              ? guidance(feed)
              : mode === 'demo'
                ? '演示模式已开启，无需启动游戏。'
                : current?.kind === 'example'
                  ? '进入盟军单机遭遇战后，可启用自动指挥。'
                  : '进入单机遭遇战后，机器人会先观察本局。'}
          </p>
          {status && <Disconnect battle={battle} />}
          {!status && mode === 'demo' && library?.nativeAvailable && (
            <button className="bot-text-button" onClick={settings}>
              更改设置
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export function Settings({
  feed,
  battle,
  initial,
  theme,
  setTheme,
  dock,
}: Props & { initial: 'game' | 'advisor'; theme: string; setTheme: (value: string) => void; dock: GameDockControls }) {
  const tabs = {
    game: '游戏与启动器',
    advisor: '战局参谋',
    appearance: '外观',
    diagnostics: '实机诊断',
    about: '关于',
  };
  const [tab, setTab] = useState<keyof typeof tabs>(initial);
  const [diagnosticMessage, setDiagnosticMessage] = useState('');
  const [diagnosticBusy, setDiagnosticBusy] = useState(false);
  const status = feed.connection === 'connected' ? feed.status : undefined;
  const sound = feed.connection === 'connected' ? feed.sound : null;
  const { library, busy, request, launchMode, canSwitchMode, setDemoMode } = battle;
  const demo = launchMode === 'demo';
  async function diagnostic(action: 'export' | 'open') {
    setDiagnosticMessage('');
    setDiagnosticBusy(true);
    try {
      const reply = await window.ra3.matchDiagnostics(action);
      if (!reply.ok) setDiagnosticMessage(reply.reason);
      else if (reply.file) setDiagnosticMessage('报告已保存至 ' + reply.file);
    } catch {
      setDiagnosticMessage('无法完成诊断操作。');
    } finally {
      setDiagnosticBusy(false);
    }
  }

  return (
    <>
      <h1>设置</h1>
      <div className="settings-layout">
        <nav aria-label="设置导航">
          {(Object.keys(tabs) as (keyof typeof tabs)[]).map(key => (
            <button key={key} aria-current={tab === key ? 'page' : undefined} onClick={() => setTab(key)}>
              {tabs[key]}
            </button>
          ))}
        </nav>
        <section className="settings">
          <section hidden={tab !== 'game'}>
            <h2>游戏与启动器</h2>
            {library?.nativeAvailable && (
              <div className="setting-row">
                <div>
                  <strong id="dock-label">一体化对战</strong>
                  <p id="dock-help">进入实机对局时，游戏窗口靠左上角，指挥中心占用右侧和下方。需要窗口模式。</p>
                </div>
                <button
                  className="setting-switch dock-setting"
                  type="button"
                  role="switch"
                  aria-labelledby="dock-label"
                  aria-describedby="dock-help"
                  aria-checked={dock.enabled}
                  onClick={() => dock.toggle(!dock.enabled)}
                />
              </div>
            )}
            <div className="setting-row demo-setting">
              <div>
                <strong id="demo-label">演示模式</strong>
                <p id="demo-help">
                  {library?.nativeAvailable === false
                    ? '当前平台仅支持演示，无需启动游戏。'
                    : library?.ownedLauncher
                      ? demo
                        ? '结束演示后可切回实机。'
                        : '断开实机后可切换到演示。'
                      : status
                        ? '当前使用外部启动器，关闭后可切换。'
                        : '开启后，点「准备对战」即可模拟对局，无需启动游戏。'}
                </p>
              </div>
              <button
                className="setting-switch demo-switch"
                role="switch"
                type="button"
                aria-labelledby="demo-label"
                aria-describedby="demo-help"
                aria-checked={demo}
                disabled={!canSwitchMode}
                onClick={() => setDemoMode(!demo)}
              />
            </div>
            <div className="setting-row">
              <div>
                <strong>{status ? (demo ? '演示已连接' : '实机已连接') : '启动器未连接'}</strong>
                <p>
                  {status
                    ? library?.ownedLauncher
                      ? '由 RA3 Agent 启动'
                      : '外部启动器'
                    : '自动查找随附的启动器，找不到时可手动选择。'}
                </p>
              </div>
              {status || library?.ownedLauncher ? (
                <Disconnect battle={battle} />
              ) : (
                <button
                  className="agent-button"
                  disabled={busy || !library || feed.connection === 'connecting'}
                  onClick={() => void request({ type: 'launcher', mode: launchMode })}
                >
                  {demo ? '启动演示' : '连接实机'}
                </button>
              )}
            </div>
            {library?.launcherPath && (!status || library.ownedLauncher) && <p>{library.launcherPath}</p>}
            {status?.source === 'native' && (
              <p>
                {status.gameBuild ?? '自动检测游戏进程'} · {guidance(feed)}
              </p>
            )}
          </section>
          <section className="setting-row" hidden={tab !== 'game'}>
            <h2>游戏声音</h2>
            <BackgroundSound
              key={sound?.state === 'ready' ? sound.sessionId : feed.connection}
              sound={sound}
              connection={feed.connection}
            />
          </section>
          <div hidden={tab !== 'advisor'}>
            <AdvisorSettings />
          </div>
          <section hidden={tab !== 'appearance'}>
            <h2>外观</h2>
            <div className="setting-row">
              <strong>主题</strong>
              <div className="agent-actions">
                {Object.entries({ dark: '深色', light: '浅色', system: '跟随系统' }).map(([value, name]) => (
                  <button
                    key={value}
                    className="agent-button"
                    aria-pressed={theme === value}
                    onClick={() => setTheme(value)}
                  >
                    {name}
                  </button>
                ))}
              </div>
            </div>
          </section>
          <section hidden={tab !== 'about'}>
            <h2>RA3 Agent</h2>
            <p>桌面版本 {__DESKTOP_VERSION__}</p>
            <p>界面语言 · 简体中文</p>
          </section>
          <section className="bot-health" hidden={tab !== 'diagnostics'}>
            <h2>实机诊断</h2>
            <div className="bot-filters">
              <button className="agent-button" disabled={diagnosticBusy} onClick={() => void diagnostic('export')}>
                导出故障报告
              </button>
              <button className="agent-button" disabled={diagnosticBusy} onClick={() => void diagnostic('open')}>
                打开自动报告目录
              </button>
              {status?.captureHealth && (
                <span>
                  {status.captureHealth.pid ? '进程 ' + status.captureHealth.pid + ' · ' : ''}
                  {
                    {
                      unknown: '窗口未知',
                      no_visible_window: '未发现可见窗口',
                      responsive: '窗口正常',
                      unresponsive: '窗口无响应',
                    }[status.captureHealth.window]
                  }{' '}
                  · 采集 {status.captureHealth.pollMs} ms
                </span>
              )}
            </div>
            {diagnosticMessage && (
              <p role="status" className="bot-path">
                {diagnosticMessage}
              </p>
            )}
          </section>
        </section>
      </div>
    </>
  );
}
