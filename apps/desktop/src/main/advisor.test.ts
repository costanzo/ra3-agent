import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { ReadyFrame } from '@runtime/core/contracts';
import type { AdvisorState, LlmConfig } from '../advisor-api';
import { AdvisorHost } from './advisor-host';
import { AdvisorProfiles } from './advisor-profiles';

const workerFile = resolve('dist/main/advisor-worker.cjs');
const key = 'sample-private-key';
const config = (endpoint: string): LlmConfig => ({
  protocol: 'chat-completions',
  model: 'sample',
  endpoint,
  output: 'json',
});

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'ra3-advisor-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'advisor.json');
  // Only opaque references reach disk. Each test has its own in-memory safe storage.
  const values = new Map<string, string>();
  const secrets = {
    isEncryptionAvailable: () => true,
    encryptString(value: string) {
      const id = 'opaque-' + values.size;
      values.set(id, value);
      return Buffer.from(id);
    },
    decryptString(buffer: Buffer) {
      const value = values.get(buffer.toString());
      if (!value) throw Error();
      return value;
    },
  };
  const profiles = new AdvisorProfiles(path, secrets);
  const states: AdvisorState[] = [];
  const host = new AdvisorHost(profiles, state => states.push(state), workerFile);
  t.after(() => host.close());
  return { path, profiles, secrets, states, host };
}

test('invalid advisor configuration cannot be overwritten with a new profile', async t => {
  const { host, path } = await fixture(t);
  const invalid = '[{"invalid":true}]';
  await writeFile(path, invalid);
  await host.load();
  assert.match(host.state.error ?? '', /advisor\.json/);
  const reply = await host.request({ type: 'save', config: config('https://example.org/v1/chat/completions'), key });
  assert.equal(reply.ok, false);
  assert.equal(await readFile(path, 'utf8'), invalid);
});

test('advisor credentials persist only in safe storage and remain bound to endpoint and protocol', async t => {
  const { profiles, path, secrets, host, states } = await fixture(t);
  const first = config('https://example.org/v1/chat/completions');
  const reply = await host.request({ type: 'save', config: first, key });
  assert.ok(reply.ok);
  const id = reply.state.active;
  assert.deepEqual(reply.state.profiles, [{ id, config: first, hasKey: true }]);
  const saved = await readFile(path, 'utf8');
  const [stored] = JSON.parse(saved);
  assert.ok(!saved.includes(key));
  assert.match(Buffer.from(stored.encrypted, 'base64').toString(), /^opaque-/);
  assert.ok(!JSON.stringify([reply, states]).includes(stored.encrypted));
  assert.ok(!JSON.stringify([reply, states]).includes(key));
  const reload = new AdvisorProfiles(path, secrets);
  await reload.load();
  assert.equal(reload.resolve(id).key, key);
  await reload.save(id, { ...first, endpoint: 'https://EXAMPLE.org:443/v1/chat/completions', model: 'new' });
  assert.equal(reload.resolve(id).key, key);

  for (const target of [
    { ...first, endpoint: first.endpoint + '/changed' },
    { ...first, protocol: 'responses' as const },
    { ...first, protocol: 'anthropic' as const, output: 'text' as const },
  ]) {
    await assert.rejects(reload.save(id, target), { code: 'auth' });
    assert.equal(reload.resolve(id).config.model, 'new');
    // Even an edited profile cannot send an unchanged encrypted credential to another destination.
    await writeFile(path, JSON.stringify([{ ...stored, config: target }]));
    const edited = new AdvisorProfiles(path, secrets);
    await edited.load();
    assert.throws(() => edited.resolve(id));
    await edited.save(id, target, 'replacement');
    assert.equal(edited.resolve(id).key, 'replacement');
  }
  // The other window replaced this profile. A stale editor must reload before writing.
  const local = config('http://127.0.0.1:1234/v1/chat/completions');
  await assert.rejects(profiles.save(id, local), /已在其他窗口修改/);
  await profiles.load();
  await profiles.save(id, local);
  assert.equal(profiles.resolve(id).key, undefined);
  secrets.isEncryptionAvailable = () => false;
  const failed = await host.request({ type: 'save', id, config: first, key });
  assert.ok(!failed.ok);
  assert.ok(!JSON.stringify(failed).includes(key));
  assert.equal(profiles.list[0].hasKey, false);
  assert.ok(!JSON.parse(await readFile(path, 'utf8'))[0].encrypted);
});

function frame(matchId: string, sequence = 1): ReadyFrame {
  return {
    matchId,
    canControl: false,
    canTrain: false,
    canBuild: false,
    world: {
      matchId,
      source: 'demo',
      sequence,
      capturedAt: Date.now(),
      visibleEnemies: [],
      power: { generated: 50, consumed: 100 },
      navigationGrid: { originX: 0, originY: 0, rows: ['.'] },
      soldiers: new Map([['private-unit', { id: 'private-unit', name: 'private-name', position: { x: 1, y: 2 } }]]),
    },
  };
}

async function waitFor(condition: () => boolean, description: string) {
  const until = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() >= until) assert.fail('Timed out waiting for ' + description);
    await delay(10);
  }
}

async function endpoint(t: TestContext, path = '/chat/completions') {
  const calls: { response: ServerResponse; body: string; authorization?: string }[] = [];
  const server = createServer((req, response) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => {
      body += chunk;
    });
    req.on('end', () => calls.push({ body, response, authorization: req.headers.authorization }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return { url: 'http://127.0.0.1:' + address.port + path, calls };
}

function answer(response: ServerResponse) {
  const recommendations = [{ priority: 'high', title: '电力不足', suggestion: '优先补电。', evidence: ['power'] }];
  response.end(
    JSON.stringify({
      choices: [
        { message: { role: 'assistant', content: JSON.stringify({ recommendations }) }, finish_reason: 'stop' },
      ],
      usage: { prompt_tokens: 123, completion_tokens: 45 },
    }),
  );
}

test('saved profiles start disabled, local rules and closed hosts make no model requests', async t => {
  const { host, profiles } = await fixture(t);
  const { url, calls } = await endpoint(t);
  const id = await profiles.save(undefined, config(url));
  await host.load();
  assert.equal(host.state.active, 'off');
  host.receive(frame('one'));
  const disabled = host.state;
  assert.equal(disabled.view, null);
  assert.ok(!(await host.request({ type: 'analyze', matchId: 'one' })).ok);
  assert.ok((await host.request({ type: 'select', id: 'local' })).ok);
  host.receive(frame('one'));
  await waitFor(() => !!host.state.view?.alerts.length, 'local alert');
  assert.deepEqual(host.state.view?.alerts[0].evidence, ['power']);
  assert.ok(!(await host.request({ type: 'analyze', matchId: 'one' })).ok);
  assert.ok((await host.request({ type: 'select', id })).ok);
  host.close();
  host.receive(frame('two'));
  assert.equal(host.state.active, 'off');
  assert.equal(host.state.view, null);
  assert.equal(calls.length, 0);
});

async function pending(t: TestContext, protocol: 'responses' | 'chat-completions' = 'chat-completions') {
  const { host, states } = await fixture(t);
  const { url, calls } = await endpoint(t, protocol === 'responses' ? '/v1/responses' : undefined);
  assert.ok((await host.request({ type: 'save', config: { ...config(url), protocol }, key })).ok);
  host.receive(frame('private-match'));
  await waitFor(() => !!host.state.view, 'worker observation');
  assert.ok(!(await host.request({ type: 'analyze', matchId: 'wrong' })).ok);
  assert.ok((await host.request({ type: 'analyze', matchId: 'private-match' })).ok);
  await waitFor(() => calls.length > 0 && !!host.state.view?.analyzing, 'pending HTTP request');
  assert.ok(!(await host.request({ type: 'analyze', matchId: 'private-match' })).ok);
  return { host, states, calls, url, response: calls[0].response };
}

test('Responses worker sends redacted evidence and publishes only the final recommendation with total usage', async t => {
  const { host, states, response, calls } = await pending(t, 'responses');
  const payload = JSON.parse(calls[0].body);
  assert.equal(calls[0].authorization, 'Bearer ' + key);
  assert.doesNotMatch(calls[0].body, /private-|navigationGrid|previous_response_id/);
  assert.equal(payload.store, false);
  assert.deepEqual(payload.text.format, { type: 'json_object' });
  assert.ok(JSON.parse(payload.input.at(-1).content).some((e: { id: string }) => e.id === 'power'));
  const recommendations = [{ priority: 'high', title: '电力不足', suggestion: '优先补电。', evidence: ['power'] }];
  response.end(
    JSON.stringify({
      status: 'completed',
      output: [
        { type: 'reasoning', summary: [{ type: 'summary_text', text: 'private-summary' }] },
        {
          type: 'message',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: JSON.stringify({ recommendations }) }],
        },
      ],
      usage: { input_tokens: 123, output_tokens: 45, output_tokens_details: { reasoning_tokens: 11 } },
    }),
  );
  await waitFor(() => !!host.state.view?.analyzed, 'Responses result');
  const view = host.state.view!;
  assert.equal(view.recommendations[0].title, '电力不足');
  assert.deepEqual(view.recommendations[0].sources, view.alerts[0].sources);
  assert.equal(view.budget.tokens, 168);
  assert.equal(view.budget.requests, 1);
  assert.doesNotMatch(JSON.stringify(states) + host.report('private-match'), /sample-private-key|private-summary/);
});

test('Chat worker sends only evidence and publishes validated advice, fresh sources and usage', async t => {
  const { host, states, response, calls } = await pending(t);
  assert.equal(calls[0].authorization, 'Bearer ' + key);
  assert.doesNotMatch(calls[0].body, /private-|navigationGrid/);
  const payload = JSON.parse(calls[0].body);
  assert.deepEqual(payload.response_format, { type: 'json_object' });
  assert.ok(JSON.parse(payload.messages.at(-1).content).some((e: { id: string }) => e.id === 'power'));
  host.receive(frame('private-match', 2));
  answer(response);
  await waitFor(() => !!host.state.view?.analyzed, 'analysis result');
  const view = host.state.view!;
  assert.equal(view.analyzed?.sequence, 1);
  assert.equal(view.recommendations[0].title, '电力不足');
  assert.deepEqual(view.recommendations[0].sources, view.alerts[0].sources);
  assert.equal(view.budget.requests, 1);
  assert.equal(view.budget.tokens, 168);
  assert.equal(view.analyzing, false);
  assert.ok(!JSON.stringify(states).includes(key));
  const report = host.report('private-match')!;
  assert.equal(JSON.parse(report).records[0].sequence, 1);
  assert.doesNotMatch(report, /sample-private-key|127\.0\.0\.1|private-unit/);
  assert.equal(host.report('another-match'), undefined);
  assert.ok(!(await host.request({ type: 'analyze', matchId: 'private-match' })).ok);
  host.receive({ world: null, reason: 'not_in_match', matchId: null });
  const menu = host.state;
  assert.equal(host.report('private-match'), undefined);
  assert.equal(menu.view, null);
  host.receive(frame('new-match'));
  await waitFor(() => host.state.view?.matchId === 'new-match', 'new match');
  assert.equal(host.state.view?.budget.requests, 0);
  assert.equal(host.state.view?.recommendations.length, 0);
  assert.equal(calls.length, 1);
});

test('typed questions are bound to the active profile and match, redacted and separate from exported analysis', async t => {
  const { host, states } = await fixture(t);
  const { url, calls } = await endpoint(t);
  const request = {
    type: 'ask' as const,
    id: randomUUID(),
    profileId: 'off',
    matchId: 'private-match',
    question: '现在供电够吗？',
  };
  assert.ok(!(await host.request(request)).ok);
  assert.ok((await host.request({ type: 'select', id: 'local' })).ok);
  host.receive(frame(request.matchId));
  await waitFor(() => !!host.state.view, 'local worker');
  assert.ok(!(await host.request({ ...request, profileId: 'local' })).ok);
  assert.ok((await host.request({ type: 'save', config: config(url), key })).ok);
  request.profileId = host.state.active;
  host.receive(frame(request.matchId));
  await waitFor(() => !!host.state.view, 'question worker');
  for (const invalid of [
    { profileId: 'other' },
    { matchId: 'other' },
    { question: ' ' },
    { question: 'x'.repeat(501) },
    { id: '' },
  ]) {
    assert.ok(!(await host.request({ ...request, ...invalid })).ok);
  }
  assert.ok((await host.request(request)).ok);
  assert.equal(host.state.view?.replies[0]?.id, request.id);
  await waitFor(() => calls.length === 1 && !!host.state.view?.analyzing, 'queued question');
  assert.ok(!(await host.request({ ...request, id: randomUUID() })).ok);
  const { body, response, authorization } = calls[0];
  assert.equal(authorization, 'Bearer ' + key);
  const payload = JSON.parse(body);
  assert.equal(JSON.parse(payload.messages[1].content).question, request.question);
  assert.doesNotMatch(body, /private-|navigationGrid|sample-private-key/);
  assert.ok(!body.includes(request.id) && !body.includes(request.profileId));
  const content = JSON.stringify({ answer: '供电不足，先补电。', evidence: ['power'] });
  response.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }));
  await waitFor(() => !!host.state.view?.replies[0]?.answer, 'validated reply');
  const view = host.state.view!;
  assert.equal(view.replies[0].id, request.id);
  assert.equal(view.replies[0].answer?.text, '供电不足，先补电。');
  assert.deepEqual(view.replies[0].answer?.sources, view.alerts[0].sources);
  assert.equal(view.budget.requests, 1);
  assert.equal(view.analyzed, undefined);
  assert.equal(host.report(request.matchId), undefined);
  assert.equal(host.state.canExport, false);
  assert.doesNotMatch(JSON.stringify(states), /sample-private-key|现在供电够吗/);
  assert.ok(!(await host.request({ ...request, id: randomUUID() })).ok);
  const recovered = frame(request.matchId, 2);
  host.receive({ ...recovered, world: { ...recovered.world, power: { generated: 200, consumed: 100 } } });
  await waitFor(() => !!host.state.view?.replies[0]?.historical, 'historical answer after recovery');
  assert.deepEqual(host.state.view?.replies[0].answer, view.replies[0].answer);
  assert.deepEqual(host.state.view?.alerts, []);
  assert.equal(host.report(request.matchId), undefined);
  host.receive(frame('next'));
  await waitFor(() => host.state.view?.matchId === 'next', 'fresh worker after question');
  assert.deepEqual(host.state.view?.replies, []);
  assert.equal(calls.length, 1);
});

test('selecting another model cancels the previous worker and keeps the same-match cooldown', async t => {
  const { host, states, response, calls, url } = await pending(t);
  assert.ok((await host.request({ type: 'save', config: { ...config(url), model: 'replacement' } })).ok);
  assert.equal(host.state.view, null);
  await waitFor(() => response.destroyed, 'previous worker disconnect');
  answer(response);
  host.receive(frame('private-match', 2));
  await waitFor(() => !!host.state.view, 'new worker');
  assert.ok(!(await host.request({ type: 'analyze', matchId: 'private-match' })).ok);
  assert.equal(calls.length, 1);
  assert.ok(states.every(state => !state.view?.recommendations.length && !state.error));
});

test('stale frames discard late responses, and removing the active profile closes the advisor', async t => {
  const { host, states, response, calls } = await pending(t);
  host.receive({ matchId: 'private-match', world: null, reason: 'stale' });
  answer(response);
  assert.equal(host.state.view, null);
  host.receive(frame('next'));
  await waitFor(() => host.state.view?.matchId === 'next', 'fresh worker');
  assert.ok((await host.request({ type: 'analyze', matchId: 'next' })).ok);
  await waitFor(() => calls.length === 2, 'next model request');
  assert.ok((await host.request({ type: 'remove', id: host.state.active })).ok);
  await waitFor(() => calls[1].response.destroyed, 'closed worker disconnect');
  assert.equal(host.state.active, 'off');
  assert.equal(host.state.profiles.length, 0);
  assert.equal(host.state.view, null);
  assert.ok(states.every(state => !state.view?.recommendations.length && !state.error));
});

test('worker expires an observation and cancels the request even when the feed stops silently', async t => {
  const { host, states, response } = await pending(t);
  await waitFor(() => !host.state.view && response.destroyed, 'snapshot expiration');
  assert.notEqual(host.state.active, 'off');
  assert.ok(states.every(state => !state.view?.recommendations.length && !state.error));
});
