import { translatedLabels, tr } from '../../i18n';
import { useLayoutEffect, useRef, useState } from 'react';
import { Crosshair, Map as MapIcon, RotateCcw } from 'lucide-react';
import type { ReplayFrame } from '@runtime/bot/replay';
import { createMapScene } from '@/lib/match-map-scene';
import { nearestMarker, orderPoints, replayAction, replayName } from '@/lib/replay-timeline';
import type { ReplayBattle, ReplaySample } from '../../replay-battle';
import { worldToMap } from '../../../../../framework/sdk/src/terrain';
import { MapName } from './map-name';

const colors = { local: '#82bcff', ally: '#c7e48b', enemy: '#ff9479', neutral: '#dcc797' };
const sides = translatedLabels({
  local: 'common.you',
  ally: 'common.ally',
  enemy: 'common.visibleEnemy',
  neutral: 'replay.neutral',
});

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
  const scene = useRef<ReturnType<typeof createMapScene>>(null);
  const [size, setSize] = useState({ width: 1, height: 1 });
  const [flat, setFlat] = useState(false);
  const [pointer, setPointer] = useState<{ x: number; y: number }>();
  const clearPointer = () => setPointer(undefined);
  const { bounds, terrain } = battle;
  useLayoutEffect(() => {
    const stage = container.current!;
    const update = () => setSize({ width: stage.clientWidth, height: stage.clientHeight });
    try {
      // Keep pan, zoom and marker inspection on the same viewport.
      scene.current = createMapScene(stage, bounds, terrain, undefined, update, viewport.current!);
      return () => {
        scene.current?.dispose();
        scene.current = null;
      };
    } catch {
      // Even without WebGL the recorded world coordinates remain usable.
      setFlat(true);
      const observer = new ResizeObserver(update);
      observer.observe(stage);
      update();
      return () => observer.disconnect();
    }
  }, [battle]);
  const { width, height } = size;
  const scale = Math.min(width / bounds.width, height / bounds.height) / 1.1;
  function project(p: { x: number; y: number }) {
    const at = scene.current?.project({ ...p, z: 0 });
    if (at) return { x: at.x * width, y: at.y * height };
    const pt = worldToMap(bounds, p);
    return { x: width / 2 + (pt.x - 0.5) * scale * bounds.width, y: height / 2 + (pt.y - 0.5) * scale * bounds.height };
  }
  const markers = sample.positions.map(([key, x, y, hp, lowHealth]) => {
    const obj = battle.objects[key];
    const name = replayName(obj.type) || (obj.building ? tr('common.buildings') : tr('common.unitsLabel'));
    const info = sides[obj.side] + (hp === null ? '' : ' ' + tr('replay.health') + ' ' + hp + '%');
    return { ...project({ x, y }), key, obj, hp, lowHealth, name, info };
  });
  // Paint endangered units above overlapping buildings and troops, as on the live map.
  markers.sort((a, b) => Number(!!a.lowHealth) - Number(!!b.lowHealth));
  const mines = terrain?.landmarks?.oreNodes.map(project) ?? [];
  const hovered = nearestMarker(markers, pointer, 10);
  const anchor = hovered ?? nearestMarker(mines, pointer, 7);
  const selected = frame.recordedCandidates?.find(row => row.selected);
  const order = selected && orderPoints(battle, sample, selected.action);
  const from = order?.from && project(order.from);
  const to = order?.to && project(order.to);
  const attack = selected?.action.type === 'attack';
  const color = attack ? '#ff9479' : '#dafb93';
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
            setPointer({ x: event.clientX - rect.left, y: event.clientY - rect.top });
          }}
          onPointerDown={clearPointer}
          onPointerLeave={clearPointer}
          onPointerCancel={clearPointer}
        >
          <div ref={container} className="replay-surface" />
          <svg
            className="replay-overlay"
            data-playing={playing}
            aria-label={tr('replay.observedUnitsBuildingsAndOrderTargets')}
            width="100%"
            height="100%"
          >
            {flat && (
              <rect
                x={(width - bounds.width * scale) / 2}
                y={(height - bounds.height * scale) / 2}
                width={bounds.width * scale}
                height={bounds.height * scale}
                fill="#354539"
                stroke="#6e8976"
              />
            )}
            {mines.map(({ x, y }, i) => (
              <path
                key={i}
                aria-label={tr('replay.oreNode')}
                d={`M${x} ${y - 3}l3 3 -3 3 -3 -3Z`}
                fill="#ffc56b"
                stroke="#372f1c"
              />
            ))}
            {markers.map(({ key, x, y, obj, hp, lowHealth, name, info }) => {
              const size = obj.building ? 5.5 : 3.8;
              return (
                <g
                  key={key}
                  transform={`translate(${x} ${y})`}
                  className="review-marker"
                  role="img"
                  aria-label={[name, obj.id, info].filter(Boolean).join(' · ')}
                  fill={colors[obj.side]}
                  stroke={hovered?.key === key ? '#fff' : '#101d1a'}
                  strokeWidth="1.2"
                >
                  {hp === 0 ? (
                    <path d="M-4 -4L4 4M4 -4L-4 4" stroke={colors[obj.side]} strokeWidth={2.4} />
                  ) : obj.building ? (
                    <rect x={-size} y={-size} width={size * 2} height={size * 2} rx={1.5} />
                  ) : (
                    <circle r={size} />
                  )}
                  {lowHealth && (
                    <g className="map-health-ring" fill="none" aria-hidden="true">
                      <circle r="7.5" stroke="var(--map-alert-edge)" strokeWidth="4" />
                      <circle r="7.5" stroke="var(--map-alert)" strokeWidth="2" />
                    </g>
                  )}
                  {obj.building && hp !== null && hp > 0 && hp < 100 && (
                    <>
                      <path d={`M-6 ${-size - 3}h12`} strokeWidth="3" />
                      <path
                        d={`M-6 ${-size - 3}h${(12 * hp) / 100}`}
                        stroke={hp < 35 ? '#ff975f' : '#d1ed91'}
                        strokeWidth="2"
                      />
                    </>
                  )}
                </g>
              );
            })}
            {selected && (
              <g fill="none" stroke={color} strokeWidth="2" className="review-target">
                {from && <circle cx={from.x} cy={from.y} r="10" />}
                {from && to && (
                  <>
                    <line x1={from.x} x2={to.x} y1={from.y} y2={to.y} stroke="#152019" strokeWidth="3.5" opacity=".7" />
                    <line x1={from.x} x2={to.x} y1={from.y} y2={to.y} strokeDasharray={attack ? undefined : '6 4'} />
                  </>
                )}
                {to && (
                  <g transform={`translate(${to.x} ${to.y})`}>
                    <circle r="8" stroke="#152019" strokeWidth="4" />
                    <circle r="8" />
                    <path d="M0 -13v7M0 13v-7M-13 0h7M13 0h-7" />
                  </g>
                )}
              </g>
            )}
          </svg>
        </div>
        {anchor && (
          <div
            className="review-tooltip"
            role="tooltip"
            style={{
              ...(anchor.x < width / 2 ? { left: anchor.x + 14 } : { right: width - anchor.x + 14 }),
              ...(anchor.y < 88 ? { top: anchor.y + 12 } : { bottom: height - anchor.y + 12 }),
            }}
          >
            <strong>{hovered?.name ?? tr('replay.oreNode')}</strong>
            {hovered && <span style={{ color: colors[hovered.obj.side] }}>{hovered.info}</span>}
          </div>
        )}
        <div className="review-map-title">
          <MapIcon size={15} />
          <MapName value={map} />
          {flat && terrain && ' ' + tr('replay.coordinateView')}
        </div>
        {!flat && (
          <button
            type="button"
            className="review-reset"
            aria-label={tr('replay.resetMapView')}
            title={tr('replay.resetMapView')}
            onClick={() => scene.current?.reset()}
          >
            <RotateCcw size={15} />
          </button>
        )}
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
