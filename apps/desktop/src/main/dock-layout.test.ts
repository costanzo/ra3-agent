import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Feed } from '../feed';
import { dockLayout, dockTarget, readFrame } from './dock-layout';

test('only a verified native match can request window placement, including during stale snapshots', () => {
  const status = {
    source: 'native',
    matchId: 'match',
    gamePhase: 'in_match',
    buildSupport: 'supported',
    captureHealth: { pid: 77 },
    snapshotState: 'stale',
  };
  const target = (change: object) => dockTarget({ connection: 'connected', status: { ...status, ...change } } as Feed);
  assert.deepEqual(target({}), { matchId: 'match', pid: 77 });
  for (const change of [
    { source: 'demo' },
    { gamePhase: 'menu' },
    { buildSupport: 'unsupported' },
    { matchId: null },
    { captureHealth: { pid: 0 } },
    { captureHealth: { pid: 2.5 } },
    { captureHealth: undefined },
  ])
    assert.equal(target(change), undefined);
  assert.equal(dockTarget({ connection: 'disconnected' }), undefined);
});

test('two nonoverlapping regions exclude the entire visible game on a scaled secondary screen', () => {
  const display = { workArea: { x: -2560, y: 0, width: 2560, height: 1400 }, scaleFactor: 1.5 };
  const frame = readFrame('window -3840 0 3840 2100 2880 1674 1')!;
  assert.deepEqual(dockLayout(frame, display), {
    width: 1920,
    height: 1116,
    shape: [
      { x: 1920, y: 0, width: 640, height: 1400 },
      { x: 0, y: 1116, width: 1920, height: 284 },
    ],
  });
  for (const scale of [1, 1.25, 1.5, 1.75, 2]) {
    const area = { ...display, scaleFactor: scale };
    const layout = dockLayout(
      { ...frame, w: 2560 * scale, h: 1400 * scale, width: Math.round(1495 * scale), height: Math.round(871 * scale) },
      area,
    )!;
    assert.ok(Math.floor(layout.width * scale) >= Math.round(1495 * scale));
    assert.ok(Math.floor(layout.height * scale) >= Math.round(871 * scale));
    assert.equal(layout.shape.reduce((n, r) => n + r.width * r.height, 0) + layout.width * layout.height, 2560 * 1400);
  }
});

test('reject malformed window reports, fullscreen, insufficient space or a changed monitor', () => {
  for (const line of [
    'minimized',
    'window 0 0 1 1 0 1 1',
    'window 0 0 1 1 1.1 1 0',
    'window 0 0 1 1 1 1 2',
    'window 0 0 1 1 1 1 1 1',
  ])
    assert.equal(readFrame(line), undefined);
  const display = { workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 };
  const frame = readFrame('window 0 0 1920 1040 1280 752 0')!;
  assert.ok(dockLayout(frame, display));
  for (const change of [{ width: 1920, height: 1080 }, { width: 1600 }, { height: 933 }, { w: 2560 }])
    assert.equal(dockLayout({ ...frame, ...change }, display), undefined);
});
