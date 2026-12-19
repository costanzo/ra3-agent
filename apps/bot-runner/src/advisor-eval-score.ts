import { isDeepStrictEqual } from 'node:util';
import { analyze, TIMEOUT } from '../../../packages/advisor/src/engine';
import { isCurrent, type BattleFacts } from '../../../packages/advisor/src/facts';
import { LlmError, type LlmClient, type LlmResponse } from '../../../packages/llm/src';
import type { Sample } from './advisor-eval-samples';

export interface Price {
  currency: string;
  inputPerMillion: number;
  outputPerMillion: number;
}
export interface Trial {
  status: 'ok' | 'stale' | LlmError['code'];
  ms: number;
  remainingMs: number | null;
  recommendations: BattleFacts['alerts'];
  usage?: LlmResponse['usage'];
}

// No retries in a paired comparison. Billable usage is retained even if output validation fails.
export async function trial(client: LlmClient, sample: Sample, now = () => performance.now()): Promise<Trial> {
  const started = now(),
    signal = AbortSignal.timeout(TIMEOUT);
  let usage: Trial['usage'],
    recommendations: Trial['recommendations'] = [],
    status: Trial['status'] = 'ok';
  try {
    ({ recommendations } = await analyze(
      {
        outputs: client.outputs,
        async generate(request, signal) {
          const result = await client.generate(request, signal);
          usage = result.usage;
          return result;
        },
      },
      sample.facts,
      signal,
    ));
  } catch (error) {
    status = error instanceof LlmError ? error.code : 'unavailable';
  }
  const ms = Math.round(now() - started);
  if (ms >= TIMEOUT || signal.aborted) status = 'timeout';
  if (status === 'ok') {
    const delivery = sample.facts.capturedAt + ms;
    const delivered = sample.following.filter(frame => frame.capturedAt <= delivery);
    const latest = delivered.at(-1) ?? sample.facts;
    const relevant = recommendations.filter(item => isCurrent(sample.facts, latest, item.evidence));
    if (
      ms > sample.endMs ||
      delivery - latest.capturedAt >= 2500 ||
      delivered.some(frame => frame.baseline) ||
      (recommendations.length && !relevant.length)
    )
      status = 'stale';
    recommendations = relevant;
  }
  return {
    status,
    ms,
    usage,
    recommendations: status === 'ok' ? recommendations : [],
    remainingMs: status === 'ok' && sample.lossAfterMs !== undefined ? sample.lossAfterMs - ms : null,
  };
}

export function summarize(rows: Trial[], price?: Price) {
  const times = rows.map(r => r.ms).sort((a, b) => a - b);
  const percentile = (p: number) => times[Math.ceil(times.length * p) - 1] ?? null;
  const count = (status: Trial['status']) => rows.filter(r => r.status === status).length;
  const rate = (n: number) => (rows.length ? n / rows.length : null);
  const tokens = (key: 'inputTokens' | 'outputTokens') =>
    rows.every(r => r.usage?.[key] !== undefined) ? rows.reduce((n, r) => n + r.usage![key]!, 0) : null;
  const inputTokens = tokens('inputTokens'),
    outputTokens = tokens('outputTokens');
  const cost =
    price && inputTokens !== null && outputTokens !== null
      ? (inputTokens * price.inputPerMillion + outputTokens * price.outputPerMillion) / 1e6
      : null;
  return {
    calls: rows.length,
    retries: 0,
    valid: count('ok'),
    validRate: rate(count('ok')),
    failures: Object.fromEntries([...new Set(rows.map(r => r.status))].filter(s => s !== 'ok').map(s => [s, count(s)])),
    p50Ms: percentile(0.5),
    p95Ms: percentile(0.95),
    timeoutRate: rate(count('timeout')),
    staleRate: rate(count('stale')),
    inputTokens,
    outputTokens,
    price,
    cost,
    estimatedMatchCost: cost !== null && rows.length ? (cost * 12) / rows.length : null,
  };
}

interface Ballot {
  blind: string;
  recommendations: Trial['recommendations'] | null;
  accurate: boolean;
  priorityAppropriate: boolean;
  actionable: boolean;
  falseAlarm: boolean;
  duplicate: boolean;
  severeError: boolean;
  versusRules: 'better' | 'same' | 'worse';
  reason: string;
}

interface Scores {
  mode: string;
  metrics: { model: string; protocol: string }[];
  results: { id: string; group: string; rows: (Trial & { blind: string })[] }[];
}

/** Unblind only after manual review. A mock run can never qualify a model. */
export function grade(report: Scores, review: { mode: string; samples: { id: string; answers: Ballot[] }[] }) {
  const ballots = new Map(review.samples.map(s => [s.id, s.answers]));
  if (
    report.mode !== review.mode ||
    report.metrics.length !== 2 ||
    !report.results.length ||
    ballots.size !== report.results.length ||
    ballots.size !== review.samples.length
  )
    throw new Error('评测与评分表不一致');
  const models = report.metrics.map(({ model, protocol }, i) => {
    let valid = 0,
      severe = 0,
      falseAlarms = 0,
      duplicates = 0,
      holdout = 0,
      better = 0,
      worse = 0;
    for (const { id, group, rows } of report.results) {
      const row = rows[i];
      const vote = ballots.get(id)?.find(a => a.blind === row.blind);
      if (!vote || !isDeepStrictEqual(vote.recommendations, row.status === 'ok' ? row.recommendations : null)) {
        throw new Error('评分对象不一致');
      }
      if (row.status === 'ok') {
        if (
          ![
            vote.accurate,
            vote.priorityAppropriate,
            vote.actionable,
            vote.falseAlarm,
            vote.duplicate,
            vote.severeError,
          ].every(value => typeof value === 'boolean') ||
          !['better', 'same', 'worse'].includes(vote.versusRules) ||
          !vote.reason?.trim()
        )
          throw new Error('评分未完成');
        valid++;
        if (vote.severeError) severe++;
        if (vote.falseAlarm) falseAlarms++;
        if (vote.duplicate) duplicates++;
      }
      if (group === 'holdout') {
        holdout++;
        if (row.status !== 'ok' || vote.versusRules === 'worse') worse++;
        else if (vote.versusRules === 'better') better++;
      }
    }
    const qualified =
      report.mode === 'live' && report.results.length === 27 && holdout === 9
        ? valid >= 26 && severe === 0 && better > worse
        : null;
    return {
      model,
      protocol,
      valid,
      severe,
      falseAlarms,
      duplicates,
      holdout,
      better,
      worse,
      same: holdout - better - worse,
      qualified,
    };
  });
  return { mode: report.mode, models, distinctProtocols: models[0].protocol !== models[1].protocol };
}
