import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BridgeClient } from '@runtime/bridge-client';
import { MapCamera, pickMapPoint } from './match-map-scene';
import { decodeMapPreview, terrainPreview } from './map-backdrop';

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

function near(actual: { x: number; y: number } | undefined, expected: { x: number; y: number }) {
  assert.ok(actual);
  assert.ok(Math.hypot(actual.x - expected.x, actual.y - expected.y) < 1e-8);
}

test('等比俯视投影支持复盘偏移边界、地图四角、拖动、鼠标定点缩放和尺寸变化', () => {
  const camera = new MapCamera({ ...bounds, x: -70, y: 55 });
  camera.resize(600, 480);
  assert.equal(camera.frame.width / camera.frame.height, 2);
  assert.equal(camera.pick(0.5, 0.1), undefined);
  const center = { x: 130, y: 155 };
  near(camera.pick(0.5, 0.5), center);
  for (const x of [-70, 330]) {
    for (const y of [55, 255]) {
      const p = camera.project({ x, y });
      near(camera.pick(p.x, p.y), { x, y });
      assert.equal(p.y < 0.5, y === 255);
    }
  }
  camera.pan(60, -48);
  near(camera.project(center), { x: 0.6, y: 0.4 });
  camera.zoomAt(360, 192, 2.2);
  near(camera.pick(0.6, 0.4), center);
  assert.equal(camera.pick(-0.01, 0.5), undefined);
  const prior = camera.pick(0.5, 0.5)!;
  camera.resize(320, 620);
  near(camera.pick(0.5, 0.5), prior);
  camera.zoomAt(160, 310, 100);
  assert.equal(camera.zoomAt(160, 310, 2), false);
  camera.zoomAt(160, 310, 0.001);
  assert.equal(camera.zoomAt(160, 310, 0.5), false);
  camera.reset();
  near(camera.pick(0.5, 0.5), center);
  assert.equal(camera.pick(0.01, 0.5), undefined);
});

test('TGA 跳过图像 ID，按原点和位深转换为不透明、从左上角开始的像素', () => {
  for (const flags of [0, 16, 32, 48]) {
    for (const bytes of [3, 4]) {
      const tga = new Uint8Array(20 + 4 * bytes);
      tga.set([2, 0, 2]);
      tga.set([2, 0, 2, 0, bytes * 8, flags, 1, 2], 12);
      for (let i = 0; i < 4; ++i) tga.set([i, 80, 150], 20 + i * bytes);
      const decoded = decodeMapPreview(tga.buffer);
      assert.ok(decoded);
      assert.equal(decoded.width, 2);
      assert.equal(decoded.height, 2);
      const order = [
        [2, 3, 0, 1],
        [3, 2, 1, 0],
        [0, 1, 2, 3],
        [1, 0, 3, 2],
      ][flags >> 4];
      assert.deepEqual(
        [...decoded.data],
        order.flatMap(i => [150, 80, i, 255]),
      );
    }
  }
});

test('缺失、截断、超限或不符合启动器格式的底图不解码', () => {
  assert.equal(decodeMapPreview(null), undefined);
  assert.equal(decodeMapPreview(new ArrayBuffer(17)), undefined);
  const tga = new Uint8Array(21);
  tga.set([0, 0, 2]);
  tga.set([1, 0, 1, 0, 24], 12);
  assert.ok(decodeMapPreview(tga.buffer));
  assert.equal(decodeMapPreview(tga.buffer.slice(0, 20)), undefined);
  for (const [index, value] of [
    [0, 1],
    [1, 1],
    [2, 10],
    [12, 0],
    [13, 4],
    [14, 0],
    [16, 16],
  ]) {
    const bad = tga.slice();
    bad[index] = value;
    assert.equal(decodeMapPreview(bad.buffer), undefined);
  }
});

test('无贴图时用世界 Y 朝上和实际水位绘制海岸，兼容末格不足完整步长', () => {
  const t = { ...terrain, width: 300, elevations: [0, 0, 0, 100, 100, 100] };
  const image = terrainPreview(t);
  const sea = [41, 69, 68, 255];
  assert.notDeepEqual([...image.data.slice(0, 4)], sea);
  assert.deepEqual([...image.data.slice(-4)], sea);
  const dry = terrainPreview({ ...t, waterHeight: null });
  assert.notDeepEqual([...dry.data.slice(-4)], sea);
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
