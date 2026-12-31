import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Marker } from './map-objects';
import { markerAt, sameDrawing, visibleMarkers, type MapView } from './live-map';
import { sameOverlays } from './map-diagnostics';

const view: MapView = { width: 200, height: 100, project: ({ x, y }) => ({ x: x * 2, y: 100 - y * 2 }) };
const unit: Marker = {
  id: 'one',
  memberId: 'one',
  owner: 1,
  side: 'self',
  kind: 'unit',
  name: '维和步兵',
  position: { x: 50, y: 30, z: 12 },
};

test('俯视图用同一组屏幕坐标命中、框选和发令，重叠时区分己方、敌方和记忆建筑', () => {
  const enemy: Marker = {
    ...unit,
    id: 'two',
    memberId: undefined,
    side: 'enemy',
    owner: 2,
    targetId: 'target',
    lowHealth: true,
  };
  const remembered: Marker = {
    ...enemy,
    id: 'old',
    kind: 'building',
    side: 'remembered',
    targetId: undefined,
    lowHealth: undefined,
  };
  const outside = { ...unit, id: 'outside', position: { x: 101, y: 30, z: 0 } };
  const points = visibleMarkers(view, [enemy, unit, remembered, outside]);
  assert.equal(points.length, 3);
  const pos = { x: 100, y: 40 };
  assert.equal(markerAt(points, pos), enemy);
  assert.equal(markerAt(points, pos, 'member'), unit);
  assert.equal(markerAt(points, pos, 'enemy'), enemy);
  assert.equal(markerAt(points.slice(1), pos, 'enemy'), undefined);
  assert.equal(markerAt(points, { x: 113, y: 40 }), undefined);
  assert.equal(markerAt(visibleMarkers(view, []), pos), undefined);
});

test('忽略同位置的新快照和提示文案，重画移动、选中、高亮、低血量、切换视口和清空', () => {
  const base = { view, points: visibleMarkers(view, [unit]), labels: [], marks: [], dim: false };
  const next = (changes: Partial<Marker>) => ({ ...base, points: visibleMarkers(view, [{ ...unit, ...changes }]) });
  assert.ok(sameDrawing(base, next({ healthPercent: 64 })));
  assert.ok(!sameDrawing(base, next({ position: { ...unit.position, x: 42 } })));
  assert.ok(!sameDrawing(base, next({ lowHealth: true })));
  assert.ok(!sameDrawing(base, { ...base, selected: new Set(['one']) }));
  assert.ok(!sameDrawing(base, { ...base, active: 'one' }));
  assert.ok(!sameDrawing(base, { ...base, dim: true }));
  assert.ok(!sameDrawing(base, { ...base, view: { ...view } }));
  assert.ok(!sameDrawing(base, { ...base, points: [] }));
});

test('静止的资源圈和 SDK 绘图不清屏，更新路径、注记或半径时重画', () => {
  const at = { x: 4, y: 3 };
  const marks: Parameters<typeof sameOverlays>[0] = [
    { color: 'red', shape: { type: 'circle', radius: 10, center: at } },
    { color: 'blue', shape: { type: 'path', points: [at, { x: 1, y: 1 }] } },
    { color: 'white', shape: { type: 'text', text: 'test', at } },
    { color: 'yellow', shape: { type: 'line', from: at, to: { x: 2, y: 2 } } },
  ];
  assert.ok(sameOverlays(marks, structuredClone(marks)));
  assert.ok(!sameOverlays(marks, []));
  for (const [i, mark] of marks.entries()) {
    const changed = marks.slice();
    const shape = mark.shape;
    switch (shape.type) {
      case 'circle':
        changed[i] = { ...mark, shape: { ...shape, radius: 12 } };
        break;
      case 'path':
        changed[i] = { ...mark, shape: { ...shape, points: [at, at] } };
        break;
      case 'line':
        changed[i] = { ...mark, shape: { ...shape, to: at } };
        break;
      case 'text':
        changed[i] = { ...mark, shape: { ...shape, text: 'changed' } };
        break;
    }
    assert.ok(!sameOverlays(marks, changed));
  }
});
