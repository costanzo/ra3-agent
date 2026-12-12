import { useEffect, useState } from 'react';
import type { AgentMode, AgentStatus } from '../../agent-api';
import type { BotLibrary, BotRequest, LocalBot } from '../../bot-api';
import type { Feed } from '../../feed';

const modeNames: Record<AgentMode, string> = { observe: '仅观察', control: '自动指挥', paused: '已暂停' };

export function BotManagerPage({ feed }: { feed: Feed }) {
  const [library, setLibrary] = useState<BotLibrary>();
  const [agent, setAgent] = useState<AgentStatus>();
  const [pending, setPending] = useState<BotRequest['type'] | 'mode'>();
  const [error, setError] = useState('');
  const [view, setView] = useState<'decision' | 'logs'>('decision');

  useEffect(() => {
    const api = window.ra3;
    if (!api?.getBotLibrary) return;
    let active = true;
    let libraryUpdated = false;
    let agentUpdated = false;
    const unsubscribeLibrary = api.onBotLibraryChanged(value => {
      libraryUpdated = true;
      setLibrary(value);
    });
    const unsubscribeAgent = api.onAgentStatusChanged(value => {
      agentUpdated = true;
      setAgent(value);
    });
    void api.getBotLibrary().then(value => {
      if (active && !libraryUpdated) setLibrary(value);
    }, () => { if (active) setError('无法读取机器人列表。'); });
    void api.getAgentStatus().then(value => {
      if (active && !agentUpdated) setAgent(value);
    }, () => { if (active) setError('无法读取机器人状态。'); });
    return () => {
      active = false;
      unsubscribeLibrary();
      unsubscribeAgent();
    };
  }, []);

  const selectedWork = library?.selectedId ? library.work[library.selectedId] : undefined;
  useEffect(() => {
    if (selectedWork?.phase === 'error') setView('logs');
  }, [selectedWork?.phase]);

  async function request(value: BotRequest) {
    setPending(value.type);
    setError('');
    if (value.type === 'select' || value.type === 'import') setView('decision');
    if (value.type === 'install') setView('logs');
    if (value.type === 'start' || value.type === 'reload') setView('decision');
    try {
      const reply = await window.ra3.requestBot(value);
      if (!reply.ok) {
        setError(reply.reason);
      }
    } catch {
      setError('操作失败，请重试。');
    } finally {
      setPending(undefined);
    }
  }

  async function changeMode(mode: AgentMode) {
    setPending('mode');
    setError('');
    try {
      const status = await window.ra3.setAgentMode(mode, agent?.matchId ?? null);
      setAgent(status);
      if (status.mode !== mode) setError('对局状态已变化，请等待新快照。');
    } catch {
      setError('切换指挥模式失败，请重试。');
    } finally {
      setPending(undefined);
    }
  }

  const busy = !!pending || !!library?.busy;
  const selected = library?.items.find(item => item.id === library.selectedId);
  const active = library?.items.find(item => item.id === library.activeId);
  const isActive = !!selected && selected.id === active?.id;
  const work = selectedWork;
  const status = feed.connection === 'connected' ? feed.status : undefined;
  const bot = isActive ? agent?.bot : undefined;
  const waiting = !status ? '等待启动器'
    : status.gamePhase !== 'in_match' ? '等待对局'
    : !agent?.canObserve && !bot?.error ? '等待新快照' : '';
  const decisionWaiting = waiting || (work?.phase === 'building' ? '正在构建…' : '正在等待第一条决策…');
  const activity = work?.phase === 'building' ? '正在构建'
    : work?.phase === 'installing' ? '正在安装依赖'
    : isActive ? bot?.error ? '运行失败'
      : waiting || modeNames[agent?.mode ?? 'observe']
    : '未启动';
  const issue = error || (work?.phase === 'error' ? work.message : undefined) || bot?.error;
  const entry = work?.entry ?? selected?.entry ?? 'dist/bot.*';

  const select = (id: string) => { if (id) void request({ type: 'select', id }); };
  const itemName = (item: LocalBot) => item.name + (item.id === active?.id ? ' · 当前 Bot' : '');

  return (
    <section aria-label="机器人管理">
      {!status && <div className="bot-connection">
        <span>{pending === 'launcher' ? '正在启动并连接…' : '游戏连接'}</span>
        <div className="agent-actions">
          <button className="agent-button" type="button" disabled={busy} onClick={() => void request({ type: 'launcher', mode: 'demo' })}>启动演示</button>
          <button className="agent-button" type="button" disabled={busy} onClick={() => void request({ type: 'launcher', mode: 'native' })}>连接实机</button>
        </div>
      </div>}
      {issue && <p className="bot-issue" role="alert">{issue}</p>}
      <div className="bot-layout">
        <aside className="bot-list" aria-label="本地机器人">
          <div className="agent-actions bot-import">
            <button className="agent-button" type="button" disabled={busy || !library}
              onClick={() => void request({ type: 'import', kind: 'project' })}>导入项目</button>
            <button className="agent-button" type="button" disabled={busy || !library}
              onClick={() => void request({ type: 'import', kind: 'script' })}>选择脚本</button>
          </div>
          <label className="bot-picker">
            <span>本地机器人</span>
            <select value={selected?.id ?? ''} disabled={busy || !library} onChange={event => select(event.target.value)}>
              <option value="" disabled>选择机器人</option>
              {library?.items.map(item => <option value={item.id} key={item.id}>{itemName(item)}</option>)}
            </select>
          </label>
          <ul>
            {library?.items.map(item => <li key={item.id}>
              <button type="button" aria-pressed={selected?.id === item.id} disabled={busy} onClick={() => select(item.id)}>
                <strong>{item.name}</strong>
                <span>{item.id === active?.id ? '当前 Bot' : item.kind === 'example' ? '内置示例' : item.kind === 'project' ? '本地项目' : '脚本'}</span>
              </button>
            </li>)}
          </ul>
        </aside>
        <div className="bot-main">
          {!selected ? <div className="bot-empty">
            <h2>{library ? '选择要运行的机器人' : '正在读取机器人'}</h2>
            {library && <p>从 hello-bot 示例开始，或导入你自己的 TypeScript 项目。</p>}
          </div> : <>
            <header className="bot-heading">
              <div>
                <h2>{selected.name}</h2>
                {selected.path && <p className="bot-path" title={selected.path}>{selected.path}</p>}
              </div>
              <span className="bot-activity" data-control={isActive && agent?.mode === 'control'} role="status">{activity}</span>
            </header>
            {selected.kind === 'project' && !isActive && (
              <p className="bot-path">入口 {entry} · {work?.entry ? '已构建' : '待构建'}</p>
            )}
            {active && !isActive && <p className="bot-active-hint">
              当前运行 <button type="button" className="bot-text-button" disabled={busy} onClick={() => select(active.id)}>{active.name}</button>
              {agent?.mode === 'control' && <button type="button" className="agent-button" disabled={!!pending}
                onClick={() => void changeMode('paused')}>暂停当前 Bot</button>}
            </p>}
            <div className="agent-actions bot-actions">
              {!isActive && <button className="agent-button" data-tone="primary" type="button" disabled={busy}
                onClick={() => void request({ type: 'start', id: selected.id })}>
                {selected.kind === 'project' ? '构建并观察' : '启动观察'}
              </button>}
              {isActive && <>
                {agent?.mode === 'paused' && <button className="agent-button" type="button" disabled={busy || !agent.canObserve}
                  onClick={() => void changeMode('observe')}>仅观察</button>}
                <button className="agent-button" data-tone="primary" type="button"
                  disabled={busy || !agent?.canControl || bot?.sequence === undefined || agent.mode === 'control'}
                  onClick={() => void changeMode('control')}>自动指挥</button>
                <button className="agent-button" type="button" disabled={!!pending || !bot || agent?.mode === 'paused'}
                  onClick={() => void changeMode('paused')}>暂停</button>
                <button className="agent-button" type="button" disabled={busy}
                  onClick={() => void request({ type: 'reload', id: selected.id })}>重新加载</button>
                <button className="agent-button" type="button" disabled={pending === 'stop'} onClick={() => void request({ type: 'stop' })}>停止</button>
              </>}
              {selected.kind === 'project' && <button className="agent-button" type="button" disabled={busy}
                onClick={() => void request({ type: 'install', id: selected.id })}>安装依赖</button>}
            </div>
            {selected.kind !== 'example' && <div className="bot-options">
              <label><input type="checkbox" checked={selected.autoReload} disabled={busy}
                onChange={event => void request({ type: 'watch', id: selected.id, enabled: event.target.checked })} /> 文件变更时重新加载</label>
              <button type="button" className="bot-text-button" disabled={busy}
                onClick={() => void request({ type: 'remove', id: selected.id })}>从列表移除</button>
            </div>}
            <div className="bot-diagnostics">
              <div className="bot-tabs" aria-label="机器人诊断">
                <button type="button" aria-pressed={view === 'decision'} onClick={() => setView('decision')}>决策预览</button>
                <button type="button" aria-pressed={view === 'logs'} onClick={() => setView('logs')}>运行日志</button>
              </div>
              {view === 'decision' ? (
                <div className="bot-diagnostic-body">
                  {bot?.sequence !== undefined && !waiting && agent?.mode !== 'paused' && <>
                    <p className="bot-sample">快照 {bot.sequence} · {bot.elapsedMs} ms</p>
                    {bot.actions.length > 0 ? <ul>{bot.actions.map((action, index) => <li key={index}>{action}</li>)}</ul> : <p>本次无需操作</p>}
                    {!!bot.skipped.length && <details><summary>跳过 {bot.skipped.length} 项</summary>
                      <ul>{bot.skipped.map((action, index) => <li key={index}>{action}</li>)}</ul>
                    </details>}
                  </>}
                  {(bot?.sequence === undefined || waiting || agent?.mode === 'paused') && <p>{isActive ? (bot?.error ? '重新加载后继续观察。' : agent?.mode === 'paused' && !waiting ? '决策已暂停。' : decisionWaiting) : '启动后在这里查看下一步动作。'}</p>}
                </div>
              ) : (
                <div className="bot-diagnostic-body">
                  <pre>{[...work?.lines ?? [], ...(work?.phase === 'error' ? [] : bot?.logs ?? [])].join('\n') || work?.message || '暂无输出'}</pre>
                </div>
              )}
            </div>
          </>}
        </div>
      </div>
    </section>
  );
}
