import { decisionReason } from '../../i18n/orders';
import { useTranslation } from 'react-i18next';
import { tr, locale, i18n } from '../../i18n';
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
  ['skipped', 'replay.skipped'],
  ['submitted', 'common.submitted'],
  ['confirmed', 'common.confirmed'],
  ['rejected', 'common.rejected'],
  ['unknown', 'common.unconfirmed'],
] as const);

function Candidates({ rows }: { rows: Candidate[] }) {
  if (!rows.length) return <p>{tr('replay.noActionThisFrame')}</p>;
  return (
    <div className="bot-candidates">
      {rows
        .toSorted((a, b) => Number(b.selected) - Number(a.selected))
        .map(row => (
          <div data-selected={row.selected} key={row.id}>
            <strong>{row.selected ? tr('replay.selected') : tr('common.skipped')}</strong>
            <div>
              {replayAction(row.action)}
              <small>
                {[row.action.task?.source, row.action.task?.id, tr('replay.priority') + ' ' + row.priority]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            </div>
            <div>{decisionReason(row.blocked ?? row.reason)}</div>
          </div>
        ))}
    </div>
  );
}

function Timings({ data }: { data?: Timing[] }) {
  if (!data?.length) return null;
  return (
    <details className="bot-timing">
      <summary>{tr('replay.behaviorAndManagerTiming')}</summary>
      {data.map((item, index) => (
        <div key={index}>
          <span>
            {item.kind === 'behavior' ? tr('replay.behavior') : 'Manager'} · {item.name}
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
    <div className="bot-timeline" aria-label={tr('replay.decisionTimeline')}>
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
  ['credits', 'common.credits', Banknote],
  ['units', 'replay.forces', Users],
  ['buildings', 'common.buildings', Building2],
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
    <section className="review-trends" aria-label={tr('replay.creditsForcesAndBuildings')}>
      {metrics.map(([key, labelKey, Icon], i) => {
        const label = tr(labelKey);
        const { top, path } = plots[i];
        const value = sample[key];
        const x = (sample.time / duration) * 600;
        return (
          <button
            key={key}
            type="button"
            className={'trend-' + key}
            title={tr('replay.peakLabel', { name: label, value: top.toLocaleString(locale()) })}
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
              <strong>{value?.toLocaleString(locale()) ?? '—'}</strong>
            </span>
            <svg
              className="trend-plot"
              viewBox="0 0 600 36"
              preserveAspectRatio="none"
              aria-label={tr('replay.metricTrend', { name: label })}
            >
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
  useTranslation(undefined, { i18n });
  const [game, setGame] = useState(0);
  const battle = review.battles[game];
  const backLabel = review.simulationBot ? tr('replay.backToBots') : tr('replay.backToMatchHistory');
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
          {review.simulationBot ? tr('replay.offlineSimulation') : tr('replay.matchReplay')}
          {review.simulationBot && <span title={review.simulationBot}> · {review.simulationBot}</span>}
        </h1>
        {review.battles.length > 1 && (
          <select aria-label={tr('replay.switchMatch')} value={game} onChange={e => setGame(Number(e.target.value))}>
            {review.battles.map((b, i) => (
              <option key={i} value={i}>
                {tr('replay.matchNumber', { count: i + 1 })} {clock(b.samples.at(-1)!.time / 1000)}
              </option>
            ))}
          </select>
        )}
        {onResume && (
          <button type="button" className="agent-button" onClick={onResume}>
            {tr('common.backToMatch')} <ArrowRight size={15} />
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
  const news = useMemo(() => replayNews(battle), [battle, locale()]);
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
      <ReplayMap battle={battle} frame={frame} sample={sample} playing={playing} />
      <aside className="review-intel">
        <Trends samples={samples} index={index} seek={seek} />
        <div className="review-tabs" role="group" aria-label={tr('replay.replayDetails')}>
          <button type="button" aria-pressed={!details} onClick={() => setDetails(false)}>
            <Radio size={17} />
            {tr('common.battleFeed')}
          </button>
          <button type="button" aria-pressed={details} onClick={() => setDetails(true)}>
            <ListChecks size={17} />
            {tr('replay.decisions')}
          </button>
        </div>
        {!details && <Broadcasts items={news[index]} seek={item => seek(item.index)} />}
        {details && (
          <section className="review-analysis bot-diagnostic-body" aria-label={tr('replay.decisions')} tabIndex={0}>
            <DecisionTimeline
              current={index}
              select={seek}
              points={frames.slice(start, start + 24).map((item, offset) => ({
                id: start + offset,
                label: tr('common.frameNumber', { sequence: start + offset + 1 }) + ' · ' + item.elapsedMs + ' ms',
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
              {tr('replay.snapshots')} {frame.sequence} · {frame.elapsedMs} ms{' '}
              {frame.discarded ??
                (!frame.recordedCandidates
                  ? tr('replay.noOrders')
                  : !review.simulationBot
                    ? ''
                    : frame.matchesRecording
                      ? tr('replay.sameDecisions')
                      : tr('replay.differentDecisions'))}
            </p>
            <h3>{tr('replay.originalDecisions')}</h3>
            {frame.recordedCandidates ? (
              <Candidates rows={frame.recordedCandidates} />
            ) : (
              <p>{tr('replay.noRecords')}</p>
            )}
            <h3>{tr('replay.originalResults')}</h3>
            {frame.feedback.length ? (
              frame.feedback.map((r, i) => (
                <p key={i}>
                  {r.sequence} · {replayAction(r.action)} ·{' '}
                  {receiptLabels.has(r.status) ? tr(receiptLabels.get(r.status)!) : r.status} {decisionReason(r.reason)}
                </p>
              ))
            ) : (
              <p>{tr('replay.noResults')}</p>
            )}
            {review.simulationBot && (
              <>
                <h3>{tr('replay.currentStrategyPrediction')}</h3>
                {frame.actions.length ? (
                  frame.actions.map((a, i) => (
                    <p key={i}>
                      {replayAction(a)} {a.task?.id}
                    </p>
                  ))
                ) : (
                  <p>{tr('replay.noActionThisFrame')}</p>
                )}
                <Timings data={frame.timings} />
              </>
            )}
          </section>
        )}
      </aside>
      <div className="review-transport bot-filters" role="group" aria-label={tr('replay.playbackControls')}>
        <div className="review-progress">
          <time>{clock(sample.time / 1000)}</time>
          <input
            type="range"
            aria-label={tr('replay.replayProgress')}
            min="0"
            max={duration}
            step={1}
            disabled={!duration}
            value={sample.time}
            aria-valuetext={clock(sample.time / 1000) + ' ' + tr('common.frameNumber', { sequence: index + 1 })}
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
          aria-label={tr('replay.previousFrame')}
          title={tr('replay.previousFrame')}
          disabled={!index}
          onClick={() => seek(index - 1)}
        >
          <ChevronLeft size={17} />
        </button>
        <button type="button" className="agent-button" data-tone="primary" disabled={!duration} onClick={toggle}>
          {playing ? <Pause size={15} /> : end ? <RotateCcw size={15} /> : <Play size={15} />}
          {playing ? tr('common.pause') : end ? tr('replay.restart') : tr('replay.play')}
        </button>
        <button
          type="button"
          className="agent-button"
          aria-label={tr('replay.nextFrame')}
          title={tr('replay.nextFrame')}
          disabled={end}
          onClick={() => seek(index + 1)}
        >
          <ChevronRight size={17} />
        </button>
        <select aria-label={tr('replay.playbackSpeed')} value={speed} onChange={e => setSpeed(Number(e.target.value))}>
          {[0.25, 0.5, 1, 2, 4, 8].map(n => (
            <option key={n} value={n}>
              {n}×
            </option>
          ))}
        </select>
        <span>{tr('replay.frameIndex', { index: index + 1, count: frames.length })}</span>
        {!!differences.length && (
          <button className="bot-text-button" onClick={() => seek(differences.find(i => i > index) ?? differences[0])}>
            {tr('replay.findDifferences')}
            {differences.length})
          </button>
        )}
      </div>
    </div>
  );
}
