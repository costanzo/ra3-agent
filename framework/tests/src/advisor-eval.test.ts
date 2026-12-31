import { battleSnapshot, recorded } from './fixtures';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BattleObserver } from '../../advisor/src/facts';
import { LlmError, type LlmClient } from '../../llm/src';
import type { Snapshot } from '../../sdk/src';
import { evaluate, run as cli } from '../../advisor/eval/advisor-eval-run';
import { r05Inputs, type Sample } from '../../advisor/eval/advisor-eval-samples';
import { summarize, trial } from '../../advisor/eval/advisor-eval-score';

function snapshot(second: number): Snapshot {
  const position = { x: 200, y: 200 },
    health = { current: 500, max: 1000 };
  return battleSnapshot({
    source: 'native',
    mode: 'observe',
    matchId: 'private-match',
    sequence: second + 1,
    capturedAt: second * 1000,
    capabilities: { canControl: false, canBuild: false, canTrain: false },
    roster: { self: { id: 1, buildingsComplete: true }, allies: [], enemies: [{ id: 2 }] },
    producers: [],
    yards: [],
    units: [],
    structures: [],
    buildings:
      second >= 104
        ? []
        : [{ id: 'private-site', typeId: '0x8ECE261C', ownership: 'local', constructionYard: false, health, position }],
    enemies:
      second >= 98 && second < 103
        ? [1, 2, 3].map(i => ({
            id: 'private-unit-' + i,
            playerId: 2,
            typeId: '0xCEB7DA1F',
            position,
            health,
          }))
        : [],
    economy: {
      complete: true,
      credits: second < 102 ? 2000 : 9999,
      remainingQueueCost: 0,
    },
  });
}

test('advisor evaluation is offline by default, samples three moments, and separates blind answers from identities', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-advisor-'));
  t.after(() => rm(dir, { recursive: true }));
  const file = join(dir, 'private-file.jsonl'),
    report = join(dir, 'comparison');
  const lines = Array.from({ length: 250 }, (_, i) =>
    recorded({ snapshot: snapshot(i), results: [] })
      .map(row => JSON.stringify(row))
      .join('\n'),
  );
  await writeFile(file, lines.join('\n'));
  const args = ['--file', file, '--report', report];
  const rules = await evaluate(args);
  assert.deepEqual(rules?.totals, {
    games: 1,
    snapshots: 250,
    discarded: 0,
    elapsedMs: 249000,
    fixed20: 12,
    fixed30: 8,
    fixed60: 4,
    pressureEvents: 1,
    requests: 4,
    samples: 3,
  });
  assert.deepEqual(rules?.metrics, []);
  await assert.rejects(evaluate(args), { code: 'EEXIST' });
  await assert.rejects(evaluate([...args, '--model', file]), /--live/);
  await assert.rejects(evaluate([...args, '--live', '--model', file]), /--live/);
  await assert.rejects(evaluate([...args, '--live', '--mock', '--model', file, '--model', file]), /--live/);
  const output = join(dir, 'mock');
  const run = await evaluate(['--mock', '--file', file, '--report', output]);
  assert.equal(run?.mode, 'mock');
  assert.deepEqual(
    run?.metrics.map(m => m.valid),
    [3, 3],
  );
  const parsed = JSON.parse(await readFile(join(output, 'report.json'), 'utf8'));
  assert.deepEqual(parsed.games[0].sequences, [91, 101, 241]);
  assert.equal(parsed.results[1].lossAfterMs, 4000);
  const review = await readFile(join(output, 'review.json'), 'utf8');
  assert.doesNotMatch(review, /private-|mock-a|mock-b/);
  assert.doesNotMatch(JSON.stringify(parsed), /private-/);
  const cases = JSON.parse(review).samples;
  assert.deepEqual(
    cases[0].answers.map((a: { blind: string }) => a.blind),
    ['A', 'B'],
  );
  assert.equal(
    cases[1].answers.find((a: { blind: string }) => a.blind === parsed.results[1].rows[0].blind).recommendations.length,
    1,
  );
  assert.doesNotMatch(JSON.stringify(cases[1]), /9999/);
  await assert.rejects(cli(['--grade', output]), /versusRules/);
  for (const item of cases)
    for (const answer of item.answers) {
      Object.assign(answer, {
        accurate: true,
        priorityAppropriate: true,
        actionable: true,
        duplicate: false,
        severeError: false,
        falseAlarm: answer.recommendations.length > 0,
        versusRules: 'same',
        reason: '已人工核对',
      });
    }
  await writeFile(join(output, 'review.json'), JSON.stringify({ mode: 'mock', samples: cases }));
  const scored = await cli(['--grade', output]);
  assert.ok(scored && 'models' in scored);
  assert.deepEqual(
    scored.models.map(m => m.falseAlarms),
    [3, 0],
  );
  assert.ok(scored.models.every(m => m.qualified === null));
  assert.equal(r05Inputs('.', 'dev').length, 6);
  assert.equal(r05Inputs('.', 'holdout').length, 3);
  assert.ok(
    r05Inputs('.', 'all')
      .slice(-3)
      .every(g => g.group === 'holdout'),
  );
});

test('advisor evaluation keeps later observations local, excludes stale answers, and counts failures and unknown usage', async () => {
  const observer = new BattleObserver();
  const frames = [98, 99, 100, 101, 102, 103, 104].map(i => observer.observe(snapshot(i))!);
  const sample: Sample = {
    id: 'x',
    atMs: 2000,
    group: 'dev',
    facts: frames[2],
    following: frames.slice(3),
    endMs: 4000,
    lossAfterMs: 4000,
  };
  let prompt = '';
  const client: LlmClient = {
    outputs: ['text'],
    async generate(request) {
      prompt = JSON.stringify(request.messages);
      return {
        finish: 'stop',
        text: JSON.stringify({ recommendations: sample.facts.alerts }),
        model: 'test',
        usage: { inputTokens: 100, outputTokens: 20 },
      };
    },
  };
  function timed(ms: number, current: LlmClient = client) {
    let elapsed = 0;
    return trial(current, sample, () => (elapsed += ms));
  }
  const valid = await timed(800),
    stale = await timed(3000),
    late = await timed(8100);
  assert.doesNotMatch(prompt, /private-|9999/);
  assert.equal(valid.remainingMs, 3200);
  assert.equal(valid.recommendations.length, 1);
  assert.equal(stale.status, 'stale');
  assert.deepEqual(stale.recommendations, []);
  assert.equal(late.status, 'timeout');
  const limited = await timed(1250, {
    outputs: ['text'],
    async generate() {
      throw new LlmError('rate_limit');
    },
  });
  const price = { inputPerMillion: 1, outputPerMillion: 5, currency: 'USD' };
  const summary = summarize([valid, stale, limited, late], price);
  assert.equal(summary.validRate, 0.25);
  assert.deepEqual(summary.failures, { stale: 1, rate_limit: 1, timeout: 1 });
  assert.equal(summary.p50Ms, 1250);
  assert.equal(summary.p95Ms, 8100);
  assert.equal(summary.cost, null);
  assert.equal(summarize([valid, stale], price).cost, 0.0004);
});

test('paired CLI passes identical evidence through Chat Completions and Messages using in-memory HTTP responses', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-advisor-'));
  t.after(() => rm(dir, { recursive: true }));
  const file = join(dir, 'private-input.jsonl'),
    report = join(dir, 'pair');
  await writeFile(
    file,
    [100, 101, 102]
      .map(i =>
        recorded({ snapshot: snapshot(i), results: [] })
          .map(row => JSON.stringify(row))
          .join('\n'),
      )
      .join('\n'),
  );
  const args = ['--file', file, '--at', '0', '--report', report, '--live'];
  for (const protocol of ['chat-completions', 'anthropic']) {
    const config = join(dir, protocol + '.json');
    await writeFile(
      config,
      JSON.stringify({
        protocol,
        model: 'example',
        output: 'text',
        endpoint: 'http://127.0.0.1/private-' + protocol,
        price: { currency: 'CNY', inputPerMillion: 2, outputPerMillion: 10 },
      }),
    );
    args.push('--model', config);
  }
  const payloads: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    payloads.push(body.messages.at(-1).content);
    const text = '{"recommendations":[]}';
    return Response.json(
      url.endsWith('anthropic')
        ? {
            content: [{ type: 'text', text }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 50, output_tokens: 10 },
          }
        : {
            choices: [{ message: { content: text }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 50, completion_tokens: 10 },
          },
    );
  });
  const result = await evaluate(args);
  assert.deepEqual(
    result?.metrics.map(m => m.cost),
    [0.0002, 0.0002],
  );
  assert.equal(payloads.length, 2);
  assert.equal(payloads[0], payloads[1]);
  assert.doesNotMatch(payloads[0], /private-|9999/);
  assert.doesNotMatch(await readFile(join(report, 'report.json'), 'utf8'), /private-|127\.0\.0\.1/);
});

test('paired CLI defaults to Responses and counts usage for incomplete replies without accepting their advice', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-advisor-'));
  t.after(() => rm(dir, { recursive: true }));
  const file = join(dir, 'private-input.jsonl'),
    report = join(dir, 'pair');
  await writeFile(
    file,
    [100, 101, 102]
      .map(i =>
        recorded({ snapshot: snapshot(i), results: [] })
          .map(row => JSON.stringify(row))
          .join('\n'),
      )
      .join('\n'),
  );
  const bodies: string[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => {
      body += chunk;
    });
    req.on('end', () => {
      bodies.push(body);
      const incomplete = req.url === '/second/v1/responses';
      const status = incomplete ? 'incomplete' : 'completed';
      res.end(
        JSON.stringify({
          status,
          incomplete_details: incomplete ? { reason: 'max_output_tokens' } : null,
          output: [
            {
              type: 'message',
              role: 'assistant',
              status,
              content: [{ type: 'output_text', text: '{"recommendations":[]}' }],
            },
          ],
          usage: { input_tokens: 50, output_tokens: 10 },
        }),
      );
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const args = ['--file', file, '--at', '0', '--report', report, '--live'];
  for (const model of ['first', 'second']) {
    const config = join(dir, model + '.json');
    await writeFile(
      config,
      JSON.stringify({
        model,
        protocol: model === 'first' ? undefined : 'responses',
        output: 'schema',
        endpoint: 'http://127.0.0.1:' + address.port + '/' + model + '/v1/responses',
        price: { currency: 'CNY', inputPerMillion: 2, outputPerMillion: 10 },
      }),
    );
    args.push('--model', config);
  }
  const result = await evaluate(args);
  assert.deepEqual(
    result?.metrics.map(m => m.protocol),
    ['responses', 'responses'],
  );
  assert.deepEqual(
    result?.metrics.map(m => m.valid),
    [1, 0],
  );
  assert.deepEqual(result?.metrics[1].failures, { invalid_response: 1 });
  assert.deepEqual(
    result?.metrics.map(m => m.cost),
    [0.0002, 0.0002],
  );
  assert.equal(bodies.length, 2);
  assert.doesNotMatch(bodies.join(''), /private-|9999/);
  const [first, second] = bodies.map(body => JSON.parse(body));
  assert.ok(first.input);
  assert.deepEqual(first.input, second.input);
  assert.equal(first.store, false);
  assert.equal(first.text.format.type, 'json_schema');
  assert.deepEqual(first.text.format.schema.required, ['recommendations']);
});
