import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Banknote,
  Building2,
  ChevronLeft,
  ChevronRight,
  ListChecks,
  Pause,
  Play,
  Radio,
  RotateCcw,
  Users,
} from 'lucide-react';
import type { ReplayBattle, ReplaySample } from '../../replay-battle';
import { replayAction, sampleAt, replayNews } from '@/lib/replay-timeline';
import { ReplayMap } from './replay-map';
import { Broadcasts, clock } from './broadcasts';
import type { BotReply } from '../../bot-api';
import type { Candidate } from '@runtime/bot/scheduler';
import type { ReplayFrame } from '@runtime/bot/replay';
import type { Timing } from '../../../../../framework/sdk/src';

export type Review = Extract<BotReply, { ok: true }> & {
  frames: ReplayFrame[];
  battles: ReplayBattle[];
  simulationBot?: string;
};

export type OpenReplay = (reply: BotReply, trigger: HTMLButtonElement, simulationBot?: string) => void;

const receiptLabels = new Map([
  ['skipped', '已跳过'],
  ['submitted', '已提交'],
  ['confirmed', '已确认'],
  ['rejected', '已拒绝'],
  ['unknown', '结果未确认'],
]);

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
              {replayAction(row.action)}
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

const metrics = [
  ['credits', '资金', Banknote],
  ['units', '兵力', Users],
  ['buildings', '建筑', Building2],
] as const;

function Trends({ samples, index, seek }: { samples: ReplaySample[]; index: number; seek: (i: number) => void }) {
  const duration = samples.at(-1)!.time || 1;
  const plots = useMemo(
    () =>
      metrics.map(([key]) => {
        let top = 0;
        for (const sample of samples) top = Math.max(top, sample[key] ?? 0);
        let path = '',
          last: number | undefined;
        for (const s of samples) {
          if (s[key] === null) {
            last = undefined;
            continue;
          }
          const x = ((s.time / duration) * 600).toFixed(2),
            y = (34 - (32 * s[key]) / (top || 1)).toFixed(2);
          path += last === undefined || s.breakBefore ? 'M' + x + ' ' + y : 'H' + x + 'V' + y;
          last = s.time;
        }
        return { path, top };
      }),
    [samples, duration],
  );
  const sample = samples[index];
  return (
    <section className="review-trends" aria-label="资金、兵力与建筑走势">
      {metrics.map(([key, label, Icon], i) => {
        const { top, path } = plots[i];
        const value = sample[key];
        const x = (sample.time / duration) * 600;
        return (
          <button
            key={key}
            type="button"
            className={'trend-' + key}
            title={label + '峰值 ' + top.toLocaleString('zh-CN') + ' · 点击定位'}
            onClick={event => {
              const rect = event.currentTarget.querySelector('svg.trend-plot')!.getBoundingClientRect();
              const t =
                event.detail && event.clientX >= rect.left
                  ? ((event.clientX - rect.left) / rect.width) * duration
                  : samples.find(s => s[key] === top)?.time;
              seek(sampleAt(samples, t ?? 0));
            }}
          >
            <span>
              <Icon size={14} />
              {label}
              <strong>{value?.toLocaleString('zh-CN') ?? '—'}</strong>
            </span>
            <svg className="trend-plot" viewBox="0 0 600 36" preserveAspectRatio="none" aria-label={label + '曲线'}>
              <path d="M0 34H600" stroke="var(--line)" />
              <path d={path} stroke="currentColor" strokeWidth="1.6" fill="none" vectorEffect="non-scaling-stroke" />
              <path d={`M${x} 0V36`} stroke="var(--text)" opacity=".65" vectorEffect="non-scaling-stroke" />
              {value !== null && (
                <ellipse cx={x} cy={34 - (value / (top || 1)) * 32} rx={8} ry={3} fill="currentColor" />
              )}
            </svg>
          </button>
        );
      })}
    </section>
  );
}

export const ReplayPage = memo(function ReplayPage({
  review,
  onBack,
  onResume,
}: {
  review: Review;
  onBack: () => void;
  onResume?: () => void;
}) {
  const [game, setGame] = useState(0);
  const battle = review.battles[game];
  const backLabel = review.simulationBot ? '返回机器人' : '返回对战记录';
  useEffect(() => {
    function back(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) onBack();
    }
    window.addEventListener('keydown', back);
    return () => window.removeEventListener('keydown', back);
  }, [onBack]);
  return (
    <section className="bot-review" aria-labelledby="review-heading">
      <header className="review-header bot-filters">
        <button type="button" className="review-back" onClick={onBack} title={backLabel + ' (Esc)'}>
          <ArrowLeft size={17} /> {backLabel}
        </button>
        <h1 id="review-heading" title={review.file}>
          {review.simulationBot ? '离线模拟' : '战局复盘'}
          {review.simulationBot && <span title={review.simulationBot}> · {review.simulationBot}</span>}
        </h1>
        {review.battles.length > 1 && (
          <select aria-label="切换回放对局" value={game} onChange={e => setGame(Number(e.target.value))}>
            {review.battles.map((b, i) => (
              <option key={i} value={i}>
                第 {i + 1} 局 · {clock(b.samples.at(-1)!.time / 1000)}
              </option>
            ))}
          </select>
        )}
        {onResume && (
          <button type="button" className="agent-button" onClick={onResume}>
            返回对战 <ArrowRight size={15} />
          </button>
        )}
      </header>
      {review.summary && <p className="workspace-muted">{review.summary}</p>}
      <BattleReplay key={game} review={review} battle={battle} />
    </section>
  );
});

function BattleReplay({ review, battle }: { review: Review; battle: ReplayBattle }) {
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [details, setDetails] = useState(!!review.simulationBot);
  const cursor = useRef(0);
  const { samples } = battle;
  const frames = useMemo(() => review.frames.slice(battle.offset, battle.offset + samples.length), [review, battle]);
  const news = useMemo(() => replayNews(battle), [battle]);
  const differences = useMemo(() => frames.flatMap((f, i) => (f.matchesRecording === false ? [i] : [])), [frames]);
  const frame = frames[index];
  const sample = samples[index];
  const duration = samples.at(-1)!.time;
  const end = index === frames.length - 1;
  const start = Math.max(0, Math.min(index - 11, frames.length - 24));
  function seek(i: number) {
    setPlaying(false);
    cursor.current = samples[i].time;
    setIndex(i);
  }
  function toggle() {
    if (end && !playing) seek(0);
    setPlaying(!playing);
  }
  useEffect(() => {
    if (!playing) return;
    let token: number;
    let last = performance.now();
    function advance(now: number) {
      cursor.current = Math.min(duration, cursor.current + Math.max(0, now - last) * speed);
      last = now;
      setIndex(sampleAt(samples, cursor.current));
      if (cursor.current >= duration) setPlaying(false);
      else token = requestAnimationFrame(advance);
    }
    token = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(token);
  }, [playing, speed, duration, samples]);

  return (
    <div className="review-layout">
      <ReplayMap battle={battle} frame={frame} sample={sample} />
      <aside className="review-intel">
        <Trends samples={samples} index={index} seek={seek} />
        <div className="review-tabs" role="group" aria-label="复盘信息">
          <button type="button" aria-pressed={!details} onClick={() => setDetails(false)}>
            <Radio size={17} />
            战场播报
          </button>
          <button type="button" aria-pressed={details} onClick={() => setDetails(true)}>
            <ListChecks size={17} />
            决策详情
          </button>
        </div>
        {!details && <Broadcasts items={news[index]} seek={item => seek(item.index)} />}
        {details && (
          <section className="review-analysis bot-diagnostic-body" aria-label="决策详情" tabIndex={0}>
            <DecisionTimeline
              current={index}
              select={seek}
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
                  : !review.simulationBot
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
                  {r.sequence} · {replayAction(r.action)} · {receiptLabels.get(r.status) ?? r.status} {r.reason}
                </p>
              ))
            ) : (
              <p>无回执</p>
            )}
            {review.simulationBot && (
              <>
                <h3>当前策略预测</h3>
                {frame.actions.length ? (
                  frame.actions.map((a, i) => (
                    <p key={i}>
                      {replayAction(a)} {a.task?.id}
                    </p>
                  ))
                ) : (
                  <p>本帧无需操作</p>
                )}
                <Timings data={frame.timings} />
              </>
            )}
          </section>
        )}
      </aside>
      <div className="review-transport bot-filters" role="group" aria-label="回放控制">
        <div className="review-progress">
          <time>{clock(sample.time / 1000)}</time>
          <input
            type="range"
            aria-label="回放进度"
            min="0"
            max={duration}
            step={1}
            disabled={!duration}
            value={sample.time}
            aria-valuetext={clock(sample.time / 1000) + ' 第 ' + (index + 1) + ' 帧'}
            onKeyDown={e => {
              if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
                e.preventDefault();
                seek(
                  Math.max(
                    0,
                    Math.min(frames.length - 1, index + (e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 1)),
                  ),
                );
              }
            }}
            onChange={e => seek(sampleAt(samples, Number(e.target.value)))}
          />
          <time>{clock(duration / 1000)}</time>
        </div>
        <button
          type="button"
          className="agent-button"
          aria-label="上一帧"
          title="上一帧"
          disabled={!index}
          onClick={() => seek(index - 1)}
        >
          <ChevronLeft size={17} />
        </button>
        <button type="button" className="agent-button" data-tone="primary" disabled={!duration} onClick={toggle}>
          {playing ? <Pause size={15} /> : end ? <RotateCcw size={15} /> : <Play size={15} />}
          {playing ? '暂停' : end ? '重播' : '播放'}
        </button>
        <button
          type="button"
          className="agent-button"
          aria-label="下一帧"
          title="下一帧"
          disabled={end}
          onClick={() => seek(index + 1)}
        >
          <ChevronRight size={17} />
        </button>
        <select aria-label="播放速度" value={speed} onChange={e => setSpeed(Number(e.target.value))}>
          {[0.25, 0.5, 1, 2, 4, 8].map(n => (
            <option key={n} value={n}>
              {n}×
            </option>
          ))}
        </select>
        <span>
          第 {index + 1} / {frames.length} 帧
        </span>
        {!!differences.length && (
          <button className="bot-text-button" onClick={() => seek(differences.find(i => i > index) ?? differences[0])}>
            定位差异 ({differences.length})
          </button>
        )}
      </div>
    </div>
  );
}
