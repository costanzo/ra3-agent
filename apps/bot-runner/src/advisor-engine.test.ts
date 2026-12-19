import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { analyze, Cadence } from '../../../packages/advisor/src/engine';
import { AdvisorSession, type AdvisorView } from '../../../packages/advisor/src/session';
import { BattleObserver } from '../../../packages/advisor/src/facts';
import { LlmError, type LlmClient, type LlmResponse } from '../../../packages/llm/src';

const advice = { title: '供电不足', priority: 'high', suggestion: '先恢复供电。', evidence: ['power'] };
const reply = (rows: unknown[] = [advice]): LlmResponse => ({
  text: JSON.stringify({ recommendations: rows }),
  model: 'test',
  finish: 'stop',
  usage: { inputTokens: 80, outputTokens: 40 },
});

function setup(generate: LlmClient['generate'], requests = 0) {
  const observer = new BattleObserver();
  let clock = 100000,
    sequence = 0;
  const matchId = 'private-match';
  const views: (AdvisorView | null)[] = [];
  const session = new AdvisorSession(
    { outputs: ['json'], generate },
    v => views.push(structuredClone(v)),
    { matchId, requests, tokens: 0, estimated: false },
    () => clock,
  );
  function frame(ms = 0, supplied = false) {
    clock += ms;
    const facts = observer.observe({
      canBuild: false,
      canControl: false,
      canTrain: false,
      matchId,
      world: {
        matchId,
        capturedAt: clock,
        sequence: ++sequence,
        soldiers: new Map(),
        visibleEnemies: [],
        power: { generated: supplied ? 200 : 0, consumed: 100 },
      },
    })!;
    session.observe(facts);
    return facts;
  }
  return { session, views, frame, latest: () => views.at(-1)! };
}

test('all output modes validate references, size, finish and strict structure before publication', async () => {
  const facts = setup(async () => reply()).frame();
  for (const kind of ['text', 'json', 'schema'] as const) {
    const result = await analyze(
      {
        outputs: [kind],
        async generate(req) {
          assert.equal(req.output.kind, kind);
          assert.ok(!JSON.stringify(req).includes('private-match'));
          return reply();
        },
      },
      facts,
      new AbortController().signal,
    );
    assert.deepEqual(result.recommendations, [advice]);
  }
  for (const response of [
    reply([{ ...advice, evidence: ['secret'] }]),
    reply([{ ...advice, action: 'build' }]),
    reply(Array(4).fill(advice)),
    reply([{ ...advice, suggestion: 'x'.repeat(161) }]),
    { ...reply(), text: '{' },
    { ...reply(), finish: 'length' as const },
  ]) {
    await assert.rejects(
      analyze({ outputs: ['text'], generate: async () => response }, facts, new AbortController().signal),
      { code: 'invalid_response' },
    );
  }
});

test('pressure that persists across cooldown is served once, early trigger restarts the periodic clock', () => {
  const cadence = new Cadence();
  const facts = setup(async () => reply()).frame();
  const run = (s: number, ...pressure: string[]) =>
    cadence.update({ ...facts, baseline: false, capturedAt: s * 1000, pressure });
  assert.equal(run(0), false);
  assert.equal(run(9, 'a'), false);
  assert.equal(run(10, 'a'), true);
  assert.equal(run(12, 'a', 'b'), false);
  assert.equal(run(20, 'a', 'b'), true);
  assert.equal(run(60, 'b'), false);
  assert.equal(run(80, 'b'), true);
  cadence.reset();
  assert.equal(run(90, 'b'), false);
});

test('single in-flight request, usage accounting and advice invalidation on recovery', async () => {
  let calls = 0;
  const { frame, session, latest } = setup(async () => {
    calls++;
    return reply();
  });
  frame();
  session.request();
  session.request();
  frame(100);
  await tick();
  assert.equal(latest().recommendations.length, 1);
  assert.equal(latest().budget.tokens, 120);
  assert.equal(latest().analyzed?.sequence, 1);
  frame(100, true);
  assert.equal(latest().recommendations.length, 0);
  assert.equal(latest().analyzed, undefined);
  session.request();
  assert.equal(calls, 1);
});

test('disconnect and stale replies do not revive an alert, even when the provider ignores abort', async () => {
  const { frame, views, session } = setup(async () => reply());
  frame();
  session.request();
  session.reset();
  await tick();
  assert.equal(views.at(-1), null);
  frame(3000, true);
  assert.equal(views.at(-1)?.recommendations.length, 0);
});

test('automatically analyzes after 60 seconds, expires output and suppresses changed evidence at delivery', async () => {
  let calls = 0;
  const { frame, latest, session } = setup(async () => {
    calls++;
    return reply();
  });
  frame();
  for (let i = 0; i < 59; i++) frame(1000);
  assert.equal(calls, 0);
  frame(1000);
  await tick();
  assert.equal(calls, 1);
  assert.equal(latest().recommendations.length, 1);
  for (let i = 0; i < 30; i++) frame(1000);
  assert.equal(latest().recommendations.length, 0);
  session.request();
  frame(100, true);
  await tick();
  assert.equal(latest().error, 'outdated');
  assert.equal(latest().recommendations.length, 0);
});

test('a transient error retries once, authentication and exhausted budgets never retry', async () => {
  for (const code of ['auth', 'rate_limit', 'unavailable'] as const) {
    const { frame, session, latest } = setup(async () => {
      throw new LlmError(code, 0);
    });
    frame();
    session.request();
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(latest().budget.requests, code === 'auth' ? 1 : 2);
    assert.equal(latest().error, code);
    assert.equal(latest().alerts[0].priority, 'high');
  }
  const { frame, session, latest } = setup(async () => assert.fail(), 40);
  frame();
  session.request();
  await tick();
  assert.equal(latest().error, 'budget');
  assert.equal(latest().budget.requests, 40);
});
