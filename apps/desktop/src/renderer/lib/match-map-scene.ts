import { mapToWorld, worldToMap, type MapBounds, type Terrain } from '../../../../../framework/sdk/src/terrain';
import { mapBackdrop } from './map-backdrop';

type Point = { x: number; y: number };

export function pickMapPoint(bounds: MapBounds, x: number, y: number) {
  if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return;
  return mapToWorld(bounds, { x, y });
}

// Geometry is always in CSS pixels. Only the final raster uses the display DPR.
export class MapCamera {
  private zoom = 1;
  private center = { x: 0.5, y: 0.5 };
  private width = 1;
  private height = 1;
  private rect = { left: 0, top: 0, width: 1, height: 1 };

  constructor(private readonly bounds: MapBounds) {
    this.layout();
  }

  private layout() {
    const fit = Math.min(this.width / this.bounds.width, this.height / this.bounds.height) / 1.1;
    const width = this.bounds.width * fit * this.zoom;
    const height = this.bounds.height * fit * this.zoom;
    this.rect = {
      width,
      height,
      left: this.width / 2 - this.center.x * width,
      top: this.height / 2 - this.center.y * height,
    };
  }

  get frame() {
    return this.rect;
  }

  resize(width: number, height: number) {
    if (!width || !height) return;
    this.width = width;
    this.height = height;
    this.layout();
  }

  reset() {
    this.zoom = 1;
    this.center = { x: 0.5, y: 0.5 };
    this.layout();
  }

  pan(dx: number, dy: number) {
    this.center.x -= dx / this.rect.width;
    this.center.y -= dy / this.rect.height;
    this.layout();
  }

  zoomAt(x: number, y: number, factor: number) {
    const next = Math.min(14, Math.max(0.6, this.zoom * factor));
    if (next === this.zoom) return false;
    const shift = 1 - this.zoom / next;
    this.center.x += (shift * (x - this.width / 2)) / this.rect.width;
    this.center.y += (shift * (y - this.height / 2)) / this.rect.height;
    this.zoom = next;
    this.layout();
    return true;
  }

  project(point: Point) {
    const { left, top, width, height } = this.rect;
    const p = worldToMap(this.bounds, point);
    return { x: (left + p.x * width) / this.width, y: (top + p.y * height) / this.height };
  }

  pick(x: number, y: number) {
    if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return;
    const { left, top, width, height } = this.rect;
    // Absorb rounding at the map edges after a project/pick round trip.
    const edge = (t: number) => (Math.abs(t) < 1e-12 ? 0 : Math.abs(t - 1) < 1e-12 ? 1 : t);
    return pickMapPoint(this.bounds, edge((x * this.width - left) / width), edge((y * this.height - top) / height));
  }
}

function attachControls(el: HTMLElement, camera: MapCamera, redraw: () => void, signal: AbortSignal) {
  const pointers = new Map<number, Point>();
  const touchAction = el.style.touchAction;
  el.style.touchAction = 'none';
  signal.addEventListener('abort', () => {
    el.style.touchAction = touchAction;
  });
  el.addEventListener('contextmenu', event => event.preventDefault(), { signal });
  el.addEventListener(
    'pointerdown',
    event => {
      if ((event.button !== 0 && event.button !== 2) || pointers.size >= 2) return;
      if (event.target instanceof Element && event.target.closest('button, input, label')) return;
      el.setPointerCapture(event.pointerId);
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    },
    { signal },
  );
  const release = (event: PointerEvent) => pointers.delete(event.pointerId);
  el.addEventListener('pointerup', release, { signal });
  el.addEventListener('pointercancel', release, { signal });
  el.addEventListener('lostpointercapture', release, { signal });
  el.addEventListener(
    'pointermove',
    event => {
      const old = pointers.get(event.pointerId);
      if (!old) return;
      const { clientX: x, clientY: y } = event;
      if (old.x === x && old.y === y) return;
      if (pointers.size === 2) {
        const other = [...pointers.values()].find(point => point !== old)!;
        const before = Math.hypot(old.x - other.x, old.y - other.y);
        const after = Math.hypot(x - other.x, y - other.y);
        if (before && after) {
          const rect = el.getBoundingClientRect();
          camera.zoomAt((old.x + other.x) / 2 - rect.left, (old.y + other.y) / 2 - rect.top, after / before);
        }
      }
      camera.pan((x - old.x) / pointers.size, (y - old.y) / pointers.size);
      pointers.set(event.pointerId, { x, y });
      redraw();
    },
    { signal },
  );
  el.addEventListener(
    'wheel',
    event => {
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
      const factor = Math.exp(-event.deltaY * unit * (event.ctrlKey ? 0.01 : 0.002));
      if (camera.zoomAt(event.clientX - rect.left, event.clientY - rect.top, factor)) redraw();
    },
    { passive: false, signal },
  );
}

export function createMapScene(
  stage: HTMLElement,
  bounds: MapBounds,
  terrain: Terrain | undefined,
  preview: ArrayBuffer | null | undefined,
  onCameraChange: () => void,
  controlsElement?: HTMLElement,
  showOres = false,
) {
  const camera = new MapCamera(bounds);
  const tile = mapBackdrop(terrain, preview);
  const ores = showOres ? terrain?.landmarks?.oreNodes : undefined;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Canvas 2D unavailable');
  canvas.style.width = canvas.style.height = '100%';
  stage.appendChild(canvas);

  let viewWidth = 0,
    viewHeight = 0;
  const draw = () => {
    const { left, top, width, height } = camera.frame;
    ctx.fillStyle = '#1d302f';
    ctx.fillRect(0, 0, viewWidth, viewHeight);
    if (tile) ctx.drawImage(tile, left, top, width, height);
    else {
      ctx.fillStyle = '#354539';
      ctx.fillRect(left, top, width, height);
    }
    ctx.strokeStyle = '#62786a';
    ctx.strokeRect(left, top, width, height);
    if (ores?.length) {
      ctx.beginPath();
      for (const ore of ores) {
        const at = camera.project(ore);
        const x = at.x * viewWidth,
          y = at.y * viewHeight;
        ctx.moveTo(x, y - 3);
        ctx.lineTo(x + 3, y);
        ctx.lineTo(x, y + 3);
        ctx.lineTo(x - 3, y);
        ctx.closePath();
      }
      ctx.fillStyle = '#ffc56b';
      ctx.strokeStyle = '#372f1c';
      ctx.fill();
      ctx.stroke();
    }
    onCameraChange();
  };

  let pending = 0;
  const redraw = () => {
    if (pending || document.hidden) return;
    pending = requestAnimationFrame(() => {
      pending = 0;
      draw();
    });
  };
  const resize = () => {
    const width = stage.clientWidth,
      height = stage.clientHeight;
    if (!width || !height || document.hidden) return;
    const ratio = window.devicePixelRatio || 1;
    const w = Math.round(width * ratio),
      h = Math.round(height * ratio);
    if (viewWidth === width && viewHeight === height && canvas.width === w && canvas.height === h) return;
    viewWidth = width;
    viewHeight = height;
    camera.resize(width, height);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    ctx.setTransform(w / width, 0, 0, h / height, 0, 0);
    redraw();
  };

  const events = new AbortController();
  const { signal } = events;
  const observer = new ResizeObserver(resize);
  observer.observe(stage, { box: 'device-pixel-content-box' });
  document.addEventListener(
    'visibilitychange',
    () => {
      if (!document.hidden) {
        resize();
        redraw();
      }
    },
    { signal },
  );
  window.addEventListener('resize', resize, { signal });
  attachControls(controlsElement ?? canvas, camera, redraw, signal);
  resize();

  return {
    reset() {
      camera.reset();
      redraw();
    },
    project: (point: Point) => camera.project(point),
    pick: (x: number, y: number) => camera.pick(x, y),
    dispose() {
      observer.disconnect();
      events.abort();
      cancelAnimationFrame(pending);
      canvas.remove();
    },
  };
}
