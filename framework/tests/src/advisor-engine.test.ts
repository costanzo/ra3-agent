import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { analyze, answerQuestion, Cadence } from '../../advisor/src/engine';
import { AdvisorSession, type AdvisorView } from '../../advisor/src/session';
import { BattleObserver } from '../../advisor/src/facts';
import { LlmError, type LlmClient, type LlmResponse } from '../../llm/src';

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
    const facts = observer.observe(
      {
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
      },
      false,
      session.language,
    )!;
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

const question = { id: 'local-id', text: '我该优先恢复供电吗？' };
const answer = { answer: '用电超过供电，优先恢复供电。', evidence: ['power'] };
const answered = (value: unknown = answer) => ({ ...reply(), text: JSON.stringify(value) });

test('model questions use a direct answer with verified references in every output mode', async () => {
  const facts = setup(async () => reply()).frame();
  const signal = new AbortController().signal;
  for (const kind of ['text', 'json', 'schema'] as const) {
    const result = await answerQuestion(
      {
        outputs: [kind],
        async generate(req) {
          assert.equal(req.output.kind, kind);
          if (req.output.kind === 'schema')
            assert.deepEqual(Reflect.get(req.output.schema, 'required'), ['answer', 'evidence']);
          assert.deepEqual(JSON.parse(req.messages[1].text), { question: question.text, evidence: facts.evidence });
          assert.doesNotMatch(JSON.stringify(req), /local-id|private-match/);
          return answered();
        },
      },
      facts,
      signal,
      question.text,
    );
    assert.deepEqual(result, { ...answer, usage: reply().usage });
  }
  for (const value of [
    null,
    { recommendations: [] },
    { ...answer, command: 'move' },
    { ...answer, answer: ' ' },
    { ...answer, answer: 'x'.repeat(301) },
    { ...answer, evidence: [] },
    { ...answer, evidence: ['hidden'] },
  ]) {
    await assert.rejects(
      answerQuestion({ outputs: ['text'], generate: async () => answered(value) }, facts, signal, question.text),
      { code: 'invalid_response' },
    );
  }
});

test('chat keeps the answer and its original evidence when live advice changes on the next frame', async () => {
  const { session, frame, latest } = setup(async req =>
    JSON.parse(req.messages[1].text).question ? answered() : reply(),
  );
  frame();
  session.request();
  await tick();
  assert.equal(session.request(question), false);
  assert.equal(latest().replies.length, 0);
  for (let i = 0; i < 10; i++) frame(1000);
  assert.equal(session.request(question), true);
  assert.equal(latest().replies[0].id, question.id);
  await tick();
  assert.equal(latest().replies[0].answer?.text, answer.answer);
  assert.deepEqual(latest().replies[0].answer?.sources, latest().alerts[0].sources);
  assert.equal(latest().analyzed?.sequence, 1);
  assert.equal(latest().budget.tokens, 240);
  const original = latest().replies[0];
  assert.ok(!original.historical);
  frame(100, true);
  assert.equal(latest().analyzed, undefined);
  assert.deepEqual(latest().recommendations, []);
  assert.deepEqual(latest().replies, [{ ...original, historical: true }]);
  frame(100);
  assert.equal(latest().replies[0].historical, true);
});

test('a condition changing during inference makes the verified answer historical on arrival', async () => {
  const { session, frame, latest } = setup(async () => answered());
  frame();
  session.request(question);
  frame(100, true);
  await tick();
  const first = latest().replies[0];
  assert.equal(first.historical, true);
  assert.equal(first.answer?.text, answer.answer);
  assert.equal(first.sequence, 1);
  assert.equal(first.error, undefined);
  assert.equal(latest().analyzed, undefined);
  assert.equal(latest().budget.requests, 1);
});

test('the 30s live limit keeps earlier turns and errors readable until the session ends', async () => {
  let calls = 0;
  const { session, frame, latest, views } = setup(async () => {
    if (++calls === 2) throw new LlmError('auth');
    return answered();
  });
  frame();
  session.request(question);
  await tick();
  for (let i = 0; i < 10; i++) frame(1000);
  session.request({ ...question, id: 'second' });
  await tick();
  for (let i = 0; i < 19; i++) frame(1000);
  assert.ok(!latest().replies[0].historical);
  frame(1000);
  assert.equal(latest().replies[0].historical, true);
  for (let i = 0; i < 11; i++) frame(1000);
  assert.equal(latest().replies[0].answer?.text, answer.answer);
  assert.equal(latest().replies[1].error, 'auth');
  session.reset();
  assert.equal(views.at(-1), null);
  frame();
  assert.deepEqual(latest().replies, []);
});

test('a break in observation cancels the question and cannot publish an old answer as history', async () => {
  const { session, frame, latest } = setup(async () => answered());
  frame();
  session.request(question);
  frame(2500);
  await tick();
  assert.deepEqual(latest().replies, []);
  assert.equal(latest().analyzing, false);
});

test('a failed or cancelled question never turns into local advice', async () => {
  const { session, frame, latest, views } = setup(async () => {
    throw new LlmError('auth');
  });
  frame();
  session.request(question);
  await tick();
  assert.equal(latest().replies[0].error, 'auth');
  assert.equal(latest().replies[0].answer, undefined);
  assert.equal(latest().error, undefined);
  assert.equal(latest().alerts.length, 1);
  for (let i = 0; i < 10; i++) frame(1000);
  session.request(question);
  session.reset();
  await tick();
  assert.equal(views.at(-1), null);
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

test('switching languages preserves pending answers, evidence, usage and cadence', async () => {
  const prompts: string[] = [];
  const { session, frame, latest } = setup(async req => {
    const system = req.messages[0].text;
    prompts.push(system);
    if (!JSON.parse(req.messages[1].text).question) return reply();
    return answered(system.includes('English') ? { answer: 'Restore power.', evidence: ['power'] } : answer);
  });
  frame();
  assert.equal(session.request(question), true);
  session.setLanguage('en-US');
  await tick();
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /简体中文/);
  const first = latest().replies[0];
  assert.equal(first.answer?.text, answer.answer);
  for (let i = 0; i < 10; i++) frame(1000);
  assert.equal(prompts.length, 1);
  assert.equal(session.request({ id: 'english', text: '如何恢复供电？' }), true);
  await tick();
  assert.match(prompts[1], /English/);
  assert.equal(latest().replies[1].answer?.text, 'Restore power.');
  assert.deepEqual(latest().replies[0], first);
  assert.equal(latest().budget.tokens, 240);
  for (let i = 0; i < 10; i++) frame(1000);
  assert.ok(session.request());
  await tick();
  assert.equal(prompts.length, 3);
  assert.match(prompts[2], /English/);
  assert.equal(latest().analyzed?.language, 'en-US');
  assert.equal(latest().budget.requests, 3);
  assert.equal(latest().budget.tokens, 360);
});

test('automatic requests and their retries keep the original language', async () => {
  const prompts: string[] = [];
  const { session, frame, latest } = setup(async req => {
    prompts.push(req.messages[0].text);
    if (prompts.length === 1) throw new LlmError('rate_limit', 0);
    return reply();
  });
  session.setLanguage('en-US');
  frame();
  for (let i = 0; i < 60; i++) frame(1000);
  session.setLanguage('zh-CN');
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(prompts.length, 2);
  for (const text of prompts) assert.match(text, /English/);
  assert.equal(latest().analyzed?.language, 'en-US');
  assert.equal(latest().budget.requests, 2);
});
