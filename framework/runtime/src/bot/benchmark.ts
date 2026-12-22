import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { runMatch } from './scenario';
import { parseSuite, type ScenarioConfig } from './scenario-config';
import { describeScript } from './script';

const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';
const mib = (bytes: number) => (bytes / 1048576).toFixed(1);

class Distribution {
  private readonly counts = new Map<number, number>();
  count = 0;

  add(ms: number) {
    this.count++;
    this.counts.set(ms, (this.counts.get(ms) ?? 0) + 1);
  }

  summary() {
    const sorted = [...this.counts].sort(([a], [b]) => a - b);
    const percentile = (p: number) => {
      let rank = Math.ceil(this.count * p);
      for (const [ms, count] of sorted) {
        rank -= count;
        if (rank <= 0) return ms;
      }
      return null;
    };
    return {
      samples: this.count,
      p50: percentile(0.5),
      p95: percentile(0.95),
      p99: percentile(0.99),
      max: percentile(1),
    };
  }
}

type Role = 'candidate' | 'baseline';

async function trial(
  entry: string,
  role: Role,
  config: ScenarioConfig,
  seed: number,
  matchId: string,
  distribution: Distribution,
  recording?: string,
  cwd?: string,
  signal?: AbortSignal,
) {
  const elapsed = new Distribution();
  const digest = createHash('sha256');
  const started = performance.now();
  let selected = 0,
    blocked = 0,
    lastFrame = 0,
    workerPeak = 0,
    workerFirst = 0,
    workerLast = 0;
  let hostPeak = process.memoryUsage.rss();
  const samples: { sequence: number; worker: number; host: number }[] = [];
  const output = recording ? openSync(recording, 'wx') : undefined;
  let result: Awaited<ReturnType<typeof runMatch>> | undefined;
  let error: string | undefined;
  try {
    result = await runMatch(entry, matchId, {
      config,
      seed,
      cwd,
      signal,
      write: output === undefined ? undefined : row => writeFileSync(output, JSON.stringify(row) + '\n'),
      sample(sequence, ms, candidates, rss) {
        lastFrame = sequence;
        elapsed.add(ms);
        distribution.add(ms);
        digest.update(JSON.stringify([sequence, candidates]) + '\n');
        for (const candidate of candidates) {
          if (candidate.selected) selected++;
          if (candidate.blocked) blocked++;
        }
        if (rss !== undefined) {
          workerFirst ||= rss;
          workerLast = rss;
          workerPeak = Math.max(workerPeak, rss);
          const host = process.memoryUsage.rss();
          hostPeak = Math.max(hostPeak, host);
          if (sequence === 1 || sequence % 5000 === 0 || sequence === config.frames) {
            samples.push({ sequence, worker: rss, host });
          }
        }
      },
    });
  } catch (cause) {
    if (!signal?.aborted) error = String(cause).slice(0, 500);
  } finally {
    if (output !== undefined) closeSync(output);
  }
  return {
    role,
    name: config.name,
    matchId,
    seed,
    lastFrame,
    selected,
    blocked,
    error,
    result,
    outcome: result?.outcome ?? (signal?.aborted ? 'cancelled' : 'error'),
    recording: recording && basename(recording),
    decisionHash: digest.digest('hex'),
    wallMs: Math.round(performance.now() - started),
    decisionMs: elapsed.summary(),
    rssBytes: { workerFirst, workerPeak, workerLast, hostPeak, hostLast: process.memoryUsage.rss(), samples },
  };
}

type Row = Awaited<ReturnType<typeof trial>>;

function totals(rows: Row[], times: Distribution) {
  const passed = rows.filter(r => r.outcome === 'goal_met').length;
  const events = rows.flatMap(r => r.result?.events ?? []);
  return {
    games: rows.length,
    passed,
    completion: rows.length ? passed / rows.length : 0,
    errors: rows.filter(r => r.error).length,
    missed: rows.filter(r => r.outcome === 'goal_missed').length,
    events: events.length,
    recovered: events.filter(e => e.recoveredAt !== undefined).length,
    workerPeakBytes: Math.max(0, ...rows.map(r => r.rssBytes.workerPeak)),
    decisionMs: times.summary(),
  };
}

function summaryLine(role: string, name: string, summary: ReturnType<typeof totals>) {
  // Names and local version labels can contain table separators or Markdown.
  const label = role + ' · ' + name.replace(/[\r\n]/g, ' ').replace(/[\\|`*_~[\]<>&]/g, '\\$&');
  const { games, passed, completion, errors, missed, recovered, events, workerPeakBytes, decisionMs: ms } = summary;
  return `| ${label} | ${passed}/${games} (${(completion * 100).toFixed(1)}%) | ${missed} | ${errors} | ${recovered}/${events} | ${ms.samples} | ${ms.p50 ?? '—'} | ${ms.p95 ?? '—'} | ${ms.p99 ?? '—'} | ${ms.max ?? '—'} | ${mib(workerPeakBytes)} |`;
}

export interface BenchmarkOptions {
  cwd?: string;
  compareCwd?: string;
  label?: string;
  compareLabel?: string;
  signal?: AbortSignal;
  progress?: (completed: number, total: number) => void;
}

export type BenchmarkReport = Awaited<ReturnType<typeof benchmark>>['report'];

export async function benchmark(
  entry: string,
  suitePath: string,
  directory: string,
  compare?: string,
  options: BenchmarkOptions = {},
) {
  const suite = parseSuite(JSON.parse(readFileSync(suitePath, 'utf8')));
  options.signal?.throwIfAborted();
  const roles: Role[] = compare === undefined ? ['candidate'] : ['candidate', 'baseline'];
  const files = { candidate: entry, baseline: compare ?? entry };
  const workingDirectories = { candidate: options.cwd, baseline: options.compareCwd };
  const total = roles.length * suite.repeat * suite.cases.length;
  const bots = await Promise.all(
    roles.map(async role => {
      const file = resolve(files[role]);
      const { label, metadata } = await describeScript(file);
      return {
        role,
        entry: file,
        sha256: sha256(file),
        label: (role === 'candidate' ? options.label : options.compareLabel) ?? label,
        metadata,
      };
    }),
  );
  options.signal?.throwIfAborted();
  const metadata = {
    schema: 1,
    started: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    runnerSha256: sha256(__filename),
    workerSha256: sha256(join(__dirname, 'bot-worker.cjs')),
    bots,
  };
  const started = performance.now();
  const rssStart = process.memoryUsage.rss();
  const times = { candidate: new Distribution(), baseline: new Distribution() };
  const rows: Row[] = [];
  const pairs = [];
  const path = (name: string) => join(directory, name);
  mkdirSync(resolve(directory, '..'), { recursive: true });
  mkdirSync(directory);
  writeFileSync(path('suite.json'), json(suite), { flag: 'wx' });
  writeFileSync(path('environment.json'), json(metadata), { flag: 'wx' });
  const log = openSync(path('games.jsonl'), 'wx');
  try {
    rounds: for (let i = 0; i < suite.repeat; i++) {
      const seed = (suite.seed + i) >>> 0;
      for (const config of suite.cases) {
        const matchId = config.name + '-' + seed;
        const pair = new Map<Role, Row>();
        // Alternate ordering so neither build always runs first in a pair.
        for (const role of i % 2 ? roles.toReversed() : roles) {
          if (options.signal?.aborted) break rounds;
          const recording = suite.recordFirst && i === 0 ? path(role + '-' + matchId + '.jsonl') : undefined;
          const row = await trial(
            files[role],
            role,
            config,
            seed,
            matchId,
            times[role],
            recording,
            workingDirectories[role],
            options.signal,
          );
          writeFileSync(log, JSON.stringify(row) + '\n');
          pair.set(role, row);
          rows.push(row);
          options.progress?.(rows.length, total);
        }
        const a = pair.get('candidate')!,
          b = pair.get('baseline');
        if (b)
          pairs.push({
            matchId,
            sameDecisions: !a.error && !b.error && a.decisionHash === b.decisionHash,
            candidate: a.outcome,
            baseline: b.outcome,
            unitDelta: a.result && b.result ? a.result.units - b.result.units : null,
            creditDelta: a.result && b.result ? a.result.credits - b.result.credits : null,
          });
      }
    }
  } finally {
    closeSync(log);
  }

  const candidate = totals(
    rows.filter(r => r.role === 'candidate'),
    times.candidate,
  );
  const baseline =
    compare === undefined
      ? undefined
      : totals(
          rows.filter(r => r.role === 'baseline'),
          times.baseline,
        );
  const comparison = baseline && {
    changed: pairs.filter(p => !p.sameDecisions).length,
    regressions: pairs.filter(p => p.baseline === 'goal_met' && p.candidate !== 'goal_met').length,
    improvements: pairs.filter(p => p.candidate === 'goal_met' && p.baseline !== 'goal_met').length,
    pairs,
  };
  const rssEnd = process.memoryUsage.rss();
  const host = {
    startBytes: rssStart,
    peakBytes: Math.max(rssStart, rssEnd, ...rows.map(r => Math.max(r.rssBytes.hostPeak, r.rssBytes.hostLast))),
    endBytes: rssEnd,
  };
  const wallMs = Math.round(performance.now() - started);
  const cancelled = options.signal?.aborted === true;
  const passed =
    !cancelled &&
    candidate.games === suite.cases.length * suite.repeat &&
    candidate.passed === candidate.games &&
    !baseline?.errors;
  const scenarios = suite.cases.map(item => {
    const count = (role: Role) => {
      const games = rows.filter(r => r.role === role && r.name === item.name);
      return { games: games.length, passed: games.filter(r => r.outcome === 'goal_met').length };
    };
    return {
      name: item.name,
      map: item.map,
      spawn: item.spawn,
      frames: item.frames,
      candidate: count('candidate'),
      baseline: baseline && count('baseline'),
    };
  });
  const report = { ...metadata, wallMs, passed, cancelled, host, candidate, baseline, comparison, scenarios };
  writeFileSync(path('report.json'), json(report), { flag: 'wx' });
  const lines = [
    '# Bot 离线回归报告',
    '',
    `${cancelled ? '已停止' : passed ? '通过' : '未通过'} · ${metadata.platform} ${metadata.arch} · Node ${metadata.node} · 用时 ${(wallMs / 1000).toFixed(1)} 秒`,
    '',
    ...(suite.cases.some(item => !item.objective) ? ['常规场景要求至少两座精炼厂、五个单位。'] : []),
    ...(suite.cases.some(item => item.objective === 'infantry_rush')
      ? ['infantry_rush 要求双兵营、花完资金且一犬、20 维和、16 标枪到达静态目标。']
      : []),
    '所有计划事件均须触发并恢复。离线结果不代表实机胜负。',
    '',
    '| 版本 | 达标 | 未达标 | 异常 | 恢复事件 | 决策帧 | P50 ms | P95 ms | P99 ms | 最大 ms | 单个 Bot 峰值 MiB |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    summaryLine('候选', bots[0].label, candidate),
  ];
  if (baseline && comparison) {
    lines.push(
      summaryLine('对照', bots[1].label, baseline),
      '',
      `配对 ${pairs.length} 局，决策不同或不可比较 ${comparison.changed} 局。达标转失败 ${comparison.regressions} 局，失败转达标 ${comparison.improvements} 局。`,
    );
  }
  lines.push(
    '',
    `Runner RSS 起始 / 采样峰值 / 结束为 ${mib(host.startBytes)} / ${mib(host.peakBytes)} / ${mib(host.endBytes)} MiB。决策耗时不含进程启动和 IPC。`,
    '',
    '## 场景结果',
    '',
    '| 场景 | 地图 | 出生位 | 帧数上限 | 候选达标 | 对照达标 |',
    '|---|---|---:|---:|---:|---:|',
  );
  for (const item of scenarios) {
    const label = (result: typeof item.candidate) => result.passed + '/' + result.games;
    lines.push(
      `| ${item.name} | ${item.map} | ${item.spawn} | ${item.frames} | ${label(item.candidate)} | ${item.baseline ? label(item.baseline) : '—'} |`,
    );
  }
  const failed = rows.filter(r => r.outcome !== 'goal_met');
  if (failed.length) {
    lines.push('', '## 未通过的对局', '');
    for (const row of failed) {
      const missing = row.result?.events.filter(e => !e.recoveredAt).map(e => e.kind + '@' + e.at);
      const reason =
        row.outcome === 'cancelled'
          ? '测试已停止'
          : (row.error?.replace(/[\r\n`<>]/g, ' ') ??
            (missing?.length ? '未恢复 ' + missing.join(', ') : '运营目标未达成'));
      lines.push(`- ${row.role} · ${row.matchId} · 最后决策帧 ${row.lastFrame} · ${reason}`);
    }
  }
  lines.push(
    '',
    '[配置](suite.json) · [版本与环境](environment.json) · [逐局数据](games.jsonl) · [汇总与对比](report.json)',
    '',
  );
  writeFileSync(path('report.md'), lines.join('\n'), { flag: 'wx' });
  return { passed, directory, candidate, baseline, report };
}
