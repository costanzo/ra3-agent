import type { BattleGroup } from './battle-report';
import { drawMapMarker, prepareMapCanvas } from './map-canvas';
import { type overlays, paint, sameOverlays } from './map-diagnostics';
import type { Marker } from './map-objects';

export type Point = { x: number; y: number };
export type MapView = { width: number; height: number; project: (point: Point) => Point };
type Spot = Point & { marker: Marker };
const colors = { self: '#82bcff', ally: '#c7e48b', enemy: '#ff9479', remembered: '#ff9479' };

// Ordinary markers share eight fixed shapes. Rasterize them once per display scale.
const rows = { self: 0, ally: 1, enemy: 2, remembered: 3 };
let sheet: { image: HTMLCanvasElement; size: number; ratio: number } | undefined;

function markerSheet(ratio: number) {
  if (sheet?.ratio === ratio) return sheet;
  const size = 2 * Math.ceil(8 * ratio);
  const image = document.createElement('canvas');
  image.width = 2 * size;
  image.height = 4 * size;
  const ctx = image.getContext('2d')!;
  ctx.scale(ratio, ratio);
  for (const side of Object.keys(rows) as Marker['side'][]) {
    const y = ((rows[side] + 0.5) * size) / ratio;
    for (const building of [false, true]) {
      const x = ((building ? 1.5 : 0.5) * size) / ratio;
      drawMapMarker(ctx, x, y, { color: colors[side], building, remembered: side === 'remembered' });
    }
  }
  sheet = { image, size, ratio };
  return sheet;
}

export function visibleMarkers(view: MapView | undefined, markers: Marker[]) {
  const points: Spot[] = [];
  if (!view) return points;
  for (const marker of markers) {
    const { x, y } = view.project(marker.position);
    if (x >= 0 && y >= 0 && x <= view.width && y <= view.height) points.push({ x, y, marker });
  }
  return points;
}

// Hover, selection and orders must all hit the exact coordinates used for painting.
export function markerAt(points: Spot[], pointer: Point, filter?: 'member' | 'enemy') {
  let closest: Marker | undefined;
  let best = 12 ** 2;
  for (const { x, y, marker } of points) {
    if (filter === 'member' && !marker.memberId) continue;
    if (filter === 'enemy' && (marker.side !== 'enemy' || !marker.targetId)) continue;
    const distance = (x - pointer.x) ** 2 + (y - pointer.y) ** 2;
    if (distance > best || (distance === best && closest?.lowHealth && !marker.lowHealth)) continue;
    closest = marker;
    best = distance;
  }
  return closest;
}

export function placeGroups(view: MapView | undefined, objects: Spot[], groups: BattleGroup[]) {
  const labels: (Point & { origin: Point; group: BattleGroup; index: number })[] = [];
  if (!view) return labels;
  const ratio = window.devicePixelRatio || 1;
  for (const [index, group] of groups.entries()) {
    if (!group.position) continue;
    const origin = view.project(group.position);
    if (origin.x < 0 || origin.y < 0 || origin.x > view.width || origin.y > view.height) continue;
    const label = labelPosition(origin, labels, objects, view.width, view.height);
    if (!label) continue;
    labels.push({
      origin,
      group,
      index,
      x: Math.round(label.x * ratio) / ratio,
      y: Math.round(label.y * ratio) / ratio,
    });
  }
  return labels;
}

type Frame = {
  view: MapView;
  points: Spot[];
  labels: ReturnType<typeof placeGroups>;
  marks: ReturnType<typeof overlays>;
  active?: string;
  selected?: Set<string>;
  selectedGroup?: string;
  dim: boolean;
};

// A new sequence or a changed tooltip need not invalidate the bitmap.
export function sameDrawing(a: Frame, b: Frame) {
  if (
    a.view !== b.view ||
    a.dim !== b.dim ||
    a.active !== b.active ||
    a.selectedGroup !== b.selectedGroup ||
    !sameOverlays(a.marks, b.marks) ||
    a.points.length !== b.points.length ||
    a.labels.length !== b.labels.length
  )
    return false;
  for (let i = 0; i < a.points.length; i++) {
    const { x, y, marker: m } = a.points[i];
    const other = b.points[i],
      n = other.marker;
    if (
      x !== other.x ||
      y !== other.y ||
      m.id !== n.id ||
      m.kind !== n.kind ||
      m.side !== n.side ||
      m.lowHealth !== n.lowHealth ||
      !!(m.memberId && a.selected?.has(m.memberId)) !== !!(n.memberId && b.selected?.has(n.memberId))
    )
      return false;
  }
  return a.labels.every(({ x, y, group, origin }, i) => {
    const other = b.labels[i];
    return (
      group.id === other.group.id &&
      x === other.x &&
      y === other.y &&
      origin.x === other.origin.x &&
      origin.y === other.origin.y
    );
  });
}

export function paintLiveMap(canvas: HTMLCanvasElement, frame: Frame) {
  const {
    view: { width, height, project },
    labels,
    points,
    marks,
    selected,
    dim,
  } = frame;
  const ctx = prepareMapCanvas(canvas, width, height);
  if (!ctx) return;
  paint(ctx, width, height, marks, project);
  for (const { origin, x, y, group } of labels) {
    ctx.strokeStyle = frame.selectedGroup === group.id ? '#e7ffab' : '#d2f394a6';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(origin.x, origin.y);
    ctx.lineTo(x, y);
    ctx.stroke();
  }
  const { image, size } = markerSheet(window.devicePixelRatio || 1);
  const sx = canvas.width / width;
  const sy = canvas.height / height;
  // Keep the selected and endangered units legible in tight formations.
  for (const layer of [0, 1, 2]) {
    if (layer === 0) ctx.resetTransform();
    if (layer === 1) ctx.setTransform(sx, 0, 0, sy, 0, 0);
    for (const { x, y, marker } of points) {
      const manual = !!(marker.memberId && selected?.has(marker.memberId));
      const active = manual || marker.id === frame.active;
      if ((active ? 2 : marker.lowHealth ? 1 : 0) !== layer) continue;
      if (layer === 0) {
        const left = Math.round(x * sx) - size / 2;
        const top = Math.round(y * sy) - size / 2;
        const column = marker.kind === 'building' ? 1 : 0;
        ctx.drawImage(image, column * size, rows[marker.side] * size, size, size, left, top, size, size);
        continue;
      }
      drawMapMarker(ctx, x, y, {
        color: colors[marker.side],
        building: marker.kind === 'building',
        remembered: marker.side === 'remembered',
        lowHealth: marker.lowHealth,
        active,
        manual,
        dim,
      });
    }
  }
}

// Keep object markers at their exact coordinates. Offset only the numbered callouts.
function labelPosition(origin: Point, labels: Point[], objects: Point[], width: number, height: number) {
  for (let ring = 1; ring <= 4; ring++) {
    const radius = ring * 32;
    const steps = ring * 8;
    for (let i = 0; i < steps; i++) {
      const angle = (i * 2 * Math.PI) / steps;
      const x = origin.x + Math.sin(angle) * radius;
      const y = origin.y - Math.cos(angle) * radius;
      if (x < 20 || x > width - 20 || y < 20 || y > height - 20) continue;
      if ((y < 55 && (x < 165 || x > width - 120)) || (y > height - 50 && x < 175)) continue;
      if (labels.some(p => (x - p.x) ** 2 + (y - p.y) ** 2 < 34 ** 2)) continue;
      if (objects.some(p => (x - p.x) ** 2 + (y - p.y) ** 2 < 23 ** 2)) continue;
      return { x, y };
    }
  }
}
