import { useState } from 'react';
import type { Feed } from '../../feed';
import { battleStatus, botName, canTakeControl, type Battle } from '@/lib/use-battle';
import { BackgroundSound } from './background-sound';
import { AdvisorSettings } from './advisor';

type Props = { battle: Battle; feed: Feed };
type Mode = 'native' | 'demo';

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

export function BattleBar({ battle, feed }: Props) {
  const { active, agent, changingMode, changeMode, busy, request, pending } = battle;
  if (!active && (!agent || agent.mode === 'paused' || agent.bot)) return null;
  const controlling = agent?.mode === 'control';
  const observing = agent?.mode === 'observe';
  const label = active ? botName(active) : '内置小队';
  const ready = canTakeControl(feed, agent);
  return (
    <section className="battle-bar" aria-label="当前指挥">
      <strong title={label}>{label}</strong>
      <span
        role="status"
        data-live={controlling && ready}
        data-warning={!!agent?.bot?.error || agent?.reason === 'stale'}
      >
        {battleStatus(feed, agent)}
      </span>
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
        {!controlling && agent?.matchId && (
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
      title="同时停止当前机器人和本应用启动的连接"
      onClick={() => void battle.request({ type: 'stop-launcher' })}
    >
      {battle.pending === 'stop-launcher' ? '正在断开…' : mode === 'demo' ? '结束演示' : '断开实机'}
    </button>
  );
}

export function BattleSetup({ battle, feed, manage }: Props & { manage: () => void }) {
  const { library, selected, active, busy, request, pending } = battle;
  const [choice, setChoice] = useState<Mode>('native');
  const status = feed.connection === 'connected' ? feed.status : undefined;
  const mode = status?.source ?? (library?.nativeAvailable ? choice : 'demo');
  const inMatch = status?.gamePhase === 'in_match';
  const connecting = pending === 'prepare' || pending === 'launcher';
  const building = selected && library?.work[selected.id]?.phase === 'building';
  if (active && status) {
    if (inMatch) return null;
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
    <section className="setup" data-compact={inMatch} aria-label={title}>
      {!inMatch && <h1>{title}</h1>}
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
        {!inMatch && !status && (
          <fieldset disabled={busy || !library}>
            <legend>运行模式</legend>
            <div className="mode-picker">
              {(['native', 'demo'] as const).map(value => (
                <label key={value}>
                  <input
                    type="radio"
                    name="mode"
                    value={value}
                    disabled={value === 'native' && !library?.nativeAvailable}
                    checked={mode === value}
                    onChange={() => setChoice(value)}
                  />
                  {value === 'native' ? '实机对战' : '演示模式'}
                </label>
              ))}
            </div>
          </fieldset>
        )}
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
          onClick={() =>
            current && void request(active ? { type: 'launcher', mode } : { type: 'prepare', mode, id: current.id })
          }
        >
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
                ? '无需启动游戏。进入演示对局后可启用自动指挥。'
                : current?.kind === 'example'
                  ? '将自动连接启动器。进入盟军单机遭遇战后，可启用自动指挥。'
                  : '进入单机遭遇战后，机器人会先观察本局。'}
          </p>
          {status && <Disconnect battle={battle} />}
        </div>
      )}
    </section>
  );
}

export function Settings({ feed, battle }: Props) {
  const [diagnosticMessage, setDiagnosticMessage] = useState('');
  const [diagnosticBusy, setDiagnosticBusy] = useState(false);
  const status = feed.connection === 'connected' ? feed.status : undefined;
  const sound = feed.connection === 'connected' ? feed.sound : null;
  const { library, busy, request } = battle;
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
    <section className="settings">
      <h1>设置</h1>
      <section>
        <h2>游戏与启动器</h2>
        <div className="setting-row">
          <div>
            <strong>{status ? (status.source === 'demo' ? '演示模式' : '实机对战') : '启动器未连接'}</strong>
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
            <div className="agent-actions">
              {library?.nativeAvailable && (
                <button
                  className="agent-button"
                  disabled={busy}
                  onClick={() => void request({ type: 'launcher', mode: 'native' })}
                >
                  连接实机
                </button>
              )}
              <button
                className="agent-button"
                disabled={busy}
                onClick={() => void request({ type: 'launcher', mode: 'demo' })}
              >
                启动演示
              </button>
            </div>
          )}
        </div>
        {library?.launcherPath && (!status || library.ownedLauncher) && <p>{library.launcherPath}</p>}
        {status?.source === 'native' && (
          <p>
            {status.gameBuild ?? '自动检测游戏进程'} · {guidance(feed)}
          </p>
        )}
      </section>
      <section className="setting-row">
        <h2>游戏声音</h2>
        <BackgroundSound
          key={sound?.state === 'ready' ? sound.sessionId : feed.connection}
          sound={sound}
          connection={feed.connection}
        />
      </section>
      <AdvisorSettings />
      <section className="bot-health">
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
  );
}
