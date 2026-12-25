import { useState, type ReactNode } from 'react';
import { ArrowRight, Play, Radio } from 'lucide-react';
import type { Feed } from '../../feed';
import { battleStatus, botName, canTakeControl, type Battle } from '@/lib/use-battle';
import { BackgroundSound } from './background-sound';
import { AdvisorSettings } from './advisor';
import type { GameDockControls } from '@/lib/use-game-dock';

declare const __DESKTOP_VERSION__: string;

type Props = { battle: Battle; feed: Feed };
const autoControlKey = 'desktop-auto-control';
const autoRecordKey = 'desktop-auto-record';

function guidance(feed: Feed, autoControl: boolean) {
  if (feed.connection !== 'connected') return '正在等待对局恢复。';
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
      return autoControl ? '地图载入后，机器人将自动指挥。' : '地图载入后，机器人将先观察本局。';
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
  if (!active && !back && !setup) return null;
  const controlling = !!active && agent?.mode === 'control';
  const observing = !!active && agent?.mode === 'observe';
  const label = active ? botName(active) : '手动对局';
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
        {active && !observing && agent?.canObserve && (
          <button className="agent-button" disabled={busy} onClick={() => void changeMode('observe')}>
            仅观察
          </button>
        )}
        {active && !controlling && agent?.matchId && (
          <button
            className="agent-button"
            data-tone="primary"
            title="允许使用本局资金并调度部队"
            disabled={busy || !ready}
            onClick={() => void changeMode('control')}
          >
            启用自动指挥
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
            disabled={pending === 'switch-mode'}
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
        {setup && <EndDemo battle={battle} />}
        {back && (
          <button className="bot-text-button" onClick={back}>
            返回对战 <ArrowRight size={15} />
          </button>
        )}
      </div>
    </section>
  );
}

function EndDemo({ battle }: { battle: Battle }) {
  if (!battle.library?.nativeAvailable || battle.library.ownedLauncher !== 'demo') return null;
  return (
    <button
      className="agent-button"
      disabled={!battle.canSwitchMode}
      title="停止机器人并切回实机模式"
      onClick={() => void battle.setDemoMode(false)}
    >
      {battle.pending === 'switch-mode' ? '正在结束…' : '结束演示'}
    </button>
  );
}

export function BattleSetup({
  battle,
  feed,
  inMatch,
  manage,
  resume,
  settings,
}: Props & { inMatch: boolean; manage: () => void; resume: () => void; settings: () => void }) {
  const { library, selected, active, busy, request, pending, launchMode: mode } = battle;
  const [autoControl, setAutoControl] = useState(() => localStorage.getItem(autoControlKey) !== 'false');
  const [autoRecord, setAutoRecord] = useState(() => localStorage.getItem(autoRecordKey) === 'true');
  const status = feed.connection === 'connected' ? feed.status : undefined;
  const building = selected && library?.work[selected.id]?.phase === 'building';
  if (active) {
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
        <p>{library?.connectionError ?? guidance(feed, !!library?.autoControl)}</p>
        <EndDemo battle={battle} />
      </section>
    );
  }
  const startLabel = inMatch ? (autoControl ? '启动自动指挥' : '启动观察') : '准备对战';
  return (
    <section className="setup" aria-label="机器人对战">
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
            disabled={busy || !library}
            value={selected?.id ?? ''}
            onChange={event => void request({ type: 'select', id: event.target.value })}
          >
            {!selected && <option value="">正在读取机器人…</option>}
            {library?.items.map(item => (
              <option key={item.id} value={item.id}>
                {botName(item)}
              </option>
            ))}
          </select>
        </div>
        {selected && selected.kind !== 'example' && (
          <p className="trust-note">
            仅运行可信{selected.kind === 'project' ? '项目，准备时会执行构建' : '脚本'}。{selected.path}
          </p>
        )}
        <div className="setup-options">
          <label className="setup-auto-control" title="允许机器人使用本局资金并调度部队">
            <input
              type="checkbox"
              checked={autoControl}
              disabled={busy || !library}
              onChange={event => {
                const enabled = event.target.checked;
                localStorage.setItem(autoControlKey, String(enabled));
                setAutoControl(enabled);
              }}
            />
            {inMatch ? '启动后自动指挥' : '开局自动指挥'}
          </label>
          <label className="setup-auto-record" title="每局保存机器人决策，赛后可在「对战记录」中回放">
            <input
              type="checkbox"
              checked={autoRecord}
              disabled={busy || !library}
              onChange={event => {
                const enabled = event.target.checked;
                localStorage.setItem(autoRecordKey, String(enabled));
                setAutoRecord(enabled);
              }}
            />
            {inMatch ? '启动后自动录制' : '开局自动录制'}
          </label>
        </div>
        <button
          type="button"
          className="agent-button prepare"
          data-tone="primary"
          disabled={busy || library?.switchingMode || !selected || !status || status.buildSupport === 'unsupported'}
          onClick={async () => {
            if (!selected) return;
            const result = await request({ type: 'prepare', mode, id: selected.id, autoControl, autoRecord });
            if (result.ok && inMatch) resume();
          }}
        >
          <Play size={16} />
          {building ? '正在构建…' : pending === 'prepare' ? '正在加载…' : startLabel}
        </button>
      </div>
      {!inMatch && (
        <div className="setup-footer">
          <p role="status">
            {!status
              ? (library?.connectionError ?? '正在准备对局…')
              : mode === 'demo'
                ? '演示模式已开启，无需启动游戏。'
                : guidance(feed, autoControl)}
          </p>
          {mode === 'demo' && library?.nativeAvailable && (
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
  theme,
  setTheme,
  dock,
}: Props & { theme: string; setTheme: (value: string) => void; dock: GameDockControls }) {
  const tabs = {
    game: '游戏',
    advisor: '战局参谋',
    appearance: '外观',
    about: '关于',
  };
  const [tab, setTab] = useState<keyof typeof tabs>('game');
  const [diagnosticMessage, setDiagnosticMessage] = useState('');
  const [diagnosticBusy, setDiagnosticBusy] = useState(false);
  const status = feed.connection === 'connected' ? feed.status : undefined;
  const sound = feed.connection === 'connected' ? feed.sound : null;
  const { library, launchMode, canSwitchMode, setDemoMode } = battle;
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
            <h2>{tabs.game}</h2>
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
            <div className="setting-row">
              <div>
                <strong id="demo-label">演示模式</strong>
                <p id="demo-help">
                  {library?.nativeAvailable === false
                    ? '当前平台仅支持演示，无需启动游戏。'
                    : battle.pending === 'switch-mode'
                      ? '正在切换模式…'
                      : battle.external
                        ? '当前对局由其他程序提供，无法在这里切换模式。'
                        : battle.active
                          ? '切换模式会停止当前机器人和录制。'
                          : '开启后，无需启动游戏即可模拟对局。'}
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
                onClick={() => void setDemoMode(!demo)}
              />
            </div>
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
            <details className="troubleshooting">
              <summary>故障排查</summary>
              {status?.source === 'native' && status.gameBuild && <p>游戏版本 {status.gameBuild}</p>}
              {status?.captureHealth && (
                <p>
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
                </p>
              )}
              <div className="bot-filters">
                <button className="agent-button" disabled={diagnosticBusy} onClick={() => void diagnostic('export')}>
                  导出故障报告
                </button>
                <button className="agent-button" disabled={diagnosticBusy} onClick={() => void diagnostic('open')}>
                  打开报告目录
                </button>
              </div>
              {diagnosticMessage && <p role="status">{diagnosticMessage}</p>}
            </details>
          </section>
        </section>
      </div>
    </>
  );
}
