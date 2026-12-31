import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { BridgeClient } from '../../runtime/src/bridge-client';
import { LiveSession } from '../../runtime/src/live-session';
import type { Feed } from '../../runtime/src/feed';
import { flatTerrain } from './fixtures';

const matchId = '3a091702-f334-4d24-b418-1661ef700176';
const leaseId = '8a661431-ccc1-4a4d-80d8-7fa303b5cdfb';
const sound = { state: 'ready', sessionId: leaseId, backgroundEnabled: false, output: 'muted' };

function initial() {
  return {
    status: {
      source: 'demo',
      gameBuild: '演示',
      buildSupport: 'supported',
      gamePhase: 'in_match',
      snapshotState: 'fresh',
      matchId,
    },
    snapshot: {
      matchId,
      sequence: 1,
      capturedAt: new Date().toISOString(),
      freshness: 'fresh',
      player: { id: 1, credits: 1000 },
      unitCount: 0,
      units: [],
    },
    snapshotReason: null,
    sound,
    mapReady: false,
  };
}

function stream() {
  let writer!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      writer = controller;
    },
    cancel() {
      cancelled = true;
    },
  });
  return {
    response: new Response(body, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } }),
    event(name: string, value: unknown) {
      writer.enqueue(Buffer.from('event: ' + name + '\ndata: ' + JSON.stringify(value) + '\n\n'));
    },
    write(chunk: Uint8Array) {
      writer.enqueue(chunk);
    },
    get cancelled() {
      return cancelled;
    },
  };
}

test('SSE handles split UTF-8 and CRLF, sound replies and map completion without polling', async t => {
  const source = stream();
  const calls: string[] = [];
  const updated = { ...sound, backgroundEnabled: true, output: 'unmuted' };
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const path = new URL(url).pathname;
    calls.push((options.method ?? 'GET') + ' ' + path);
    if (path === '/v1/events' && new Headers(options.headers).get('accept') === 'text/event-stream')
      return source.response;
    if (path === '/sound' && options.method === 'PUT') return Response.json(updated);
    if (path === '/v1/map') return Response.json({ matchId, terrain: flatTerrain(200, 200) });
    throw new Error(path);
  });
  const feeds: Feed[] = [];
  const client = new BridgeClient(feed => feeds.push(feed));
  t.after(() => client.stop());
  client.start();
  client.start();
  const init = Buffer.from(
    'event:init\r\ndata: ' + JSON.stringify(initial(), null, 2).replaceAll('\n', '\r\ndata: ') + '\r\n\r\n',
  );
  const cut = init.indexOf('演') + 1;
  source.write(init.subarray(0, cut));
  source.write(init.subarray(cut, -1));
  await setImmediate();
  assert.equal(feeds.length, 0);
  source.write(init.subarray(-1));
  await setImmediate();
  const first = client.feed;
  assert.ok(first.connection === 'connected' && first.status.gameBuild === '演示' && !first.mapReady);
  assert.deepEqual(calls, ['GET /v1/events']);
  assert.equal(await client.setBackgroundSound({ sessionId: leaseId, backgroundEnabled: true }), null);
  source.event('map_ready', { mapReady: true });
  await setImmediate();
  assert.ok(client.feed.connection === 'connected' && client.feed.mapReady);
  assert.deepEqual(client.feed.sound, updated);
  source.event('tick', {
    delta: { matchId, baseSequence: 1, sequence: 2, capturedAt: new Date().toISOString(), freshness: 'fresh' },
  });
  await setImmediate();
  assert.equal(client.feed.snapshot?.sequence, 2);
  assert.deepEqual(client.feed.sound, updated);
  assert.deepEqual(calls, ['GET /v1/events', 'PUT /sound', 'GET /v1/map']);
  await client.stop();
  assert.ok(source.cancelled);
});

test('a transient map error retries during a quiet stream, and leaving the match discards the pending reply', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const source = stream();
  const calls: string[] = [];
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => {
    finish = resolve;
  });
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const path = new URL(url).pathname;
    calls.push(path);
    if (path === '/v1/events') return source.response;
    return calls.length === 2 ? new Response(null, { status: 503 }) : pending;
  });
  const client = new BridgeClient(() => {});
  t.after(() => client.stop());
  client.start();
  const init = initial();
  source.event('init', { ...init, mapReady: true });
  await setImmediate();
  assert.equal(await client.getMatchMap(matchId), null);
  t.mock.timers.tick(250);
  await setImmediate();
  assert.deepEqual(calls, ['/v1/events', '/v1/map', '/v1/map']);
  const map = client.getMatchMap(matchId);
  source.event('match_end', {
    status: { ...init.status, gamePhase: 'menu', matchId: null, snapshotState: 'pending' },
    snapshot: null,
    mapReady: false,
  });
  await setImmediate();
  finish(Response.json({ matchId, terrain: flatTerrain(200, 200) }));
  assert.equal(await map, null);
  assert.equal(client.matchMap, undefined);
  assert.ok(client.feed.connection === 'connected' && client.feed.snapshot === null && !client.feed.mapReady);
});

test('SSE heartbeats renew a lease independently of decision frames and local expiry, timeout releases it', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  t.mock.method(performance, 'now', () => Date.now());
  const source = stream();
  const actions: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    if (url.endsWith('/v1/events')) return source.response;
    if (url.endsWith('/v1/control')) {
      const action = JSON.parse(String(options.body)).action;
      actions.push(action);
      return action === 'release' ? new Response(null, { status: 204 }) : Response.json({ matchId, leaseId });
    }
    throw new Error(url);
  });
  const frames: string[] = [];
  const session = new LiveSession({
    onStatus() {},
    onControlError: assert.fail,
    afterFrame(_, frame) {
      frames.push(frame.world ? 'ready' : frame.reason);
    },
  });
  t.after(() => session.close());
  session.start();
  source.event('init', initial());
  await setImmediate();
  assert.deepEqual(frames, ['ready']);
  assert.equal(await session.client.control.acquire(matchId), undefined);
  for (let n = 0; n < 2; n++) {
    t.mock.timers.tick(1000);
    source.write(Buffer.from(': keep-alive\n\n'));
    await setImmediate();
  }
  assert.deepEqual(actions, ['acquire', 'renew', 'renew']);
  assert.deepEqual(frames, ['ready']);
  t.mock.timers.tick(500);
  await setImmediate();
  assert.deepEqual(frames, ['ready', 'stale']);
  t.mock.timers.tick(3000);
  await setImmediate();
  assert.deepEqual(frames, ['ready', 'stale', 'disconnected']);
  assert.deepEqual(actions, ['acquire', 'renew', 'renew', 'release']);
  assert.equal(session.client.control.token(matchId), undefined);
  assert.ok(source.cancelled);
});

test('a missing SSE delta baseline drops the feed and reconnects for init without polling or overlapping callbacks', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const original = stream();
  const replacement = stream();
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls.push(new URL(url).pathname);
    return calls.length === 1 ? original.response : replacement.response;
  });
  let release!: () => void;
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  const seen: string[] = [];
  const client = new BridgeClient(async feed => {
    seen.push(feed.connection);
    if (seen.length === 1) await held;
  });
  t.after(() => client.stop());
  client.start();
  original.event('init', initial());
  original.event('tick', {
    delta: { matchId, baseSequence: 4, sequence: 5, capturedAt: new Date().toISOString(), freshness: 'fresh' },
  });
  await setImmediate();
  assert.deepEqual(seen, ['connected']);
  release();
  await setImmediate();
  assert.deepEqual(client.feed, { connection: 'disconnected' });
  assert.ok(original.cancelled);
  t.mock.timers.tick(250);
  const next = initial();
  next.snapshot.sequence = 6;
  replacement.event('init', next);
  await setImmediate();
  assert.deepEqual(calls, ['/v1/events', '/v1/events']);
  assert.deepEqual(seen, ['connected', 'disconnected', 'connected']);
  assert.ok(client.feed.connection === 'connected' && client.feed.snapshot?.sequence === 6);
});
