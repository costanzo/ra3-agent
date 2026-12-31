import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OrthographicCamera, Vector3 } from 'three';
import { BridgeClient } from '@runtime/bridge-client';
import { mapSurfaces, pickMapPoint } from './match-map-scene';

const bounds = { x: 0, y: 0, width: 400, height: 200 };
const terrain = {
  name: 'test',
  width: bounds.width,
  height: bounds.height,
  step: 200,
  columns: 3,
  rows: 2,
  elevations: [0, 40, 80, 0, 40, 80],
  waterHeight: 20,
};

test('地图反投影使用当前正交相机，平移、缩放和斜视后命中地面或水面', () => {
  const camera = new OrthographicCamera(-300, 300, 175, -175, 1, 2000);
  const surfaces = mapSurfaces(bounds, terrain);
  for (const surface of surfaces) surface.updateMatrixWorld();
  for (const tilted of [false, true]) {
    camera.position.set(215, 750, tilted ? 380 : -119);
    camera.lookAt(215, 30, -120);
    camera.zoom = tilted ? 1.35 : 1;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    for (const [x, y, z] of [
      [53, 115, 20],
      [312, 50, 62.4],
    ]) {
      const screen = new Vector3(x, z, -y).project(camera);
      const point = pickMapPoint(bounds, (screen.x + 1) / 2, (1 - screen.y) / 2, { camera, surfaces });
      assert.ok(point);
      assert.ok(Math.abs(point.x - x) < 0.001);
      assert.ok(Math.abs(point.y - y) < 0.001);
    }
    assert.equal(pickMapPoint(bounds, 0, 0, { camera, surfaces }), undefined);
  }
});

test('平面预览翻转 Y 轴，忽略留白和无效坐标', () => {
  assert.deepEqual(pickMapPoint(bounds, 0.25, 0.8), { x: 100, y: 200 * (1 - 0.8) });
  assert.deepEqual(pickMapPoint(bounds, 1, 0), { x: 400, y: 200 });
  assert.equal(pickMapPoint(bounds, -0.1, 0.2), undefined);
  assert.equal(pickMapPoint(bounds, 0.2, 1.1), undefined);
  assert.equal(pickMapPoint(bounds, NaN, 0), undefined);
});

test('视角请求只向当前原生对局提交有效世界坐标，检查回执和非预期响应', async t => {
  const matchId = 'test';
  const request = { matchId, target: { x: 129.62, y: 85 } };
  const posted: unknown[] = [];
  let reply = () => Response.json({ matchId, target: { x: Math.fround(129.62), y: 85 } });
  let source = 'native';
  let freshness = 'fresh';
  let mapId = matchId;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (init.method === 'POST') {
      posted.push({ path, body: JSON.parse(String(init.body)) });
      return reply();
    }
    if (path === '/v1/status')
      return Response.json({ matchId, source, gamePhase: 'in_match', snapshotState: freshness });
    if (path === '/v1/snapshot') return Response.json({ matchId, freshness });
    if (path === '/v1/map') return Response.json({ matchId: mapId, terrain });
    return new Response(null, { status: 404 });
  });

  async function connect() {
    let ready!: () => void;
    const firstPoll = new Promise<void>(resolve => {
      ready = resolve;
    });
    const client = new BridgeClient(() => ready());
    t.after(() => client.stop());
    client.start();
    await firstPoll;
    await client.getMatchMap(matchId);
    return client;
  }

  const client = await connect();
  assert.equal(await client.focusCamera({ ...request, matchId: 'other' }), 'match_changed');
  assert.equal(await client.focusCamera({ matchId, target: { x: 401, y: 0 } }), 'invalid_point');
  assert.equal(await client.focusCamera({ matchId, target: { x: NaN, y: 1 } }), 'invalid_point');
  assert.equal(await client.focusCamera(request), null);
  assert.deepEqual(posted, [{ path: '/v1/camera', body: request }]);
  reply = () => Response.json({ reason: 'input_busy' }, { status: 409 });
  assert.equal(await client.focusCamera(request), 'input_busy');
  reply = () => new Response(null, { status: 404 });
  assert.equal(await client.focusCamera(request), 'request_failed');
  reply = () => Response.json({ ...request, matchId: 'other' });
  assert.equal(await client.focusCamera(request), 'request_failed');
  reply = () => Response.json({ matchId, target: { x: 0, y: 0 } });
  assert.equal(await client.focusCamera(request), 'request_failed');

  mapId = 'old';
  assert.equal(await (await connect()).focusCamera(request), 'snapshot_unavailable');
  mapId = matchId;
  freshness = 'stale';
  assert.equal(await (await connect()).focusCamera(request), 'snapshot_unavailable');
  freshness = 'fresh';
  source = 'demo';
  assert.equal(await (await connect()).focusCamera(request), 'unsupported_source');
  assert.equal(posted.length, 5);
});

test('首帧早于地形时尽快重读地图，成功后复用同局结果', async t => {
  let matchId = 'loading';
  let now = 0;
  let reads = 0;
  let resolveLate!: (response: Response) => void;
  const lateMap = new Promise<Response>(resolve => {
    resolveLate = resolve;
  });
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const path = new URL(url).pathname;
    if (path === '/v1/events') return new Response(null, { status: 404 });
    if (path === '/v1/status') return Response.json({ matchId, source: 'native', gamePhase: 'in_match' });
    if (path === '/v1/snapshot') return Response.json({ matchId, freshness: 'fresh' });
    if (path === '/v1/map' && ++reads > 1) return matchId === 'late' ? lateMap : Response.json({ matchId, terrain });
    return new Response(null, { status: 204 });
  });
  let next!: () => void;
  const client = new BridgeClient(() => next());
  const ready = () => client.feed.connection === 'connected' && !!client.feed.mapReady;
  t.after(() => client.stop());
  const poll = () =>
    new Promise<void>(resolve => {
      next = resolve;
    });
  const first = poll();
  client.start();
  await first;
  assert.equal(ready(), false);
  assert.equal(await client.getMatchMap(matchId), null);
  now += 250;
  await poll();
  const map = await client.getMatchMap(matchId);
  assert.equal(map?.matchId, matchId);
  assert.equal(map?.preview, null);
  now += 5000;
  await poll();
  assert.equal(ready(), true);
  assert.equal(reads, 2);
  matchId = 'late';
  await poll();
  assert.equal(ready(), false);
  const pending = client.getMatchMap(matchId);
  matchId = 'new';
  await poll();
  assert.equal((await client.getMatchMap(matchId))?.matchId, matchId);
  resolveLate(Response.json({ matchId: 'late', terrain }));
  assert.equal(await pending, null);
  await poll();
  assert.equal(ready(), true);
  assert.equal(client.matchMap?.matchId, 'new');
});
