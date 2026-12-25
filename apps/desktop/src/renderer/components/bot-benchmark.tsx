import { useState } from 'react';
import { botLabel } from '../../bot-label';
import {
  benchmarkPresets,
  type BenchmarkPreset,
  type BenchmarkSummary,
  type BotLibrary,
  type BotRequest,
  type LocalBot,
} from '../../bot-api';

const presets: Record<BenchmarkPreset, string> = {
  smoke: '快速检查 · 3 局',
  stress: '压力测试 · 120 局',
  soak: '长局测试 · 30 万帧',
  'infantry-rush': '双兵营快攻 · 2 局',
};
const outcomes: Record<string, string> = {
  goal_met: '达标',
  goal_missed: '未达标',
  error: '异常',
  interrupted: '中断',
  cancelled: '已停止',
};

export interface BenchmarkResult {
  value: BenchmarkSummary;
  file?: string;
  reportId?: string;
}

function Report({ value, file, save, busy }: BenchmarkResult & { save?: () => void; busy: boolean }) {
  const [differences, setDifferences] = useState(true);
  const columns = [
    { name: '当前策略', data: value.candidate },
    ...(value.baseline ? [{ name: '对照策略', data: value.baseline }] : []),
  ];
  const comparison = value.comparison;
  const pairs =
    comparison?.pairs.filter(pair => !differences || !pair.sameDecisions || pair.candidate !== pair.baseline) ?? [];
  return (
    <div className="bot-bench-report">
      <div className="bot-bench-heading">
        <p className="bot-bench-result" data-passed={value.passed} role="status">
          {value.cancelled ? '测试已停止' : value.passed ? '测试通过' : '测试未通过'} ·{' '}
          {(value.wallMs / 1000).toFixed(1)} 秒
        </p>
        {save && (
          <button className="agent-button" type="button" disabled={busy} onClick={save}>
            保存报告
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
            <th scope="col">指标</th>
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
            <th scope="row">达标</th>
            {columns.map(({ name, data }) => (
              <td key={name}>
                {data.passed}/{data.games} 局
              </td>
            ))}
          </tr>
          <tr>
            <th scope="row">事件恢复</th>
            {columns.map(({ name, data }) => (
              <td key={name}>
                {data.recovered}/{data.events}
              </td>
            ))}
          </tr>
          <tr>
            <th scope="row">运行异常</th>
            {columns.map(({ name, data }) => (
              <td key={name}>{data.errors}</td>
            ))}
          </tr>
          <tr>
            <th scope="row">决策耗时 P95</th>
            {columns.map(({ name, data }) => (
              <td key={name}>{data.decisionMs.p95 ?? '—'} ms</td>
            ))}
          </tr>
          <tr>
            <th scope="row">Bot 内存峰值</th>
            {columns.map(({ name, data }) => (
              <td key={name}>{(data.workerPeakBytes / 1048576).toFixed(1)} MiB</td>
            ))}
          </tr>
        </tbody>
      </table>
      {!!value.scenarios.length && (
        <details className="bot-bench-detail">
          <summary>场景结果 · {value.scenarios.length} 项</summary>
          <table className="bot-report-table">
            <thead>
              <tr>
                <th scope="col">场景</th>
                <th scope="col">当前达标</th>
                {value.baseline && <th scope="col">对照达标</th>}
              </tr>
            </thead>
            <tbody>
              {value.scenarios.map(row => (
                <tr key={row.name}>
                  <th scope="row">
                    {row.name}
                    <small>
                      {row.map} · 出生位 {row.spawn}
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
          <summary>版本差异 · {comparison.changed} 局</summary>
          <p>
            {comparison.regressions} 局由达标转为失败，{comparison.improvements} 局由失败转为达标。
          </p>
          <label className="bot-bench-check">
            <input type="checkbox" checked={differences} onChange={event => setDifferences(event.target.checked)} />{' '}
            只看差异
          </label>
          {pairs.length ? (
            <div className="bot-report-scroll">
              <table className="bot-report-table">
                <thead>
                  <tr>
                    <th scope="col">对局</th>
                    <th scope="col">当前</th>
                    <th scope="col">对照</th>
                    <th scope="col">单位差</th>
                    <th scope="col">资金差</th>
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
            <p>当前筛选下没有差异。</p>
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
          测试场景
          <select value={preset} disabled={busy} onChange={event => setPreset(event.target.value as BenchmarkPreset)}>
            {benchmarkPresets.map(item => (
              <option key={item} value={item}>
                {presets[item]}
              </option>
            ))}
          </select>
        </label>
        <label>
          对照策略
          <select value={comparing} disabled={busy} onChange={event => setBaseline(event.target.value)}>
            <option value="">无对照</option>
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
          运行测试
        </button>
        <button className="agent-button" disabled={busy} onClick={() => void request({ type: 'open-benchmark' })}>
          打开报告
        </button>
        {progress ? (
          <button className="agent-button" onClick={() => void cancel()}>
            停止测试
          </button>
        ) : (
          <button
            type="button"
            className="agent-button"
            disabled={busy || active}
            onClick={event => void simulate(event.currentTarget)}
          >
            {simulating ? '正在模拟…' : '离线模拟两局'}
          </button>
        )}
      </div>
      {progress ? (
        <div className="bot-bench-progress" role="status">
          {progress.total ? (
            <>
              已完成 {progress.completed}/{progress.total} 局
              <progress value={progress.completed} max={progress.total} aria-label="测试进度" />
            </>
          ) : (
            '正在准备策略与场景…'
          )}
        </div>
      ) : active ? (
        <p>停止机器人后可运行测试和离线模拟。</p>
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
