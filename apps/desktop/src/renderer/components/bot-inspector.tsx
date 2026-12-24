import { useState } from 'react';
import type { BotReply } from '../../bot-api';
import type { Candidate } from '@runtime/bot/scheduler';
import type { ReplayFrame } from '@runtime/bot/replay';
import { describe } from '@runtime/bot/actions';
import type { Timing } from '../../../../../framework/sdk/src';

export type Review = Extract<BotReply, { ok: true }> & { frames: ReplayFrame[]; strategy?: string };

function Candidates({ rows }: { rows: Candidate[] }) {
  if (!rows.length) return <p>本帧无需操作</p>;
  return (
    <div className="bot-candidates">
      {rows
        .toSorted((a, b) => Number(b.selected) - Number(a.selected))
        .map(row => (
          <div data-selected={row.selected} key={row.id}>
            <strong>{row.selected ? '选中' : '跳过'}</strong>
            <div>
              {describe(row.action)}
              <small>
                {[row.action.task?.source, row.action.task?.id, '优先级 ' + row.priority].filter(Boolean).join(' · ')}
              </small>
            </div>
            <div>{row.blocked ?? row.reason}</div>
          </div>
        ))}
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

export function ReplayInspector({ review }: { review: Review }) {
  const [index, setIndex] = useState(0);
  const { frames, summary, strategy } = review;
  const frame = frames[index] ?? frames[0];
  const different = frames.filter(f => f.matchesRecording === false).length;
  const start = Math.max(0, Math.min(index - 11, frames.length - 24));
  const next = frames.findIndex((f, i) => i > index && f.matchesRecording === false);
  return (
    <div className="bot-review">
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
      <p title={frame.matchId}>
        快照 {frame.sequence} · {frame.elapsedMs} ms{' '}
        {frame.discarded ??
          (!frame.recordedCandidates
            ? '· 无调度记录'
            : !strategy
              ? ''
              : frame.matchesRecording
                ? '· 决策一致'
                : '· 决策有差异')}
      </p>
      <h3>原始决策</h3>
      {frame.recordedCandidates ? <Candidates rows={frame.recordedCandidates} /> : <p>无记录</p>}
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
      {strategy && (
        <>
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
        </>
      )}
    </div>
  );
}
