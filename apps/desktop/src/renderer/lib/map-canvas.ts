import { useEffect, useState } from 'react';

// Coordinates and hit radii stay in CSS pixels, even on fractional Windows scaling.
export function prepareMapCanvas(canvas: HTMLCanvasElement, width: number, height: number) {
  if (!width || !height) return null;
  const ratio = window.devicePixelRatio || 1;
  const w = Math.round(width * ratio);
  const h = Math.round(height * ratio);
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(w / width, 0, 0, h / height, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return ctx;
}

// One timer for all visible rings. No animation frames while paused or hidden.
export function useMapPulse(active: boolean) {
  const [dim, setDim] = useState(false);
  useEffect(() => {
    if (!active) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let timer: number | undefined;
    function update() {
      window.clearInterval(timer);
      setDim(false);
      if (!document.hidden && !reduced.matches) timer = window.setInterval(() => setDim(value => !value), 400);
    }
    update();
    reduced.addEventListener('change', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(timer);
      reduced.removeEventListener('change', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, [active]);
  return active && dim;
}

type MarkerStyle = {
  color: string;
  building: boolean;
  hp?: number | null;
  lowHealth?: boolean;
  dim?: boolean;
  active?: boolean;
  manual?: boolean;
  remembered?: boolean;
  replay?: boolean;
};

export function drawMapMarker(ctx: CanvasRenderingContext2D, x: number, y: number, style: MarkerStyle) {
  const { color, building, hp, lowHealth, dim, active, manual, remembered, replay } = style;
  const size = building ? 5 : 4;
  ctx.beginPath();
  if (replay && hp === 0) {
    ctx.moveTo(x - 4, y - 4);
    ctx.lineTo(x + 4, y + 4);
    ctx.moveTo(x - 4, y + 4);
    ctx.lineTo(x + 4, y - 4);
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = color;
    ctx.stroke();
    return;
  }
  if (building) ctx.rect(x - size, y - size, 2 * size, 2 * size);
  else ctx.arc(x, y, size, 0, 2 * Math.PI);
  if (!replay || active) {
    ctx.strokeStyle = active ? '#fff' : '#e0e8d9';
    ctx.lineWidth = active ? 4 : 3;
    ctx.stroke();
  }
  ctx.fillStyle = remembered ? '#152318aa' : color;
  ctx.fill();
  ctx.lineWidth = remembered ? 2 : 1.2;
  ctx.strokeStyle = remembered ? color : '#152318';
  ctx.stroke();
  if (manual) {
    ctx.beginPath();
    ctx.arc(x, y, size + 4, 0, 2 * Math.PI);
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#e7ffab';
    ctx.stroke();
  }
  if (lowHealth) {
    ctx.beginPath();
    ctx.arc(x, y, manual ? 12 : 8, 0, 2 * Math.PI);
    ctx.globalAlpha = dim ? 0.35 : 1;
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#372a0c';
    ctx.stroke();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#ffda54';
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  if (replay && building && hp != null && hp > 0 && hp < 100) {
    ctx.fillStyle = '#152318';
    ctx.fillRect(x - 6, y - size - 5, 12, 3);
    ctx.fillStyle = hp < 35 ? '#ff975f' : '#d1ed91';
    ctx.fillRect(x - 6, y - size - 4.5, (12 * hp) / 100, 2);
  }
}
