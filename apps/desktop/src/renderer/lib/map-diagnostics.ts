import { gameObject } from '../../../../../framework/sdk/src/catalog';
import { translatedLabels } from '../../i18n';
import type { Arbitration } from '@runtime/bot/scheduler';
import type { Drawing, Point } from '../../../../../framework/sdk/src';
import type { DesktopMatchMap, Snapshot } from '../../feed';

export const layerNames = translatedLabels({
  resources: 'map.resources',
  threats: 'map.visibleThreats',
  tasks: 'map.tasks',
  sdk: 'map.sdkOverlay',
});
export type Layers = Record<keyof typeof layerNames, boolean>;
type Mark = { shape: Drawing; color: string; callout?: boolean };

export function overlays(snapshot: Snapshot, map: DesktopMatchMap | undefined, layers: Layers, trace?: Arbitration) {
  const marks: Mark[] = [];
  if (snapshot.freshness !== 'fresh') return marks;
  function ring(center: Point, radius: number, color: string) {
    marks.push({ shape: { type: 'circle', center, radius }, color });
  }
  if (layers.resources) {
    for (const node of map?.terrain.landmarks?.oreNodes ?? []) ring(node, 60, '#f0c28a');
    for (const b of snapshot.buildings ?? []) {
      const type = gameObject(b.typeId);
      // Unrecognized builds may expose only the original bridge name.
      const refinery = type ? type.template.endsWith('Refinery') : b.name.includes('精炼厂');
      if (refinery && b.position) ring(b.position, 80, '#f0c28a');
    }
  }
  if (layers.threats) {
    for (const player of snapshot.enemies ?? []) {
      for (const enemy of [...player.units, ...(player.buildings ?? [])]) {
        if (enemy.localVisibility === 'visible' && enemy.position) ring(enemy.position, 85, '#ff9479');
      }
    }
  }
  if (!trace || trace.matchId !== snapshot.matchId || trace.sequence > snapshot.sequence) return marks;
  if (layers.tasks) {
    for (const { action, selected } of trace.candidates) {
      if ('protocolId' in action) continue;
      const at =
        'unitId' in action
          ? snapshot.units.find(u => (u.control?.instanceId ?? u.nativeId?.toString()) === action.unitId)?.position
          : 'position' in action
            ? action.position
            : snapshot.buildings?.find(b => b.instanceId === action.buildingId)?.position;
      if (!at) continue;
      const color = selected ? '#c7e48b' : '#ecede4';
      ring(at, selected ? 55 : 35, color);
      if (selected)
        marks.push({ shape: { type: 'text', at, text: action.task?.id ?? action.type }, color, callout: true });
    }
  }
  if (layers.sdk) for (const shape of trace.drawings ?? []) marks.push({ shape, color: '#82bcff' });
  return marks;
}

export function paint(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  marks: Mark[],
  project: (pt: Point) => Point,
) {
  const ratio = window.devicePixelRatio || 1;
  const w = Math.round(width * ratio),
    h = Math.round(height * ratio);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.font = '600 12px system-ui';
  ctx.lineJoin = 'round';
  for (const { shape, color, callout } of marks) {
    if (shape.type === 'text') {
      const { x, y } = project(shape.at);
      const tx = Math.max(6, Math.min(width - ctx.measureText(shape.text).width - 6, x + (callout ? 36 : 9)));
      const ty = Math.max(14, Math.min(height - 6, y + (callout ? (y > 64 ? -48 : 48) : -10)));
      if (callout) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(tx, ty + 3);
        ctx.stroke();
      }
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#111410';
      ctx.strokeText(shape.text, tx, ty);
      ctx.fillStyle = color;
      ctx.fillText(shape.text, tx, ty);
      continue;
    }
    const points =
      shape.type === 'path'
        ? shape.points
        : shape.type === 'line'
          ? [shape.from, shape.to]
          : Array.from({ length: 49 }, (_, i) => ({
              x: shape.center.x + Math.cos((i * Math.PI) / 24) * shape.radius,
              y: shape.center.y + Math.sin((i * Math.PI) / 24) * shape.radius,
            }));
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = color;
    ctx.beginPath();
    points.forEach((p, i) => {
      const { x, y } = project(p);
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    });
    ctx.stroke();
  }
}
