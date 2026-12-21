import { useEffect, useRef, useState } from 'react';
import { commandStates, type CommandEntry, type CommandSource, type CommandState } from '../../command-history';
import { useCommandHistory } from '@/lib/use-command-history';
import { ListChecks, ChevronRight } from 'lucide-react';

const MIN_DISPLAY_MS = 1500;
const time = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium', hour12: false });
const sourceLabels = { agent: '自动', manual: '手动' };
const stateLabels: Record<CommandState, string> = {
  queued: '等待发送',
  sending: '正在提交',
  submitted: '已提交',
  confirmed: '已确认',
  not_sent: '未发送',
  rejected: '已拒绝',
  unknown: '结果未确认',
};
const reasonLabels: Record<string, string> = {
  control_lost: '指挥权已失效，请重新接管。',
  disconnected: '启动器未连接',
  invalid_host: '启动器地址无效',
  invalid_request: '请求无效',
  invalid_point: '目标坐标无效',
  input_busy: '已有指令正在处理',
  input_unavailable: '游戏输入暂不可用',
  unsupported_source: '当前模式不支持该指令',
  match_changed: '对局已切换',
  match_ended: '对局已结束',
  snapshot_unavailable: '快照暂不可用',
  snapshot_stale: '快照已过期',
  snapshot_changed: '快照已更新',
  unit_unavailable: '单位已不可用',
  unit_contained: '单位仍在载具或建筑内',
  target_unavailable: '目标已不可用',
  building_unavailable: '建筑已不可用',
  production_unavailable: '当前无法生产该项目',
  queue_changed: '生产队列已变化',
  queue_full: '生产队列已满',
  tech_locked: '尚未满足科技要求',
  mode_unavailable: '单位无法切换模式',
  protocol_unavailable: '协议暂不可用',
  not_contained: '单位已离开载具或建筑',
  command_unavailable: '当前无法执行该指令',
  command_unsupported_match: '此类对局不支持该指令',
  command_rejected: '游戏拒绝指令',
  command_unconfirmed: '游戏未确认指令',
  observation_timeout: '未在后续快照中观察到变化',
  request_failed: '未收到启动器回执',
};

type History = ReturnType<typeof useCommandHistory>;

export function RecentCommands({ matchId, open }: { matchId: string; open: () => void }) {
  const { page, entries, error, loading } = useCommandHistory(undefined, undefined, 32);
  const recent = page?.active && page.matchId === matchId ? entries : [];
  return (
    <section className="recent-commands">
      <h2>
        <ListChecks size={17} />
        指令详情
        <button className="bot-text-button" onClick={open}>
          运行日志
          <ChevronRight size={14} />
        </button>
      </h2>
      {recent.length ? (
        <ol tabIndex={0} aria-label="最近指令">
          {recent.map(entry => (
            <li key={entry.id}>
              <CommandTime entry={entry} />
              <CommandText entry={entry} />
              <CommandStatus entry={entry} />
            </li>
          ))}
        </ol>
      ) : (
        <p className="command-empty">{error ? '指令记录暂不可用' : loading ? '正在读取记录' : '本局尚无指令'}</p>
      )}
    </section>
  );
}

function CommandTime({ entry }: { entry: CommandEntry }) {
  return (
    <time className="command-time" dateTime={new Date(entry.createdAt).toISOString()}>
      {time.format(entry.createdAt)}
    </time>
  );
}

function CommandStatus({ entry }: { entry: CommandEntry }) {
  return (
    <span className="command-state" data-state={entry.state}>
      {stateLabels[entry.state]}
    </span>
  );
}

function CommandText({ entry }: { entry: CommandEntry }) {
  return (
    <span className="command-text" title={`${entry.target} → ${entry.action}`}>
      <span>{entry.target}</span>
      <span className="command-arrow" aria-hidden="true">
        →
      </span>
      <strong>{entry.action}</strong>
    </span>
  );
}

function DirectionButton({ older, disabled, onClick }: { older: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className="agent-button command-direction"
      aria-label={older ? '上一条' : '下一条'}
      title={older ? '上一条' : '下一条'}
      disabled={disabled}
      onClick={onClick}
    >
      <span className="command-chevron" data-older={older} aria-hidden="true" />
    </button>
  );
}

function CommandCarousel({
  history,
  expanded,
  onToggle,
}: {
  history: History;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { entries, page, loading, error } = history;
  const newestId = entries[0]?.id;
  const [currentId, setCurrentId] = useState(newestId);
  const [pinned, setPinned] = useState<{ id: number; newestId: number }>();
  const lastAdvance = useRef(Date.now());

  useEffect(() => {
    if (pinned || newestId === undefined || newestId === currentId) return;
    const wait = currentId === undefined ? 0 : Math.max(0, MIN_DISPLAY_MS - (Date.now() - lastAdvance.current));
    const timer = window.setTimeout(() => {
      lastAdvance.current = Date.now();
      setCurrentId(newestId);
    }, wait);
    return () => window.clearTimeout(timer);
  }, [currentId, newestId, pinned]);

  const index = Math.max(
    0,
    entries.findIndex(entry => entry.id === (pinned?.id ?? currentId)),
  );
  const entry = entries[index];
  const newCount = pinned ? entries.findIndex(entry => entry.id === pinned.newestId) : 0;

  function select(entry: CommandEntry) {
    if (newestId !== undefined) setPinned({ id: entry.id, newestId: pinned?.newestId ?? newestId });
  }

  function resume() {
    setPinned(undefined);
    lastAdvance.current = Date.now();
    setCurrentId(newestId);
  }

  return (
    <div className="command-strip">
      <h2 id="command-history-heading">指令动态</h2>
      {entry ? (
        <div className="command-preview" aria-live={pinned ? 'polite' : 'off'}>
          <span className="command-meta">
            {page && !page.active && <span>上一局</span>}
            <CommandTime entry={entry} />
            <span>{sourceLabels[entry.source]}</span>
          </span>
          <CommandText entry={entry} />
          <CommandStatus entry={entry} />
        </div>
      ) : (
        <span className="command-empty">
          {error ? '指令记录暂不可用' : loading ? '正在读取记录' : page?.active ? '本局尚无指令' : '暂无对局指令'}
        </span>
      )}
      <div className="command-controls">
        {error && !entry && (
          <button type="button" className="agent-button" onClick={history.retry}>
            重试
          </button>
        )}
        {pinned && (
          <button type="button" className="agent-button command-follow" onClick={resume}>
            {newCount > 0 ? `回到最新 · ${newCount} 条新指令` : '回到最新'}
          </button>
        )}
        <div className="command-pagination">
          <DirectionButton older disabled={index + 1 >= entries.length} onClick={() => select(entries[index + 1])} />
          <DirectionButton older={false} disabled={!entry || index === 0} onClick={() => select(entries[index - 1])} />
        </div>
        <button
          type="button"
          className="agent-button"
          aria-expanded={expanded}
          aria-controls={expanded ? 'command-history-log' : undefined}
          onClick={onToggle}
        >
          {expanded ? '收起记录' : '全部记录'}
        </button>
      </div>
    </div>
  );
}

function HistoryRow({ entry }: { entry: CommandEntry }) {
  const reason = entry.reason && (reasonLabels[entry.reason] ?? '启动器未能完成指令');
  const details = [...(entry.details ?? [])];
  if (reason) details.push(reason);
  if (entry.targetId) details.push(`对象编号 ${entry.targetId}`);
  return (
    <li>
      <details className="command-row">
        <summary>
          <CommandTime entry={entry} />
          <span className="command-source">{sourceLabels[entry.source]}</span>
          <CommandText entry={entry} />
          <CommandStatus entry={entry} />
          <span className="command-chevron" aria-hidden="true" />
        </summary>
        <div className="command-entry-details">{details.join(' · ')}</div>
      </details>
    </li>
  );
}

function HistoryEntries({ history, filtered }: { history: History; filtered?: boolean }) {
  const { entries, loading, error, page } = history;
  return (
    <>
      {entries.length > 0 && (
        <ol className="command-list" aria-label="指令记录">
          {entries.map(entry => (
            <HistoryRow key={entry.id} entry={entry} />
          ))}
        </ol>
      )}
      {error ? (
        <div className="command-log-footer">
          <span>读取指令记录失败</span>
          <button type="button" className="agent-button" onClick={history.retry}>
            重试
          </button>
        </div>
      ) : page?.nextBeforeId ? (
        <div className="command-log-footer">
          <button type="button" className="agent-button" disabled={loading} onClick={history.loadOlder}>
            {loading ? '正在加载' : '加载更早记录'}
          </button>
        </div>
      ) : (
        entries.length === 0 && (
          <p className="command-log-empty">
            {loading ? '正在读取记录' : filtered ? '没有符合条件的指令' : '暂无指令记录'}
          </p>
        )
      )}
    </>
  );
}

function FilteredHistory({ source, state }: { source?: CommandSource; state?: CommandState }) {
  const history = useCommandHistory(source, state);
  return <HistoryEntries history={history} filtered />;
}

function HistoryLog({ recent }: { recent: History }) {
  const [source, setSource] = useState<CommandSource>();
  const [state, setState] = useState<CommandState>();
  return (
    <div id="command-history-log" className="command-log">
      <div className="command-filters">
        <select
          aria-label="指令来源"
          value={source ?? ''}
          onChange={event => setSource((event.target.value || undefined) as CommandSource | undefined)}
        >
          <option value="">全部来源</option>
          <option value="agent">自动</option>
          <option value="manual">手动</option>
        </select>
        <select
          aria-label="指令状态"
          value={state ?? ''}
          onChange={event => setState((event.target.value || undefined) as CommandState | undefined)}
        >
          <option value="">全部状态</option>
          {commandStates.map(state => (
            <option key={state} value={state}>
              {stateLabels[state]}
            </option>
          ))}
        </select>
      </div>
      {source || state ? (
        <FilteredHistory key={`${source}/${state}`} source={source} state={state} />
      ) : (
        <HistoryEntries history={recent} />
      )}
    </div>
  );
}

export function CommandHistory({ hideEmpty = false }: { hideEmpty?: boolean }) {
  const history = useCommandHistory();
  const [expanded, setExpanded] = useState(false);
  const matchKey = history.page?.matchId ?? 'waiting';
  if (hideEmpty && !history.entries.length) return null;
  return (
    <section className="command-history" aria-labelledby="command-history-heading">
      <CommandCarousel
        key={matchKey}
        history={history}
        expanded={expanded}
        onToggle={() => setExpanded(open => !open)}
      />
      {expanded && <HistoryLog key={matchKey} recent={history} />}
    </section>
  );
}
