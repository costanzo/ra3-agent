import { locale, translatedLabels, tr } from '../../i18n';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Crosshair, Map as MapIcon, RotateCcw } from 'lucide-react';
import type { ReplayFrame } from '@runtime/bot/replay';
import { createMapScene } from '@/lib/match-map-scene';
import { drawMapMarker, prepareMapCanvas, useMapPulse } from '@/lib/map-canvas';
import { nearestMarker, orderPoints, replayAction, replayName } from '@/lib/replay-timeline';
import type { ReplayBattle, ReplaySample } from '../../replay-battle';
import { MapName } from './map-name';

const colors = { local: '#82bcff', ally: '#c7e48b', enemy: '#ff9479', neutral: '#dcc797' };
const sides = translatedLabels({
  local: 'common.you',
  ally: 'common.ally',
  enemy: 'common.visibleEnemy',
  neutral: 'replay.neutral',
});

type Point = { x: number; y: number };
type View = { width: number; height: number; project: (point: Point) => Point };
type Anchor = Point & { label?: { name: string; info: string; color: string } };

function drawOrder(ctx: CanvasRenderingContext2D, from: Point | undefined, to: Point | undefined, attack: boolean) {
  const color = attack ? '#ff9479' : '#dafb93';
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  if (from) {
    ctx.beginPath();
    ctx.arc(from.x, from.y, 10, 0, 2 * Math.PI);
    ctx.stroke();
  }
  if (from && to) {
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.strokeStyle = 'rgb(21 32 25 / 70%)';
    ctx.lineWidth = 3.5;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    if (!attack) ctx.setLineDash([6, 4]);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  if (to) {
    ctx.translate(to.x, to.y);
    ctx.beginPath();
    ctx.arc(0, 0, 8, 0, 2 * Math.PI);
    ctx.strokeStyle = '#152019';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.beginPath();
    for (const sign of [-1, 1]) {
      ctx.moveTo(0, 13 * sign);
      ctx.lineTo(0, 6 * sign);
      ctx.moveTo(13 * sign, 0);
      ctx.lineTo(6 * sign, 0);
    }
    ctx.stroke();
  }
  ctx.restore();
}

export function ReplayMap({
  battle,
  sample,
  frame,
  playing,
}: {
  battle: ReplayBattle;
  sample: ReplaySample;
  frame: ReplayFrame;
  playing: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const scene = useRef<ReturnType<typeof createMapScene>>(null);
  const [view, setView] = useState<View>();
  const pointer = useRef<Point>(undefined);
  const [anchor, setAnchor] = useState<Anchor>();
  const { bounds, terrain } = battle;
  useLayoutEffect(() => {
    const stage = container.current!;
    const update = () => {
      const camera = scene.current;
      if (!camera) return;
      const width = stage.clientWidth,
        height = stage.clientHeight;
      const project = (p: Point) => {
        const at = camera.project(p);
        return { x: at.x * width, y: at.y * height };
      };
      setView({ width, height, project });
    };
    scene.current = createMapScene(stage, bounds, terrain, undefined, update, viewport.current!, true);
    return () => {
      scene.current?.dispose();
      scene.current = null;
    };
  }, [bounds, terrain]);
  const selected = frame.recordedCandidates?.find(row => row.selected);
  const order = useMemo(() => selected && orderPoints(battle, sample, selected.action), [battle, sample, selected]);
  const attack = selected?.action.type === 'attack';
  const language = locale();
  const labels = useMemo(() => {
    const side = { ...sides };
    const health = tr('replay.health');
    return sample.positions.map(([key, x, y, hp, lowHealth]) => {
      const obj = battle.objects[key];
      const name = replayName(obj.type) || (obj.building ? tr('common.buildings') : tr('common.unitsLabel'));
      const info = side[obj.side] + (hp === null ? '' : ' ' + health + ' ' + hp + '%');
      const label = { name, info, color: colors[obj.side] };
      return { x, y, obj, hp, lowHealth, label };
    });
  }, [battle, sample, language]);
  const mines = useMemo(() => view && terrain?.landmarks?.oreNodes.map(view.project), [terrain, view]);
  const description = useMemo(() => {
    const parts = labels.map(({ label, obj }) => [label.name, obj.id, label.info].filter(Boolean).join(' · '));
    if (mines?.length) parts.push(tr('replay.oreNode') + ' × ' + mines.length);
    return parts.join('\n');
  }, [labels, mines?.length]);
  const screen = useMemo(() => {
    if (!view) return;
    const { project, width, height } = view;
    const markers = labels.map(marker => ({ ...marker, ...project(marker) }));
    // Hover and paint use the same stable order for overlapping low-health units.
    markers.sort((a, b) => Number(!!a.lowHealth) - Number(!!b.lowHealth));
    const alert = markers.some(p => p.lowHealth && p.x >= 0 && p.x <= width && p.y >= 0 && p.y <= height);
    const hit = (p?: Point) => nearestMarker(markers, p, 10) ?? (mines && nearestMarker(mines, p, 7));
    return { markers, alert, hit, from: order?.from && project(order.from), to: order?.to && project(order.to) };
  }, [labels, order, mines, view]);
  const dim = useMapPulse(playing && !!screen?.alert);
  function inspect(p?: Point) {
    pointer.current = p;
    setAnchor(screen?.hit(p));
  }
  const clearPointer = () => inspect();
  useLayoutEffect(() => {
    if (!screen || !view || !overlay.current || document.hidden) return;
    // A unit can move under or away from a stationary pointer during playback.
    const active = screen.hit(pointer.current);
    if (active !== anchor) {
      setAnchor(active);
      return;
    }
    const { width, height } = view;
    const ctx = prepareMapCanvas(overlay.current, width, height);
    if (!ctx) return;
    for (const marker of screen.markers) {
      if (marker.x < -12 || marker.x > width + 12 || marker.y < -12 || marker.y > height + 12) continue;
      drawMapMarker(ctx, marker.x, marker.y, {
        color: marker.label.color,
        building: marker.obj.building,
        hp: marker.hp,
        lowHealth: marker.lowHealth,
        active: marker === active,
        replay: true,
        dim,
      });
    }
    drawOrder(ctx, screen.from, screen.to, attack);
  }, [screen, view, anchor, dim, attack]);
  const map = terrain?.name === 'offline' ? tr('replay.simulatedMap') : (terrain?.name ?? tr('common.coordinateView'));
  function caption() {
    if (!selected)
      return (
        frame.discarded ??
        (frame.recordedCandidates
          ? tr('replay.noOrderSelectedForThisFrame')
          : tr('replay.noDecisionRecordedForThisFrame'))
      );
    const action = selected.action;
    const actor = order?.from && replayName(order.from.object.type);
    const prefix = actor ? actor + ' ' : '';
    if (action.type === 'attack' && order?.target) {
      return (
        prefix +
        action.unitId +
        ' ' +
        tr('common.attack') +
        ' ' +
        replayName(order.target.object.type) +
        ' ' +
        action.targetId
      );
    }
    return prefix + replayAction(action);
  }
  const command = caption();
  return (
    <section className="review-field" aria-label={tr('replay.battleMap')}>
      <div className="review-map">
        <div
          ref={viewport}
          className="replay-viewport"
          data-hovered={!!anchor}
          onPointerMove={event => {
            if (event.buttons || event.pointerType === 'touch') return;
            const rect = event.currentTarget.getBoundingClientRect();
            inspect({ x: event.clientX - rect.left, y: event.clientY - rect.top });
          }}
          onPointerDown={clearPointer}
          onPointerLeave={clearPointer}
          onPointerCancel={clearPointer}
        >
          <div ref={container} className="replay-surface" />
          <canvas
            ref={overlay}
            className="replay-overlay"
            role="img"
            aria-label={tr('replay.observedUnitsBuildingsAndOrderTargets')}
            aria-description={description}
          />
        </div>
        {view && anchor && (
          <div
            className="review-tooltip"
            role="tooltip"
            style={{
              ...(anchor.x < view.width / 2 ? { left: anchor.x + 14 } : { right: view.width - anchor.x + 14 }),
              ...(anchor.y < 88 ? { top: anchor.y + 12 } : { bottom: view.height - anchor.y + 12 }),
            }}
          >
            <strong>{anchor.label?.name ?? tr('replay.oreNode')}</strong>
            {anchor.label && <span style={{ color: anchor.label.color }}>{anchor.label.info}</span>}
          </div>
        )}
        <div className="review-map-title">
          <MapIcon size={15} />
          <MapName value={map} />
        </div>
        <button
          type="button"
          className="review-reset"
          aria-label={tr('replay.resetMapView')}
          title={tr('replay.resetMapView')}
          onClick={() => scene.current?.reset()}
        >
          <RotateCcw size={15} />
        </button>
        <div className="review-legend">
          {(['local', 'enemy', 'ally', 'neutral'] as const).map(
            side =>
              (side === 'local' ||
                side === 'enemy' ||
                sample.positions.some(([id]) => battle.objects[id].side === side)) && (
                <span key={side}>
                  <i style={{ background: colors[side] }} />
                  {sides[side]}
                </span>
              ),
          )}
        </div>
      </div>
      <div className="review-order" data-active={!!selected}>
        <Crosshair size={16} />
        <strong>{sample.mode === 'observe' ? tr('replay.observe') : tr('replay.decision')}</strong>
        <span title={command}>{command}</span>
        {selected && <small title={selected.action.task?.source}>{selected.reason}</small>}
      </div>
    </section>
  );
}
