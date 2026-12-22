import { useEffect, useState } from 'react';
import type { AgentStatus } from '../../agent-api';
import type { BotReply } from '../../bot-api';
import type { Arbitration, Candidate } from '@runtime/bot/scheduler';
import type { ReplayFrame } from '@runtime/bot/replay';
import { describe } from '@runtime/bot/actions';
import type { CommandResult, Timing } from '../../../../../framework/sdk/src';

export type Review = Extract<BotReply, { ok: true }> & { frames: ReplayFrame[] };
type Trace = Arbitration & { feedback: CommandResult[] };

export function useHistory(agent?: AgentStatus) {
  const [frames, setFrames] = useState<Trace[]>([]);
  const bot = agent?.bot;
  useEffect(() => {
    if (!agent?.canObserve || !bot || agent.mode === 'paused') {
      setFrames(previous => (previous.length ? [] : previous));
      return;
    }
    const trace = bot.trace;
    if (!trace || trace.matchId !== agent.matchId) {
      if (bot.sequence === undefined) setFrames(previous => (previous.length ? [] : previous));
      return;
    }
    setFrames(previous => {
      const last = previous.at(-1);
      const same = last?.matchId === trace.matchId && last.sequence <= trace.sequence;
      const history = same ? previous.slice(-120) : [];
      if (last?.sequence !== trace.sequence || !same) history.push({ ...trace, feedback: [] });
      const results = bot.feedback ?? [];
      return history.slice(-120).map(frame => {
        const updates = results.filter(
          r =>
            r.sequence === frame.sequence &&
            !frame.feedback.some(f => f.id === r.id && f.status === r.status && f.reason === r.reason),
        );
        return updates.length ? { ...frame, feedback: [...frame.feedback, ...updates] } : frame;
      });
    });
  }, [agent, bot]);
  return agent?.canObserve && frames.at(-1)?.matchId === agent.matchId ? frames : [];
}

function Candidates({ rows, feedback }: { rows: Candidate[]; feedback: readonly CommandResult[] }) {
  if (!rows.length) return <p>本帧无需操作</p>;
  return (
    <div className="bot-candidates">
      {rows
        .toSorted((a, b) => Number(b.selected) - Number(a.selected))
        .map(row => {
          const result = feedback.findLast(r => r.id === row.id);
          return (
            <div data-selected={row.selected} key={row.id}>
              <strong>{row.selected ? '选中' : '跳过'}</strong>
              <div>
                {describe(row.action)}
                <small>
                  {[row.action.task?.source, row.action.task?.id, '优先级 ' + row.priority].filter(Boolean).join(' · ')}
                </small>
              </div>
              <div>
                {row.blocked ?? row.reason}
                {result && (
                  <small>
                    {result.status} {result.reason}
                  </small>
                )}
              </div>
            </div>
          );
        })}
    </div>
  );
}

function Timings({ data }: { data?: Timing[] }) {
  if (!data?.length) return null;
  return (
    <details className="bot-timing">
      <summary>行为与 Manager 耗时</summary>
      {data.map((item, index) => (
        <div key={index}>
          <span>
            {item.kind === 'behavior' ? '行为' : 'Manager'} · {item.name}
          </span>
          <span>{item.ms.toFixed(3)} ms</span>
        </div>
      ))}
    </details>
  );
}

function DecisionTimeline({
  points,
  current,
  select,
}: {
  points: { id: number; label: string; ms: number; state: 'picked' | 'empty' | 'changed' }[];
  current?: number;
  select(id: number): void;
}) {
  if (points.length < 2) return null;
  const maximum = Math.max(1, ...points.map(point => point.ms));
  return (
    <div className="bot-timeline" aria-label="决策时间线">
      <div className="bot-timeline-plot">
        {points.map(point => (
          <button
            key={point.id}
            type="button"
            data-state={point.state}
            aria-pressed={point.id === current}
            aria-label={point.label}
            title={point.label}
            onClick={() => select(point.id)}
          >
            <span style={{ height: Math.max(8, Math.round((point.ms / maximum) * 100)) + '%' }} />
          </button>
        ))}
      </div>
      <div className="bot-timeline-labels">
        <span>{points[0].label}</span>
        <span>{points.at(-1)?.label}</span>
      </div>
    </div>
  );
}

export function LiveInspector({ frames }: { frames: Trace[] }) {
  const [query, setQuery] = useState('');
  const [sequence, setSequence] = useState<number>();
  const search = query.trim().toLowerCase();
  const filtered = frames.filter(
    f =>
      !search ||
      String(f.sequence) === search ||
      f.candidates.some(({ action }) =>
        [action.task?.id, action.task?.source, describe(action)].some(value => value?.toLowerCase().includes(search)),
      ),
  );
  const frame = sequence === undefined ? filtered.at(-1) : filtered.find(f => f.sequence === sequence);
  const index = frame ? filtered.indexOf(frame) : filtered.length - 1;
  const start = Math.max(0, Math.min(index - 11, filtered.length - 24));
  return (
    <>
      <div className="bot-filters">
        <input
          type="search"
          value={query}
          placeholder="帧号、对象或任务"
          aria-label="筛选决策"
          onChange={event => {
            setQuery(event.target.value);
            setSequence(undefined);
          }}
        />
        <select
          aria-label="决策帧"
          value={sequence ?? ''}
          onChange={e => setSequence(Number(e.target.value) || undefined)}
        >
          <option value="">跟随最新帧</option>
          {sequence !== undefined && !frame && <option value={sequence}>快照 {sequence} 已过期</option>}
          {filtered
            .slice()
            .reverse()
            .map(f => (
              <option key={f.sequence} value={f.sequence}>
                快照 {f.sequence}
              </option>
            ))}
        </select>
        {frame && (
          <span>
            快照 {frame.sequence} · {frame.elapsedMs} ms · {frame.mode === 'observe' ? '仅预测' : '自动指挥'}
          </span>
        )}
      </div>
      <DecisionTimeline
        current={frame?.sequence}
        select={setSequence}
        points={filtered.slice(start, start + 24).map(item => ({
          id: item.sequence,
          label: '快照 ' + item.sequence + ' · ' + item.elapsedMs + ' ms',
          ms: item.elapsedMs,
          state: item.candidates.some(candidate => candidate.selected) ? 'picked' : 'empty',
        }))}
      />
      {!frame ? (
        <p>{sequence === undefined ? '没有匹配的决策' : '该帧已移出最近 120 帧，请重新选择。'}</p>
      ) : (
        <>
          <Candidates rows={frame.candidates} feedback={frame.feedback} />
          <Timings data={frame.timings} />
        </>
      )}
    </>
  );
}

export function ReplayInspector({ review }: { review: Review }) {
  const [index, setIndex] = useState(0);
  const { frames, file, summary } = review;
  const frame = frames[index] ?? frames[0];
  const different = frames.filter(f => f.matchesRecording === false).length;
  const start = Math.max(0, Math.min(index - 11, frames.length - 24));
  const next = frames.findIndex((f, i) => i > index && f.matchesRecording === false);
  return (
    <div className="bot-review">
      <p>{file}</p>
      {summary && <p>{summary}</p>}
      <div className="bot-filters">
        <button className="agent-button" disabled={!index} onClick={() => setIndex(index - 1)}>
          上一帧
        </button>
        <input
          type="range"
          min="0"
          max={frames.length - 1}
          value={index}
          aria-label="回放进度"
          onChange={event => setIndex(Number(event.target.value))}
        />
        <button className="agent-button" disabled={index >= frames.length - 1} onClick={() => setIndex(index + 1)}>
          下一帧
        </button>
        <span>
          {index + 1} / {frames.length}
        </span>
        {!!different && (
          <button
            className="bot-text-button"
            onClick={() => setIndex(next < 0 ? frames.findIndex(f => f.matchesRecording === false) : next)}
          >
            定位差异 ({different})
          </button>
        )}
      </div>
      <DecisionTimeline
        current={index}
        select={setIndex}
        points={frames.slice(start, start + 24).map((item, offset) => ({
          id: start + offset,
          label: '第 ' + (start + offset + 1) + ' 帧 · ' + item.elapsedMs + ' ms',
          ms: item.elapsedMs,
          state:
            item.matchesRecording === false || item.discarded
              ? 'changed'
              : item.recordedCandidates?.some(candidate => candidate.selected)
                ? 'picked'
                : 'empty',
        }))}
      />
      <p>
        对局 {frame.matchId} · 快照 {frame.sequence} ·{' '}
        {frame.discarded ??
          (frame.matchesRecording === undefined ? '无调度记录' : frame.matchesRecording ? '决策一致' : '决策有差异')}
      </p>
      <h3>原始决策</h3>
      {frame.recordedCandidates ? <Candidates rows={frame.recordedCandidates} feedback={[]} /> : <p>无记录</p>}
      <h3>历史回执</h3>
      {frame.feedback.length ? (
        frame.feedback.map((r, i) => (
          <p key={i}>
            {r.sequence} · {describe(r.action)} · {r.status} {r.reason}
          </p>
        ))
      ) : (
        <p>无回执</p>
      )}
      <h3>当前策略预测</h3>
      {frame.actions.length ? (
        frame.actions.map((a, i) => (
          <p key={i}>
            {describe(a)} {a.task?.id}
          </p>
        ))
      ) : (
        <p>本帧无需操作</p>
      )}
      <Timings data={frame.timings} />
    </div>
  );
}
