import type { Point, Snapshot, Structure } from './index';

export type Drawing =
  | { type: 'circle'; center: Point; radius: number }
  | { type: 'line'; from: Point; to: Point }
  | { type: 'path'; points: readonly Point[] }
  | { type: 'text'; at: Point; text: string };

export interface Timing {
  kind: 'manager' | 'behavior';
  name: string;
  ms: number;
}

interface Diagnostics {
  timings: Timing[];
  drawings: Drawing[];
  manualPlacement?: { buildingId: string; kind: Structure };
}

// The installed SDK and bundled worker can be two copies. Scope the collector to one input.
const key = Symbol.for('ra3-agent.frameDiagnostics');
const collector = (input: Snapshot) => (input as Snapshot & { [key]?: Diagnostics })[key];

export function collect(input: Snapshot): Diagnostics {
  const data: Diagnostics = { timings: [], drawings: [] };
  Object.defineProperty(input, key, { value: data });
  return data;
}

/** Request a per-frame handoff. No game action is issued by this signal. */
export function waitForPlacement(input: Snapshot, buildingId: string, kind: Structure) {
  const data = collector(input);
  if (data) data.manualPlacement ??= { buildingId, kind };
}

export function draw(input: Snapshot, shape: Drawing) {
  const data = collector(input);
  if (!data || data.drawings.length >= 64) return;
  const point = (p: Point) => p && [p.x, p.y].every(v => Number.isFinite(v) && Math.abs(v) <= 100000);
  const copy = ({ x, y }: Point) => ({ x, y });
  switch (shape.type) {
    case 'circle':
      if (point(shape.center) && shape.radius > 0 && shape.radius <= 100000)
        data.drawings.push({ type: 'circle', center: copy(shape.center), radius: shape.radius });
      break;
    case 'line':
      if (point(shape.from) && point(shape.to))
        data.drawings.push({ type: 'line', from: copy(shape.from), to: copy(shape.to) });
      break;
    case 'path':
      if (shape.points.length >= 2 && shape.points.length <= 128 && shape.points.every(point))
        data.drawings.push({ type: 'path', points: shape.points.map(copy) });
      break;
    case 'text':
      if (point(shape.at))
        data.drawings.push({ type: 'text', at: copy(shape.at), text: String(shape.text).slice(0, 80) });
  }
}

export function measure<T>(input: Snapshot, name: string, run: () => T): T {
  const data = collector(input);
  if (!data || data.timings.length >= 128) return run();
  const start = performance.now();
  const finish = () => data.timings.push({ kind: 'behavior', name: name.slice(0, 100), ms: performance.now() - start });
  const result = run();
  if (result instanceof Promise) return result.finally(finish) as T;
  finish();
  return result;
}
