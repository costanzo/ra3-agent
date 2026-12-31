import { tr } from '../i18n';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, mkdtemp, readFile, readdir, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { BenchmarkPreset, BenchmarkSummary } from '../bot-api';

// The runner streams recordings and per-game data, so keep the whole bundle on disk until saved.
export class BenchmarkDraft {
  readonly id = randomUUID();
  readonly directory: string;

  private constructor(
    private readonly root: string,
    private readonly preset: BenchmarkPreset,
  ) {
    this.directory = join(root, 'result');
  }

  static async create(preset: BenchmarkPreset) {
    return new BenchmarkDraft(await mkdtemp(join(tmpdir(), 'ra3-benchmark-')), preset);
  }

  async save(parent: string) {
    const target = await realpath(parent);
    const rel = relative(await realpath(this.root), target);
    if (!rel || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel)))
      throw new Error(tr('native.saveTheReportOutsideTheTemporary'));
    const files = await readdir(this.directory, { withFileTypes: true });
    if (!files.some(file => file.name === 'report.json') || files.some(file => !file.isFile()))
      throw new Error(tr('native.incompleteTestReportRunTheTest'));
    const output = await mkdtemp(join(target, 'ra3-' + this.preset + '-' + Date.now() + '-'));
    try {
      for (const { name } of files) {
        await copyFile(join(this.directory, name), join(output, name), constants.COPYFILE_EXCL);
      }
      return join(output, 'report.json');
    } catch (error) {
      await rm(output, { recursive: true, force: true });
      throw error;
    }
  }

  async dispose() {
    await rm(this.root, { recursive: true, force: true, maxRetries: 3 }).catch(error =>
      console.error('Cannot remove temporary benchmark', error),
    );
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const measure = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const result = (value: unknown) => record(value) && count(value.games) && count(value.passed);

function totals(value: unknown) {
  if (
    !record(value) ||
    !result(value) ||
    !count(value.errors) ||
    !count(value.events) ||
    !count(value.recovered) ||
    !measure(value.workerPeakBytes) ||
    !record(value.decisionMs)
  )
    return false;
  return ['p50', 'p95', 'p99', 'max'].every(
    key =>
      value.decisionMs &&
      record(value.decisionMs) &&
      (value.decisionMs[key] === null || measure(value.decisionMs[key])),
  );
}

export async function readBenchmarkReport(path: string): Promise<BenchmarkSummary> {
  const info = await stat(path);
  if (!info.isFile() || info.size > 4 * 1024 * 1024) throw new Error(tr('native.chooseAReportJsonUpTo'));
  const report: unknown = JSON.parse(await readFile(path, 'utf8'));
  if (
    !record(report) ||
    report.schema !== 1 ||
    typeof report.passed !== 'boolean' ||
    !measure(report.wallMs) ||
    (report.cancelled !== undefined && typeof report.cancelled !== 'boolean') ||
    !totals(report.candidate) ||
    (report.baseline !== undefined && !totals(report.baseline))
  ) {
    throw new Error(tr('native.couldNotReadTheBenchmarkReport'));
  }
  const diff = report.comparison;
  if (
    diff !== undefined &&
    (!record(diff) ||
      !count(diff.changed) ||
      !count(diff.regressions) ||
      !count(diff.improvements) ||
      !Array.isArray(diff.pairs) ||
      diff.pairs.length > 1000 ||
      diff.pairs.some(
        pair =>
          !record(pair) ||
          typeof pair.matchId !== 'string' ||
          typeof pair.candidate !== 'string' ||
          typeof pair.baseline !== 'string' ||
          typeof pair.sameDecisions !== 'boolean' ||
          (pair.unitDelta !== null && !Number.isSafeInteger(pair.unitDelta)) ||
          (pair.creditDelta !== null && !Number.isSafeInteger(pair.creditDelta)),
      ))
  ) {
    throw new Error(tr('native.invalidVersionComparisonData'));
  }
  const scenarios = report.scenarios ?? [];
  if (
    !Array.isArray(scenarios) ||
    scenarios.length > 1000 ||
    scenarios.some(
      row =>
        !record(row) ||
        typeof row.name !== 'string' ||
        typeof row.map !== 'string' ||
        !count(row.spawn) ||
        !count(row.frames) ||
        !result(row.candidate) ||
        (row.baseline !== undefined && !result(row.baseline)),
    )
  ) {
    throw new Error(tr('native.invalidScenarioData'));
  }
  const label = (role: 'candidate' | 'baseline') => {
    const bot = Array.isArray(report.bots) ? report.bots.find(item => record(item) && item.role === role) : undefined;
    // Leave room for a 100-code-point name, release version and local label.
    return typeof bot?.label === 'string' ? bot.label.slice(0, 384) : undefined;
  };
  return {
    passed: report.passed,
    wallMs: report.wallMs,
    candidate: report.candidate,
    baseline: report.baseline,
    comparison: diff,
    scenarios,
    cancelled: report.cancelled === true,
    versions: { candidate: label('candidate'), baseline: label('baseline') },
  } as BenchmarkSummary;
}
