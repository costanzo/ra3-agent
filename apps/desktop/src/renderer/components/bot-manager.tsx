import { BenchmarkPanel } from './bot-benchmark';
import { placementHint } from './placement-hint';
import type { BenchmarkSummary } from '../../bot-api';
import { LiveInspector, ReplayInspector, useHistory, type Review } from './bot-inspector';
import type { Versions } from '../../bot-api';
import { useEffect, useState } from 'react';
import type { AgentMode } from '../../agent-api';
import { botName, type Battle } from '@/lib/use-battle';
import type { BotRequest, LocalBot } from '../../bot-api';
import type { Feed } from '../../feed';

const modeNames: Record<AgentMode, string> = { observe: '仅观察', control: '自动指挥', paused: '已暂停' };
const factions: Record<string, string> = { allies: '盟军', soviet: '苏联', japan: '旭日帝国', any: '全阵营' };
const botSources: Record<LocalBot['kind'], string> = { example: '内置', project: '本地项目', script: '导入脚本' };

function BotDetails({ bot }: { bot: LocalBot }) {
  const { metadata } = bot;
  const details = [
    '机器人来源 ' + botSources[bot.kind],
    metadata?.faction && factions[metadata.faction],
    ...(metadata?.tags ?? []),
    metadata?.author && '作者 ' + metadata.author,
  ].filter(Boolean);
  return (
    <div className="bot-description">
      {metadata?.description && <p>{metadata.description}</p>}
      <p className="bot-meta">{details.join(' · ')}</p>
    </div>
  );
}

export function BotManagerPage({ feed, battle }: { feed: Feed; battle: Battle }) {
  const { library, agent, selected, active, busy, pending } = battle;
  const [view, setView] = useState<'decision' | 'logs' | 'replay' | 'versions' | 'benchmark'>('decision');
  const [template, setTemplate] = useState('allied-baseline');
  const [creating, setCreating] = useState(false);
  const [versions, setVersions] = useState<Versions>();
  const [report, setReport] = useState<{ value: BenchmarkSummary; file?: string }>();
  const [review, setReview] = useState<Review>();
  const frames = useHistory(agent);
  useEffect(() => {
    setReview(undefined);
    setReport(undefined);
    setVersions(undefined);
    setView('decision');
  }, [library?.selectedId]);

  const selectedWork = library?.selectedId ? library.work[library.selectedId] : undefined;
  useEffect(() => {
    if (selectedWork?.phase === 'error') setView('logs');
  }, [selectedWork?.phase]);

  async function request(value: BotRequest) {
    if (value.type === 'select' || value.type === 'import') setView('decision');
    if (value.type === 'install') setView('logs');
    if (value.type === 'simulate' || value.type === 'replay') setReview(undefined);
    if (value.type === 'start' || value.type === 'reload' || value.type === 'record') setView('decision');
    const reply = await battle.request(value);
    if (!reply.ok) return;
    if (reply.report) {
      setReport({ value: reply.report, file: reply.file });
      setView('benchmark');
    } else if (reply.frames) {
      setReview({ ...reply, frames: reply.frames });
      setView('replay');
    } else if (reply.versions) {
      setVersions(reply.versions);
      setView('versions');
    } else if (value.type === 'create') {
      setCreating(false);
    }
  }

  const isActive = !!selected && selected.id === active?.id;
  const work = selectedWork;
  const status = feed.connection === 'connected' ? feed.status : undefined;
  const bot = isActive ? agent?.bot : undefined;
  const placement =
    isActive && status?.matchId === agent?.matchId && status?.gamePhase === 'in_match'
      ? placementHint(agent)
      : undefined;
  const waiting = !status
    ? '等待对局数据'
    : status.gamePhase !== 'in_match'
      ? '等待对局'
      : !agent?.canObserve && !bot?.error
        ? '等待新快照'
        : '';
  const decisionWaiting = waiting || (work?.phase === 'building' ? '正在构建…' : '正在等待第一条决策…');
  const activity =
    work?.phase === 'building'
      ? '正在构建'
      : work?.phase === 'installing'
        ? '正在安装依赖'
        : isActive
          ? bot?.error
            ? '运行失败'
            : waiting || modeNames[agent?.mode ?? 'observe']
          : '未启动';
  const issue = library?.recordingError || (work?.phase === 'error' ? work.message : undefined) || bot?.error;
  const entry = work?.entry ?? selected?.entry ?? 'dist/bot.*';

  const select = (id: string) => {
    if (id) void request({ type: 'select', id });
  };
  const itemName = (item: LocalBot) => botName(item) + (item.id === active?.id ? ' · 运行中' : '');

  return (
    <section aria-label="机器人管理">
      {issue && (
        <p className="bot-issue" role="alert">
          {issue}
        </p>
      )}
      <div className="bot-layout">
        <aside className="bot-list" aria-label="本地机器人">
          <div className="bot-create">
            <button
              className="agent-button"
              aria-expanded={creating}
              type="button"
              disabled={busy || !library}
              onClick={() => setCreating(!creating)}
            >
              新建项目
            </button>
            {creating && (
              <div className="bot-filters">
                <select aria-label="项目模板" value={template} onChange={e => setTemplate(e.target.value)}>
                  {library?.templates.map(name => (
                    <option key={name} value={name}>
                      {library.templateNames?.[name] ?? name}
                    </option>
                  ))}
                </select>
                <button
                  className="agent-button"
                  data-tone="primary"
                  disabled={busy}
                  onClick={() => void request({ type: 'create', template })}
                >
                  选择位置并创建
                </button>
              </div>
            )}
          </div>
          <div className="agent-actions bot-import">
            <button
              className="agent-button"
              type="button"
              disabled={busy || !library}
              onClick={() => void request({ type: 'import', kind: 'project' })}
            >
              导入项目
            </button>
            <button
              className="agent-button"
              type="button"
              disabled={busy || !library}
              onClick={() => void request({ type: 'import', kind: 'script' })}
            >
              导入脚本
            </button>
          </div>
          <label className="bot-picker">
            <span>本地机器人</span>
            <select
              value={selected?.id ?? ''}
              disabled={busy || !library}
              onChange={event => select(event.target.value)}
            >
              <option value="" disabled>
                选择机器人
              </option>
              {library?.items.map(item => (
                <option value={item.id} key={item.id}>
                  {itemName(item)}
                </option>
              ))}
            </select>
          </label>
          <ul>
            {library?.items.map(item => (
              <li key={item.id}>
                <button
                  type="button"
                  aria-pressed={selected?.id === item.id}
                  disabled={busy}
                  onClick={() => select(item.id)}
                >
                  <strong>{botName(item)}</strong>
                  <span>{item.id === active?.id ? '运行中' : botSources[item.kind]}</span>
                </button>
              </li>
            ))}
          </ul>
        </aside>
        <div className="bot-main">
          {!selected ? (
            <div className="bot-empty">
              <h2>{library ? '选择要运行的机器人' : '正在读取机器人'}</h2>
              {library && <p>从内置示例开始，或新建 TypeScript 项目。</p>}
            </div>
          ) : (
            <>
              <header className="bot-heading">
                <div>
                  <h2>{botName(selected)}</h2>
                  <BotDetails bot={selected} />
                  {selected.path && (
                    <p className="bot-path" title={selected.path}>
                      {selected.path}
                    </p>
                  )}
                </div>
                <span className="bot-activity" data-control={isActive && agent?.mode === 'control'} role="status">
                  {activity}
                </span>
              </header>
              {placement && (
                <p className="placement-hint" role="status">
                  {placement}
                </p>
              )}
              {selected.kind === 'project' && !isActive && (
                <p className="bot-path">
                  入口 {entry} · {work?.entry ? '已构建' : '待构建'}
                </p>
              )}
              {active && !isActive && (
                <p className="bot-active-hint">
                  当前运行{' '}
                  <button type="button" className="bot-text-button" disabled={busy} onClick={() => select(active.id)}>
                    {botName(active)}
                  </button>
                </p>
              )}
              {selected.kind !== 'example' && !isActive && <p className="bot-path">仅安装、运行或回放可信项目。</p>}
              <div className="agent-actions bot-actions">
                {!isActive && (
                  <button
                    className="agent-button"
                    data-tone="primary"
                    type="button"
                    disabled={busy}
                    onClick={() => void request({ type: 'start', id: selected.id })}
                  >
                    {active ? '切换并观察' : selected.kind === 'project' ? '构建并观察' : '启动观察'}
                  </button>
                )}
                {isActive && (
                  <button
                    className="agent-button"
                    type="button"
                    disabled={busy}
                    onClick={() => void request({ type: 'reload', id: selected.id })}
                  >
                    重新加载
                  </button>
                )}
                {selected.kind === 'project' && (
                  <button
                    className="agent-button"
                    type="button"
                    disabled={busy}
                    onClick={() => void request({ type: 'edit', id: selected.id })}
                  >
                    在 VS Code 打开
                  </button>
                )}
                {selected.kind === 'project' && (
                  <button
                    className="agent-button"
                    type="button"
                    disabled={busy || isActive}
                    onClick={() => void request({ type: 'install', id: selected.id })}
                  >
                    安装依赖
                  </button>
                )}
              </div>
              {selected.kind !== 'example' && (
                <div className="bot-options">
                  <label>
                    <input
                      type="checkbox"
                      checked={selected.autoReload}
                      disabled={busy}
                      onChange={event =>
                        void request({ type: 'watch', id: selected.id, enabled: event.target.checked })
                      }
                    />{' '}
                    文件变更时重新加载
                  </label>
                  <button
                    type="button"
                    className="bot-text-button"
                    disabled={busy}
                    onClick={() => void request({ type: 'remove', id: selected.id })}
                  >
                    从列表移除
                  </button>
                </div>
              )}
              {library?.recording && (
                <div className="bot-active-hint">
                  <span className="bot-path" title={library.recording}>
                    录制中 · {library.recording}
                  </span>
                  <button className="agent-button" onClick={() => void request({ type: 'finish-record' })}>
                    结束录制
                  </button>
                </div>
              )}
              <div className="bot-diagnostics">
                <div className="bot-tabs" aria-label="机器人诊断">
                  <button type="button" aria-pressed={view === 'decision'} onClick={() => setView('decision')}>
                    实时决策
                  </button>
                  <button type="button" aria-pressed={view === 'replay'} onClick={() => setView('replay')}>
                    录制与回放
                  </button>
                  <button type="button" aria-pressed={view === 'benchmark'} onClick={() => setView('benchmark')}>
                    批量测试
                  </button>
                  {selected.kind !== 'example' && (
                    <button
                      type="button"
                      disabled={busy}
                      aria-pressed={view === 'versions'}
                      onClick={() => {
                        setView('versions');
                        if (selected.kind === 'project') void request({ type: 'versions', id: selected.id });
                      }}
                    >
                      版本
                    </button>
                  )}
                  <button type="button" aria-pressed={view === 'logs'} onClick={() => setView('logs')}>
                    运行日志
                  </button>
                </div>
                {view === 'decision' ? (
                  <div className="bot-diagnostic-body">
                    {bot?.sequence !== undefined && !waiting && agent?.mode !== 'paused' && (
                      <>
                        <LiveInspector key={agent?.matchId} frames={frames} />
                      </>
                    )}
                    {(bot?.sequence === undefined || waiting || agent?.mode === 'paused') && (
                      <p>
                        {isActive
                          ? bot?.error
                            ? '重新加载后继续观察。'
                            : agent?.mode === 'paused' && !waiting
                              ? '决策已暂停。'
                              : decisionWaiting
                          : '启动后在这里查看下一步动作。'}
                      </p>
                    )}
                  </div>
                ) : view === 'benchmark' ? (
                  <BenchmarkPanel
                    key={selected.id}
                    library={library}
                    selected={selected}
                    busy={busy}
                    report={report}
                    request={request}
                    cancel={() => request({ type: 'cancel-benchmark' })}
                  />
                ) : view === 'versions' ? (
                  <div className="bot-diagnostic-body">
                    <form
                      className="bot-filters bot-bench-controls"
                      key={selected.id + '/' + (selected.versionLabel ?? '')}
                      onSubmit={event => {
                        event.preventDefault();
                        const data = new FormData(event.currentTarget);
                        void request({
                          type: 'label-version',
                          id: selected.id,
                          label: String(data.get('version') ?? ''),
                        });
                      }}
                    >
                      <label>
                        本地版本标签
                        <input
                          name="version"
                          type="text"
                          maxLength={60}
                          defaultValue={selected.versionLabel}
                          placeholder="例如 开局改版"
                        />
                      </label>
                      <button className="agent-button" disabled={busy}>
                        保存标签
                      </button>
                    </form>
                    {versions && (
                      <>
                        <p>
                          宿主 API v{versions.host} ·{' '}
                          {versions.declared ? '项目 API v' + versions.declared : '旧项目，加载时校验 API'}
                          {!versions.compatible && ' · API 版本不兼容'}
                        </p>
                        {versions.rows.map(row => (
                          <p key={row.name}>
                            {row.name}　{row.current ?? '未安装'} · 随附版本 {row.target}
                            {!row.managed ? ' · 手动管理' : row.changed ? ' · 内容或版本不同' : ' · 已匹配'}
                          </p>
                        ))}
                        {versions.upgradable && (
                          <>
                            <p>将替换 SDK 和 Runner 依赖并重新安装。源码保留，失败时恢复原依赖。</p>
                            <button
                              className="agent-button"
                              disabled={busy || isActive}
                              onClick={() => void request({ type: 'upgrade', id: selected.id })}
                            >
                              {isActive ? '停止后可更新' : '更新到随附版本'}
                            </button>
                          </>
                        )}
                      </>
                    )}
                  </div>
                ) : view === 'replay' ? (
                  <div className="bot-diagnostic-body">
                    <div className="bot-filters">
                      {!library?.recording && (
                        <button
                          className="agent-button"
                          disabled={busy || (!!active && !isActive)}
                          onClick={() => void request({ type: 'record', id: selected.id })}
                        >
                          {isActive ? '重启并录制' : '观察并录制'}
                        </button>
                      )}
                      <button
                        className="agent-button"
                        disabled={busy || !!active}
                        onClick={() => void request({ type: 'replay', id: selected.id })}
                      >
                        打开录制
                      </button>
                      <button
                        className="agent-button"
                        disabled={busy || !!active}
                        onClick={() => void request({ type: 'simulate', id: selected.id })}
                      >
                        离线模拟两局
                      </button>
                    </div>
                    {active ? (
                      <p>停止运行中 后可离线模拟或回放。</p>
                    ) : pending === 'replay' || pending === 'simulate' ? (
                      <p role="status">正在重新计算决策…</p>
                    ) : review ? (
                      <ReplayInspector key={review.file} review={review} />
                    ) : (
                      <p>回放只重算策略，不会向游戏发令。模拟目标为两座精炼厂和五个单位。</p>
                    )}
                  </div>
                ) : (
                  <div className="bot-diagnostic-body">
                    <pre>
                      {[...(work?.lines ?? []), ...(work?.phase === 'error' ? [] : (bot?.logs ?? []))].join('\n') ||
                        work?.message ||
                        '暂无输出'}
                    </pre>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
