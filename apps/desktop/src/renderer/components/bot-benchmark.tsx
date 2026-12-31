import { translatedLabels, tr } from '../../i18n';
import { useState } from 'react';
import { botName as botLabel } from '../../i18n/game';
import {
  benchmarkPresets,
  type BenchmarkPreset,
  type BenchmarkSummary,
  type BotLibrary,
  type BotRequest,
  type LocalBot,
} from '../../bot-api';

const presets: Record<BenchmarkPreset, string> = {
  get smoke() {
    return tr('benchmark.quickCheck3Matches');
  },
  get stress() {
    return tr('benchmark.stressTest120Matches');
  },
  get soak() {
    return tr('benchmark.endurance300kFrames');
  },
  get 'infantry-rush'() {
    return tr('benchmark.dualBarracks2Matches');
  },
};
const outcomes: Record<string, string> = translatedLabels({
  goal_met: 'benchmark.passed',
  goal_missed: 'benchmark.failed',
  error: 'benchmark.error',
  interrupted: 'benchmark.interrupted',
  cancelled: 'benchmark.stopped',
});

export interface BenchmarkResult {
  value: BenchmarkSummary;
  file?: string;
  reportId?: string;
}

function Report({ value, file, save, busy }: BenchmarkResult & { save?: () => void; busy: boolean }) {
  const [differences, setDifferences] = useState(true);
  const columns = [
    { name: tr('benchmark.currentStrategy'), data: value.candidate },
    ...(value.baseline ? [{ name: tr('benchmark.baseline'), data: value.baseline }] : []),
  ];
  const comparison = value.comparison;
  const pairs =
    comparison?.pairs.filter(pair => !differences || !pair.sameDecisions || pair.candidate !== pair.baseline) ?? [];
  return (
    <div className="bot-bench-report">
      <div className="bot-bench-heading">
        <p className="bot-bench-result" data-passed={value.passed} role="status">
          {value.cancelled
            ? tr('benchmark.testStopped')
            : value.passed
              ? tr('benchmark.testPassed')
              : tr('benchmark.testFailed')}{' '}
          · {(value.wallMs / 1000).toFixed(1)} {tr('common.seconds')}
        </p>
        {save && (
          <button className="agent-button" type="button" disabled={busy} onClick={save}>
            {tr('common.saveReport')}
          </button>
        )}
      </div>
      {file && (
        <p className="bot-path" title={file} role="status">
          {file}
        </p>
      )}
      <table className="bot-report-table">
        <thead>
          <tr>
            <th scope="col">{tr('benchmark.metric')}</th>
            {columns.map((column, index) => (
              <th scope="col" key={column.name}>
                {column.name}
                <small>{index === 0 ? value.versions?.candidate : value.versions?.baseline}</small>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">{tr('benchmark.passed')}</th>
            {columns.map(({ name, data }) => (
              <td key={name}>
                {data.passed}/{data.games} {tr('benchmark.matches')}
              </td>
            ))}
          </tr>
          <tr>
            <th scope="row">{tr('benchmark.eventRecovery')}</th>
            {columns.map(({ name, data }) => (
              <td key={name}>
                {data.recovered}/{data.events}
              </td>
            ))}
          </tr>
          <tr>
            <th scope="row">{tr('benchmark.runtimeErrors')}</th>
            {columns.map(({ name, data }) => (
              <td key={name}>{data.errors}</td>
            ))}
          </tr>
          <tr>
            <th scope="row">{tr('benchmark.p95DecisionTime')}</th>
            {columns.map(({ name, data }) => (
              <td key={name}>{data.decisionMs.p95 ?? '—'} ms</td>
            ))}
          </tr>
          <tr>
            <th scope="row">{tr('benchmark.peakBotMemory')}</th>
            {columns.map(({ name, data }) => (
              <td key={name}>{(data.workerPeakBytes / 1048576).toFixed(1)} MiB</td>
            ))}
          </tr>
        </tbody>
      </table>
      {!!value.scenarios.length && (
        <details className="bot-bench-detail">
          <summary>
            {tr('benchmark.scenarios')} {value.scenarios.length} {tr('common.total')}
          </summary>
          <table className="bot-report-table">
            <thead>
              <tr>
                <th scope="col">{tr('benchmark.scenario')}</th>
                <th scope="col">{tr('benchmark.currentPassed')}</th>
                {value.baseline && <th scope="col">{tr('benchmark.baselinePassed')}</th>}
              </tr>
            </thead>
            <tbody>
              {value.scenarios.map(row => (
                <tr key={row.name}>
                  <th scope="row">
                    {row.name}
                    <small>
                      {row.map} {tr('benchmark.spawn')} {row.spawn}
                    </small>
                  </th>
                  <td>
                    {row.candidate.passed}/{row.candidate.games}
                  </td>
                  {value.baseline && <td>{row.baseline ? row.baseline.passed + '/' + row.baseline.games : '—'}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      {comparison && (
        <details open className="bot-bench-detail">
          <summary>
            {tr('benchmark.changes')} {comparison.changed} {tr('benchmark.matches')}
          </summary>
          <p>
            {comparison.regressions} {tr('benchmark.regressed')}
            {comparison.improvements} {tr('benchmark.improved')}
          </p>
          <label className="bot-bench-check">
            <input type="checkbox" checked={differences} onChange={event => setDifferences(event.target.checked)} />{' '}
            {tr('benchmark.differencesOnly')}
          </label>
          {pairs.length ? (
            <div className="bot-report-scroll">
              <table className="bot-report-table">
                <thead>
                  <tr>
                    <th scope="col">{tr('benchmark.match')}</th>
                    <th scope="col">{tr('benchmark.current')}</th>
                    <th scope="col">{tr('benchmark.baselineLabel')}</th>
                    <th scope="col">{tr('benchmark.unitDelta')}</th>
                    <th scope="col">{tr('benchmark.creditDelta')}</th>
                  </tr>
                </thead>
                <tbody>
                  {pairs.map(pair => (
                    <tr key={pair.matchId}>
                      <th scope="row">{pair.matchId}</th>
                      <td>{outcomes[pair.candidate] ?? pair.candidate}</td>
                      <td>{outcomes[pair.baseline] ?? pair.baseline}</td>
                      <td>{pair.unitDelta ?? '—'}</td>
                      <td>{pair.creditDelta ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p>{tr('benchmark.noDifferencesForTheseFilters')}</p>
          )}
        </details>
      )}
    </div>
  );
}

export function BenchmarkPanel({
  library,
  selected,
  busy,
  report,
  request,
  simulating,
  simulate,
  cancel,
}: {
  library?: BotLibrary;
  selected: LocalBot;
  busy: boolean;
  report?: BenchmarkResult;
  request: (value: BotRequest) => Promise<void>;
  simulating: boolean;
  simulate: (trigger: HTMLButtonElement) => Promise<void>;
  cancel: () => Promise<void>;
}) {
  const [preset, setPreset] = useState<BenchmarkPreset>('smoke');
  const [baseline, setBaseline] = useState('');
  const comparing = library?.items.some(item => item.id === baseline) ? baseline : '';
  const progress = library?.benchmark;
  const reportId = report?.reportId;
  const active = !!library?.activeId;
  return (
    <div className="bot-diagnostic-body">
      <div className="bot-filters bot-bench-controls">
        <label>
          {tr('benchmark.testScenario')}
          <select value={preset} disabled={busy} onChange={event => setPreset(event.target.value as BenchmarkPreset)}>
            {benchmarkPresets.map(item => (
              <option key={item} value={item}>
                {presets[item]}
              </option>
            ))}
          </select>
        </label>
        <label>
          {tr('benchmark.baseline')}
          <select value={comparing} disabled={busy} onChange={event => setBaseline(event.target.value)}>
            <option value="">{tr('benchmark.noBaseline')}</option>
            {library?.items
              .filter(item => item.id !== selected.id)
              .map(item => (
                <option key={item.id} value={item.id}>
                  {botLabel(item)}
                </option>
              ))}
          </select>
        </label>
      </div>
      <div className="bot-filters">
        <button
          className="agent-button"
          data-tone="primary"
          disabled={busy || active}
          onClick={() => void request({ type: 'benchmark', id: selected.id, preset, baseline: comparing || undefined })}
        >
          {tr('benchmark.runTest')}
        </button>
        <button className="agent-button" disabled={busy} onClick={() => void request({ type: 'open-benchmark' })}>
          {tr('benchmark.openReport')}
        </button>
        {progress ? (
          <button className="agent-button" onClick={() => void cancel()}>
            {tr('benchmark.stopTest')}
          </button>
        ) : (
          <button
            type="button"
            className="agent-button"
            disabled={busy || active}
            onClick={event => void simulate(event.currentTarget)}
          >
            {simulating ? tr('benchmark.simulating') : tr('benchmark.simulateTwoMatches')}
          </button>
        )}
      </div>
      {progress ? (
        <div className="bot-bench-progress" role="status">
          {progress.total ? (
            <>
              {tr('benchmark.completed')} {progress.completed}/{progress.total} {tr('benchmark.matches')}
              <progress value={progress.completed} max={progress.total} aria-label={tr('benchmark.testProgress')} />
            </>
          ) : (
            tr('benchmark.preparingStrategyAndScenarios')
          )}
        </div>
      ) : active ? (
        <p>{tr('benchmark.stopTheBotToTestOr')}</p>
      ) : null}
      {!progress && report && (
        <Report
          key={reportId ?? report.file}
          value={report.value}
          file={report.file}
          busy={busy}
          save={reportId && !report.file ? () => void request({ type: 'save-benchmark', reportId }) : undefined}
        />
      )}
    </div>
  );
}
