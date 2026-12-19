import { randomInt } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { appPaths } from '../../../scripts/app-paths.mjs';
import { MAX_OUTPUT, PROMPT_VERSION, TIMEOUT } from '../../../packages/advisor/src/engine';
import { RULES_VERSION } from '../../../packages/advisor/src/facts';
import { createLlmClient, validateConfig, type LlmClient } from '../../../packages/llm/src';
import { collect, r05Inputs } from './advisor-eval-samples';
import { grade, summarize, trial, type Price, type Trial } from './advisor-eval-score';

export const usage = [
  'advisor-eval --r05 artifacts [--group all|dev|holdout] [--report 新目录]',
  'advisor-eval --file 录制.jsonl [--file 另一局.jsonl] [--at 采样秒数] [--report 新目录]',
  'advisor-eval --grade 已填写盲评分的目录',
  '默认只评估规则。--mock 使用两个离线替身。--live --model A.json --model B.json 向选定端点发送战局摘要。',
  '模型文件含 endpoint、model、output 和可选 price。protocol 默认 responses，也可填 chat-completions 或 anthropic。',
  'HTTPS 凭据按顺序读取 RA3_ADVISOR_KEY_1 和 RA3_ADVISOR_KEY_2。',
].join('\n');

class EvaluationError extends Error {
  name = 'EvaluationError';
}

interface Candidate {
  model: string;
  protocol: string;
  output: string;
  price?: Price;
  client: LlmClient;
}

async function loadCandidate(path: string, index: number): Promise<Candidate> {
  try {
    const { price, ...settings } = JSON.parse(await readFile(path, 'utf8'));
    const config = validateConfig(settings);
    if (
      price !== undefined &&
      (!price ||
        typeof price.currency !== 'string' ||
        !/^[A-Z]{3}$/.test(price.currency) ||
        Object.keys(price).length !== 3 ||
        ![price.inputPerMillion, price.outputPerMillion].every(n => Number.isFinite(n) && n >= 0))
    ) {
      throw new EvaluationError('单价需填写 currency、inputPerMillion 和 outputPerMillion');
    }
    const key = config.endpoint.startsWith('https:') ? process.env['RA3_ADVISOR_KEY_' + (index + 1)] : undefined;
    const client = createLlmClient(config, key);
    return { model: config.model, protocol: config.protocol, output: config.output, price, client };
  } catch (error) {
    if (error instanceof EvaluationError) throw error;
    throw new EvaluationError('请检查第 ' + (index + 1) + ' 个模型配置与对应凭据');
  }
}

function mock(model: string): Candidate {
  return {
    model,
    protocol: 'mock',
    output: 'text',
    client: {
      outputs: ['text'],
      async generate(request) {
        const id = JSON.parse(request.messages.at(-1)!.text)[0]?.id;
        const recommendations =
          model === 'mock-a' && id
            ? [{ priority: 'normal', title: '测试建议', suggestion: '核对当前观测。', evidence: [id] }]
            : [];
        return { finish: 'stop', model, text: JSON.stringify({ recommendations }) };
      },
    },
  };
}

export async function evaluate(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      help: { type: 'boolean' },
      report: { type: 'string' },
      r05: { type: 'string' },
      file: { type: 'string', multiple: true },
      group: { type: 'string' },
      at: { type: 'string' },
      live: { type: 'boolean' },
      model: { type: 'string', multiple: true },
      mock: { type: 'boolean' },
    },
  });
  if (values.help) return;
  const group = values.group ?? 'all';
  const at = values.at === undefined ? undefined : Number(values.at);
  if (
    values.report === '' ||
    !!values.file === !!values.r05 ||
    (values.group && !values.r05) ||
    !['all', 'dev', 'holdout'].includes(group) ||
    (at !== undefined && (!values.file || !values.at?.trim() || !Number.isFinite(at) || at < 0)) ||
    (values.live ? values.mock || values.model?.length !== 2 : values.model)
  )
    throw new EvaluationError(usage);

  const inputs = values.r05
    ? r05Inputs(values.r05, group)
    : values.file!.map((file, i) => ({ file, label: 'file-' + (i + 1), group: 'custom' }));
  const mode = values.live ? 'live' : values.mock ? 'mock' : 'rules';
  const candidates = values.live
    ? await Promise.all(values.model!.map(loadCandidate))
    : values.mock
      ? [mock('mock-a'), mock('mock-b')]
      : [];
  // Finish validation and reserve a new directory before any paid request.
  const { games, totals, samples } = await collect(inputs, at);
  if (values.r05 && (games.length !== inputs.length || games.some(g => g.sequences.length !== 3))) {
    throw new EvaluationError('R05 每局需要两个定时点和一个受压点，请检查录制');
  }
  if (!samples.length) throw new EvaluationError('录制没有达到取样条件，请用 --file 和 --at 指定采样秒数');
  const directory = values.report ?? join(appPaths().reports, 'advisor-' + Date.now());
  await mkdir(resolve(directory, '..'), { recursive: true, mode: 0o700 });
  await mkdir(directory);
  const save = (name: string, value: unknown) =>
    writeFile(join(directory, name), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  const trials: Trial[][] = candidates.map(() => []);
  const review = [],
    results = [];
  for (const [index, sample] of samples.entries()) {
    // Reverse query order for alternate samples, but randomize the blind labels separately.
    const order = [...candidates.keys()];
    if (index % 2) order.reverse();
    for (const i of order) trials[i].push(await trial(candidates[i].client, sample));
    const flip = randomInt(2);
    const rows = trials.map((items, i) => ({ blind: i === flip ? 'A' : 'B', ...items[index] }));
    const { id, group, atMs, facts } = sample;
    results.push({ id, group, lossAfterMs: sample.lossAfterMs ?? null, rows });
    review.push({
      id,
      group,
      atMs,
      sequence: facts.sequence,
      evidence: facts.evidence.map(({ id, text }) => ({ id, text })),
      rules: facts.alerts,
      answers: rows
        .toSorted((a, b) => a.blind.localeCompare(b.blind))
        .map(r => ({
          blind: r.blind,
          recommendations: r.status === 'ok' ? r.recommendations : null,
          accurate: null,
          priorityAppropriate: null,
          actionable: null,
          falseAlarm: null,
          duplicate: null,
          severeError: null,
          versusRules: null,
          reason: '',
        })),
    });
  }
  const metrics = candidates.map(({ model, protocol, output, price }, i) => ({
    model,
    protocol,
    output,
    ...summarize(trials[i], price),
    groups: Object.fromEntries(
      [...new Set(samples.map(s => s.group))].map(group => [
        group,
        summarize(
          trials[i].filter((_, k) => samples[k].group === group),
          price,
        ),
      ]),
    ),
  }));
  await save('review.json', { mode, versusRulesOptions: ['better', 'same', 'worse'], samples: review });
  await save('report.json', {
    mode,
    timestamp: new Date().toISOString(),
    promptVersion: PROMPT_VERSION,
    rulesVersion: RULES_VERSION,
    maxOutputTokens: MAX_OUTPUT,
    timeoutMs: TIMEOUT,
    totals,
    games,
    metrics,
    results,
  });
  return { mode, totals, metrics, directory };
}

export async function run(args: string[]) {
  if (args[0] !== '--grade') return evaluate(args);
  if (args.length !== 2 || !args[1]) throw new EvaluationError(usage);
  try {
    const input = async (file: string) => JSON.parse(await readFile(join(args[1], file), 'utf8'));
    return grade(await input('report.json'), await input('review.json'));
  } catch {
    throw new EvaluationError(
      '请核对同一轮 report.json 和 review.json，完成每个有效回答的布尔评分、versusRules 与 reason',
    );
  }
}
