import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import { test, type TestContext } from 'node:test';
import {
  createLlmClient,
  LlmError,
  validateConfig,
  type LlmConfig,
  type LlmRequest,
  type Output,
} from '../../../packages/llm/src';

const messages = [
  { role: 'system', text: 'Return JSON.' },
  { role: 'user', text: 'Say hello' },
] as const;
const request = (output: Output = { kind: 'text' }): LlmRequest => ({ messages, output, maxOutputTokens: 100 });
const config = (endpoint: string, output: Output['kind'] = 'text'): LlmConfig => ({
  protocol: 'chat-completions',
  endpoint,
  model: 'example',
  output,
});
const signal = new AbortController().signal;
const chat = (content: string | null, finish = 'stop') => ({
  choices: [{ message: { content }, finish_reason: finish }],
});

// An ephemeral local endpoint exercises the actual POST, headers, redirects and cancellation.
async function serve(t: TestContext, reply: (res: ServerResponse, index: number) => void) {
  const calls: { url?: string; method?: string; headers: IncomingHttpHeaders; body: unknown }[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => {
      body += chunk;
    });
    req.on('end', () => {
      calls.push({ url: req.url, method: req.method, headers: req.headers, body: JSON.parse(body) });
      reply(res, calls.length - 1);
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
  return { url: 'http://127.0.0.1:' + address.port, calls };
}

test('model profiles normalize full URLs, reject unsafe settings and require credentials outside loopback', () => {
  const remote = config(' HTTPS://EXAMPLE.ORG:443/v1/chat/completions ');
  assert.deepEqual(
    validateConfig({ ...remote, model: ' example ' }),
    config('https://example.org/v1/chat/completions'),
  );
  for (const url of ['http://localhost:1234', 'http://127.0.0.2:1234', 'http://[::1]:1234']) {
    assert.deepEqual(createLlmClient(config(url)).outputs, ['text']);
  }
  for (const url of [
    'https://name:secret@example.org',
    'http://127.0.0.1.evil',
    'http://example.org',
    'http://0.0.0.0',
    'http://localhost.invalid',
    'data:,x',
    'file:///test',
    'https://example.org?secret',
    'https://example.org/#secret',
    'http://localhost:0',
    'https:example.org',
    'https://example.org/\nfoo',
    'https://invalid:xyz',
  ]) {
    assert.throws(() => validateConfig(config(url)), { code: 'invalid_request' });
  }
  for (const value of [
    undefined,
    {},
    { ...remote, apiKey: 'secret' },
    { ...remote, model: '' },
    { ...remote, output: 'stream' },
    { ...remote, protocol: 'other' },
    { ...remote, protocol: null },
  ]) {
    assert.throws(() => validateConfig(value), { code: 'invalid_request' });
  }
  for (const key of [undefined, '', 'bad\r\nkey']) assert.throws(() => createLlmClient(remote, key), { code: 'auth' });
  assert.throws(() => validateConfig({ ...remote, protocol: 'anthropic', output: 'json' }), { code: 'unsupported' });
});

test('Responses is the default and uses stateless typed input, output formats and final answer blocks', async t => {
  const { url, calls } = await serve(t, res =>
    res.end(
      JSON.stringify({
        model: 'actual',
        status: 'completed',
        error: null,
        incomplete_details: null,
        output: [
          { type: 'reasoning', summary: [{ type: 'summary_text', text: 'private' }] },
          {
            type: 'message',
            role: 'assistant',
            phase: 'commentary',
            content: [{ type: 'output_text', text: 'pending' }],
          },
          {
            type: 'message',
            role: 'assistant',
            status: 'completed',
            phase: 'final_answer',
            content: [
              { type: 'output_text', text: '{"greeting":' },
              { type: 'output_text', text: '"你好"}' },
            ],
          },
        ],
        usage: { input_tokens: 14, output_tokens: 11, output_tokens_details: { reasoning_tokens: 6 } },
      }),
    ),
  );
  const endpoint = url + '/v1/responses',
    model = 'example';
  const profile = { endpoint, model, output: 'json' } as const;
  assert.deepEqual(validateConfig(profile), { ...profile, protocol: 'responses' });
  const client = createLlmClient(profile, 'mock-responses-key');
  assert.deepEqual(client.outputs, ['json', 'text']);
  const dialog = [...messages, { role: 'assistant', text: 'Hello' }, { role: 'user', text: 'In Chinese' }] as const;
  for (const kind of ['json', 'text'] as const) {
    const result = await client.generate({ ...request({ kind }), messages: dialog }, signal);
    assert.deepEqual(result, {
      text: '{"greeting":"你好"}',
      model: 'actual',
      finish: 'stop',
      usage: { inputTokens: 14, outputTokens: 11 },
    });
  }
  const schema = { type: 'object', properties: {}, additionalProperties: false };
  const strict = createLlmClient({ endpoint, model, protocol: 'responses', output: 'schema' });
  await assert.rejects(strict.generate(request({ kind: 'json' }), signal), { code: 'unsupported' });
  await strict.generate({ ...request({ kind: 'schema', schema }), messages: dialog }, signal);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(c => c.url === '/v1/responses' && c.method === 'POST'));
  assert.equal(calls[0].headers.authorization, 'Bearer mock-responses-key');
  assert.equal(calls[2].headers.authorization, undefined);
  const body = {
    model,
    input: dialog.map(m => ({ role: m.role, content: m.text })),
    max_output_tokens: 100,
    store: false,
  };
  assert.deepEqual(calls[0].body, { ...body, text: { format: { type: 'json_object' } } });
  assert.deepEqual(calls[1].body, body);
  assert.deepEqual(calls[2].body, {
    ...body,
    text: { format: { type: 'json_schema', name: 'response', strict: true, schema } },
  });
});

test('Responses separates refusals, partial text and tool calls and rejects invalid or unfinished envelopes', async t => {
  const message = { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'partial' }] };
  const refused = { ...message, content: [{ type: 'refusal', refusal: 'private' }] };
  const completed = { status: 'completed', output: [message] };
  const incomplete = { status: 'incomplete', output: [{ ...message, status: 'incomplete' }] };
  const replies = [
    { ...incomplete, incomplete_details: { reason: 'max_output_tokens' }, usage: { output_tokens: 100 } },
    { ...incomplete, incomplete_details: { reason: 'content_filter' } },
    { ...completed, output: [message, refused] },
    { ...completed, output: [{ type: 'function_call', arguments: 'private' }] },
  ];
  const invalid = [
    { ...completed, status: 'failed', error: { message: 'private' } },
    { ...completed, status: 'in_progress' },
    { ...completed, status: 'cancelled' },
    { output: [message] },
    { ...completed, output: [], output_text: 'misleading' },
    { ...completed, output: [{ type: 'reasoning' }] },
    { ...completed, output: [{ ...message, role: 'user' }] },
    { ...completed, output: incomplete.output },
    { ...completed, output: [{ ...message, content: [{ type: 'output_text', text: 1 }] }] },
  ];
  const { url } = await serve(t, (res, i) => res.end(JSON.stringify([...replies, ...invalid][i])));
  const client = createLlmClient({ endpoint: url, model: 'example', output: 'text' });
  assert.deepEqual(await client.generate(request(), signal), {
    text: 'partial',
    model: 'example',
    finish: 'length',
    usage: { outputTokens: 100 },
  });
  for (const finish of ['refused', 'refused', 'other']) {
    assert.deepEqual(await client.generate(request(), signal), { text: '', model: 'example', finish });
  }
  for (const _ of invalid) {
    await assert.rejects(client.generate(request(), signal), { code: 'invalid_response', message: 'invalid_response' });
  }
});

test('one caller can switch compatible endpoints or Messages and retain normalized text and usage', async t => {
  const { url, calls } = await serve(t, (res, index) =>
    res.end(
      JSON.stringify(
        index < 2
          ? { ...chat('{"greeting":"你好"}'), model: 'actual', usage: { prompt_tokens: 5, completion_tokens: 3 } }
          : {
              model: 'actual',
              stop_reason: 'end_turn',
              content: [
                { type: 'thinking', thinking: 'private' },
                { type: 'text', text: '{"greeting":' },
                { type: 'text', text: '"你好"}' },
              ],
              usage: { input_tokens: 5, output_tokens: 3 },
            },
      ),
    ),
  );
  const profile = config(url + '/first/chat/completions', 'json');
  const clients = [
    createLlmClient(profile, 'mock-chat-key'),
    createLlmClient({ ...config(url + '/second/chat/completions'), model: 'local' }),
    createLlmClient({ ...config(url + '/v1/messages'), protocol: 'anthropic' }, 'mock-messages-key'),
  ];
  profile.endpoint = url + '/changed';
  for (const client of clients) {
    const result = await client.generate(
      client.outputs.includes('json') ? request({ kind: 'json' }) : request(),
      signal,
    );
    assert.deepEqual(result, {
      text: '{"greeting":"你好"}',
      model: 'actual',
      finish: 'stop',
      usage: { inputTokens: 5, outputTokens: 3 },
    });
  }
  assert.deepEqual(clients[0].outputs, ['json', 'text']);
  assert.deepEqual(
    calls.map(c => c.url),
    ['/first/chat/completions', '/second/chat/completions', '/v1/messages'],
  );
  assert.ok(calls.every(c => c.method === 'POST' && c.headers['content-type'] === 'application/json'));
  assert.equal(calls[0].headers.authorization, 'Bearer mock-chat-key');
  assert.equal(calls[1].headers.authorization, undefined);
  assert.equal(calls[2].headers.authorization, undefined);
  assert.equal(calls[2].headers['x-api-key'], 'mock-messages-key');
  assert.equal(calls[2].headers['anthropic-version'], '2023-06-01');
  const content = messages.map(m => ({ role: m.role, content: m.text }));
  assert.deepEqual(calls[0].body, {
    model: 'example',
    messages: content,
    max_tokens: 100,
    response_format: { type: 'json_object' },
  });
  assert.deepEqual(calls[1].body, { model: 'local', messages: content, max_tokens: 100 });
  assert.deepEqual(calls[2].body, {
    model: 'example',
    messages: content.slice(1),
    system: 'Return JSON.',
    max_tokens: 100,
  });
});

test('schema mode uses protocol-specific fields and rejects unadvertised modes before sending', async t => {
  const { url, calls } = await serve(t, (res, index) =>
    res.end(
      JSON.stringify(
        index === 0 ? chat('{}') : { content: [{ type: 'text', text: '{}' }], stop_reason: 'stop_sequence' },
      ),
    ),
  );
  const schema = { type: 'object', properties: {}, additionalProperties: false };
  for (const protocol of ['chat-completions', 'anthropic'] as const) {
    const client = createLlmClient({ ...config(url, 'schema'), protocol });
    assert.deepEqual(client.outputs, ['schema', 'text']);
    await assert.rejects(client.generate(request({ kind: 'json' }), signal), { code: 'unsupported' });
    assert.deepEqual(await client.generate(request({ kind: 'schema', schema }), signal), {
      text: '{}',
      model: 'example',
      finish: 'stop',
    });
  }
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].body, {
    model: 'example',
    max_tokens: 100,
    messages: messages.map(m => ({ role: m.role, content: m.text })),
    response_format: { type: 'json_schema', json_schema: { name: 'response', strict: true, schema } },
  });
  assert.deepEqual(calls[1].body, {
    model: 'example',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'Say hello' }],
    system: 'Return JSON.',
    output_config: { format: { type: 'json_schema', schema } },
  });
  const client = createLlmClient(config(url));
  await assert.rejects(client.generate(request({ kind: 'schema', schema }), signal), { code: 'unsupported' });
  const other = createLlmClient({ ...config(url), protocol: 'anthropic' });
  await assert.rejects(other.generate({ ...request(), messages: [messages[1], messages[0]] }, signal), {
    code: 'unsupported',
  });
  for (const override of [
    { maxOutputTokens: -1 },
    { messages: [] },
    { messages: [messages[0]] },
    { messages: [{ role: 'user' as const, text: '界'.repeat(400000) }] },
  ]) {
    await assert.rejects(client.generate({ ...request(), ...override }, signal), { code: 'invalid_request' });
  }
  assert.equal(calls.length, 2);
});

test('stop reasons separate truncated, refused and non-text results, keeping partial or unknown usage', async t => {
  const replies = [
    { ...chat('first', 'length'), usage: { prompt_tokens: 0, completion_tokens: -1 } },
    { choices: [{ message: { refusal: 'refusal', content: null }, finish_reason: 'stop' }] },
    chat(null, 'content_filter'),
    chat(null, 'tool_calls'),
    { stop_reason: 'max_tokens', content: [{ type: 'text', text: 'last' }] },
    { stop_reason: 'refusal', content: [] },
    { stop_reason: 'tool_use', content: [{ type: 'tool_use' }] },
  ];
  const { url } = await serve(t, (res, index) => res.end(JSON.stringify(replies[index])));
  const client = createLlmClient(config(url));
  const other = createLlmClient({ ...config(url), protocol: 'anthropic' });
  assert.deepEqual(await client.generate(request(), signal), {
    text: 'first',
    model: 'example',
    finish: 'length',
    usage: { inputTokens: 0 },
  });
  for (const finish of ['refused', 'refused', 'other']) {
    assert.deepEqual(await client.generate(request(), signal), { text: '', model: 'example', finish });
  }
  for (const finish of ['length', 'refused', 'other']) {
    assert.deepEqual(await other.generate(request(), signal), {
      text: finish === 'length' ? 'last' : '',
      model: 'example',
      finish,
    });
  }
});

test('HTTP failures hide response details, retain Retry-After and never redirect or retry', async t => {
  const cases = [
    [401, 'auth'],
    [403, 'auth'],
    [429, 'rate_limit'],
    [400, 'invalid_request'],
    [503, 'unavailable'],
    [408, 'timeout'],
    [307, 'invalid_request'],
  ] as const;
  const { url, calls } = await serve(t, (res, index) => {
    const status = cases[index]?.[0] ?? 200;
    res.writeHead(status, { 'retry-after': '2', location: '/redirect' });
    res.end('private-response');
  });
  const client = createLlmClient(config(url), 'private-key');
  for (const [, code] of cases) {
    await assert.rejects(client.generate(request(), signal), (error: unknown) => {
      assert.ok(error instanceof LlmError);
      assert.equal(error.code, code);
      assert.equal(error.retryAfterMs, 2000);
      assert.doesNotMatch(error.stack + JSON.stringify(error), /private|Say hello/);
      return true;
    });
  }
  assert.equal(calls.length, cases.length);
  assert.ok(calls.every(call => call.url === '/'));
});

test('transport failures are scrubbed and malformed retry hints are ignored', async t => {
  const { url } = await serve(t, (res, index) => {
    if (!index) return res.destroy();
    res.writeHead(429, { 'retry-after': index === 1 ? '-1' : new Date(Date.now() + 60000).toUTCString() });
    res.end();
  });
  const client = createLlmClient(config(url));
  await assert.rejects(client.generate(request(), signal), { code: 'unavailable', message: 'unavailable' });
  await assert.rejects(client.generate(request(), signal), { code: 'rate_limit', retryAfterMs: undefined });
  await assert.rejects(
    client.generate(request(), signal),
    (error: unknown) =>
      error instanceof LlmError && error.code === 'rate_limit' && !!error.retryAfterMs && error.retryAfterMs > 0,
  );
});

test('missing content, malformed envelopes and oversized responses fail closed', async t => {
  const invalid = [
    '{',
    'null',
    '{}',
    '{"choices":[]}',
    JSON.stringify(chat(null)),
    JSON.stringify({ choices: [{ message: { role: 'user', content: 'not assistant' }, finish_reason: 'stop' }] }),
    JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: 125 }] }),
  ];
  const { url } = await serve(t, (res, index) => {
    if (index < invalid.length) return res.end(invalid[index]);
    const huge = JSON.stringify(chat('a'.repeat(1024 * 1024)));
    if (index === invalid.length) return res.end(huge);
    res.write(huge.slice(0, 100));
    res.end(huge.slice(100));
  });
  for (let i = 0; i < invalid.length + 2; ++i) {
    const client = createLlmClient({
      ...config(url),
      protocol: i === invalid.length - 1 ? 'anthropic' : 'chat-completions',
    });
    await assert.rejects(client.generate(request(), signal), { code: 'invalid_response' });
  }
});

test('cancellation before dispatch, mid-body interruption and timeout return distinct safe errors', async t => {
  const controller = new AbortController();
  const { url, calls } = await serve(t, (res, index) => {
    res.write('{"pending":');
    if (!index) setTimeout(() => controller.abort(new Error('sensitive reason')), 10);
  });
  const client = createLlmClient(config(url));
  await assert.rejects(client.generate(request(), AbortSignal.abort()), { code: 'cancelled' });
  assert.equal(calls.length, 0);
  await assert.rejects(client.generate(request(), controller.signal), { code: 'cancelled', message: 'cancelled' });
  await assert.rejects(client.generate(request(), AbortSignal.timeout(25)), { code: 'timeout' });
});
