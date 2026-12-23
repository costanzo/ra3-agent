import { memo, useEffect, useRef, useState } from 'react';
import type { CommandEntry, CommandState } from '../../command-history';
import type { Feed } from '../../feed';
import type { UnitRosterView } from '../../unit-roster';
import { battleStatus, type Battle } from '@/lib/use-battle';
import { useCommandHistory } from '@/lib/use-command-history';
import { SquadReport } from './squad-report';
import { CommandHistory } from './command-history';

type Props = { feed: Feed; battle: Battle; roster?: UnitRosterView };
const filters = ['全部', '状态', '采集', '机器人', '指令'] as const;
type Filter = (typeof filters)[number];
type Line = { id: string; time: number; kind: Exclude<Filter, '全部'>; text: string; warning?: boolean };
const limit = 200;
const sampleInterval = 5000;
const timestamp = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium', hour12: false });
const commandStates: Record<CommandState, string> = {
  queued: '等待发送',
  sending: '正在提交',
  submitted: '已提交',
  confirmed: '已确认',
  not_sent: '未发送',
  rejected: '已拒绝',
  unknown: '结果未确认',
};

function commandLine(entry: CommandEntry): Line {
  return {
    id: 'command-' + entry.id,
    kind: '指令',
    time: entry.createdAt,
    text: [entry.source === 'agent' ? '自动' : '手动', entry.target, entry.action, commandStates[entry.state]].join(
      ' · ',
    ),
    warning: ['rejected', 'not_sent', 'unknown'].includes(entry.state),
  };
}

// Runtime publishes a sliding window of eight log strings, not a delta.
function additions(previous: string[], next: string[]) {
  let overlap = Math.min(previous.length, next.length);
  while (overlap && !previous.slice(-overlap).every((text, i) => text === next[i])) overlap--;
  return next.slice(overlap);
}

export function RuntimeLog({ feed, battle, roster }: Props) {
  // The parent keys this component by matchId and keeps it mounted across tabs.
  const matchId = feed.connection === 'connected' ? feed.status.matchId : null;
  const snapshot = feed.connection === 'connected' && feed.snapshot?.matchId === matchId ? feed.snapshot : null;
  const agent = matchId && battle.agent?.matchId === matchId ? battle.agent : undefined;
  const bot = agent?.bot;
  const status = battleStatus(feed, agent);
  const [lines, setLines] = useState<Line[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const cursor = useRef({
    id: 0,
    status: '',
    error: '',
    sample: 0,
    sequence: 0,
    bot: '',
    decision: 0,
    decisionAt: 0,
    logs: [] as string[],
  });

  useEffect(() => {
    const prev = cursor.current;
    const batch: Line[] = [];
    const now = Date.now();
    function append(kind: Line['kind'], text: string, warning = false, time = now) {
      batch.unshift({ id: 'event-' + ++prev.id, time, kind, text, warning });
    }
    if (prev.status !== status) {
      append('状态', status, !!bot?.error || snapshot?.freshness === 'stale');
      prev.status = status;
    }
    const error = battle.error || bot?.error || '';
    if (error && error !== prev.error) append('状态', error, true);
    prev.error = error;
    if (snapshot?.freshness === 'fresh' && snapshot.sequence !== prev.sequence && now - prev.sample >= sampleInterval) {
      const counts = ['第 ' + snapshot.sequence + ' 帧', '我方 ' + snapshot.unitCount + ' 个单位'];
      if (snapshot.buildingCount !== undefined) counts.push(snapshot.buildingCount + ' 座建筑');
      if (snapshot.enemies) {
        const visible = snapshot.enemies.reduce(
          (count, enemy) => count + enemy.units.filter(u => u.localVisibility === 'visible').length,
          0,
        );
        counts.push('可见敌方 ' + visible + ' 个单位');
      }
      append('采集', counts.join(' · '), false, Date.parse(snapshot.capturedAt));
      prev.sample = now;
      prev.sequence = snapshot.sequence;
    }
    if (bot) {
      if (
        snapshot?.freshness === 'fresh' &&
        agent?.mode !== 'paused' &&
        agent?.canObserve &&
        bot.sequence !== undefined &&
        (prev.bot !== bot.name || (prev.decision !== bot.sequence && now - prev.decisionAt >= sampleInterval))
      ) {
        const plan = bot.actions.length ? '计划 ' + bot.actions.join('、') : '本次无需操作';
        append('机器人', `${bot.name} · 第 ${bot.sequence} 帧 · ${plan}`);
        prev.decision = bot.sequence;
        prev.decisionAt = now;
      }
      for (const line of additions(prev.bot === bot.name ? prev.logs : [], bot.logs)) append('机器人', line);
      prev.bot = bot.name;
      prev.logs = bot.logs;
    }
    if (batch.length) setLines(current => [...batch, ...current].slice(0, limit));
  }, [status, snapshot, agent, bot, battle.error]);

  return (
    <section aria-label="运行日志" className="runtime-log">
      <LogLines lines={lines} matchId={matchId} status={status} />
      <details className="runtime-detail" onToggle={event => setShowHistory(event.currentTarget.open)}>
        <summary>指令详情</summary>
        {showHistory && <CommandHistory />}
      </details>
      {battle.active && agent?.bot && (
        <details className="runtime-detail">
          <summary>小队动态与调试</summary>
          <SquadReport roster={roster} agent={agent} status={status} />
        </details>
      )}
    </section>
  );
}

const LogLines = memo(function LogLines({
  lines,
  matchId,
  status,
}: {
  lines: Line[];
  matchId: string | null;
  status: string;
}) {
  const [filter, setFilter] = useState<Filter>('全部');
  const { entries, error, retry } = useCommandHistory();
  // One current state per command, even if the receipt changes several times.
  const commands = entries
    .slice(0, limit)
    .filter(entry => entry.matchId === matchId)
    .map(commandLine);
  const visible = [...lines, ...commands]
    .filter(line => filter === '全部' || line.kind === filter)
    .sort((a, b) => b.time - a.time)
    .slice(0, limit);
  const list = useRef<HTMLOListElement>(null);
  return (
    <>
      <div className="runtime-toolbar">
        <div role="group" aria-label="日志类型">
          {filters.map(kind => (
            <button
              key={kind}
              type="button"
              aria-pressed={filter === kind}
              onClick={() => {
                setFilter(kind);
                list.current?.scrollTo(0, 0);
              }}
            >
              {kind}
            </button>
          ))}
        </div>
        <span>{status}</span>
      </div>
      {error && (filter === '全部' || filter === '指令') && (
        <p role="alert">
          读取指令失败。
          <button className="bot-text-button" type="button" onClick={retry}>
            重试
          </button>
        </p>
      )}
      {visible.length ? (
        <ol ref={list} className="runtime-lines" aria-label="最新运行记录" tabIndex={0}>
          {visible.map(({ id, time, kind, text, warning }) => (
            <li key={id}>
              <time>{timestamp.format(time)}</time>
              <span data-kind={kind} data-warning={warning}>
                {kind}
              </span>
              <span>{text}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="notice" role="status">
          暂无{filter === '全部' ? '运行' : filter}记录
        </p>
      )}
    </>
  );
});
