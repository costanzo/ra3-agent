import { gameName } from '../../i18n/game';
import { translatedLabels, tr, numberFormat, timeFormat } from '../../i18n';
import { layerNames, overlays, paint, type Layers } from '@/lib/map-diagnostics';
import type { Arbitration } from '@runtime/bot/scheduler';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MapObjects, Marker } from '@/lib/map-objects';
import { Card } from '@/components/ui/card';
import { createMapScene, decodeMapPreview, pickMapPoint } from '@/lib/match-map-scene';
import {
  elevationAt,
  mapBounds,
  validTerrain,
  worldToMap,
  type MapBounds,
} from '../../../../../framework/sdk/src/terrain';
import type { CameraFailure, DesktopMatchMap, Snapshot } from '../../feed';
import type { BattleGroup } from '@/lib/battle-report';
import { inBox } from '@/lib/control-groups';
import type { GroupPicker } from './control-groups';
import { MapName } from './map-name';
import { Maximize2 } from 'lucide-react';

const sides = translatedLabels({
  self: 'common.you',
  ally: 'common.ally',
  enemy: 'common.visibleEnemy',
  remembered: 'map.lastSeenStructures',
});
const coordinates = numberFormat({ useGrouping: false, maximumFractionDigits: 0 });
const counts = numberFormat();
const observedTime = timeFormat({ timeStyle: 'medium', hour12: false });

function fallbackBounds(markers: Marker[]): MapBounds {
  let left = 0;
  let bottom = 0;
  let right = 1000;
  let top = 1000;
  for (const {
    position: { x, y },
  } of markers) {
    left = Math.min(left, Math.floor((x - 200) / 400) * 400);
    bottom = Math.min(bottom, Math.floor((y - 200) / 400) * 400);
    right = Math.max(right, Math.ceil((x + 200) / 400) * 400);
    top = Math.max(top, Math.ceil((y + 200) / 400) * 400);
  }
  return { x: left, y: bottom, width: right - left, height: top - bottom };
}

function describe({ side, owner, position: { x, y, z }, lastSeenAt, healthPercent }: Marker): string {
  const position = [x, y, z].map(value => coordinates.format(value)).join(' / ');
  if (lastSeenAt) {
    const seen = Date.parse(lastSeenAt);
    if (Number.isFinite(seen)) return tr('map.enemyLastSeen') + ' ' + observedTime.format(seen) + ' · ' + position;
  }
  const affiliation = side === 'ally' ? tr('map.allyPlayer', { owner }) : sides[side];
  const health = healthPercent === undefined ? '' : ' · ' + tr('field.health') + ' ' + healthPercent + '%';
  return affiliation + health + ' · ' + position;
}

type GroupOverlay = {
  groups: BattleGroup[];
  picker?: GroupPicker;
  selectedGroup?: string;
  selectGroup: (id: string) => void;
  expandRef: React.Ref<HTMLButtonElement>;
};

type Point = { x: number; y: number };

function cameraError(reason: CameraFailure) {
  switch (reason) {
    case 'unsupported_source':
      return tr('map.cameraUnavailableInThisMode');
    case 'command_unsupported_match':
      return tr('map.cameraUnavailableForThisMatch');
    case 'input_busy':
      return tr('map.gameBusyTryAgainShortly');
    case 'snapshot_unavailable':
    case 'match_changed':
      return tr('map.updatingMatchTryAgainShortly');
    case 'command_unconfirmed':
      return tr('map.cameraMovementUnconfirmedCheckTheGame');
    case 'invalid_point':
      return tr('map.doubleClickInsideTheMap');
    default:
      return tr('map.cannotMoveTheCameraCheckConnection');
  }
}

function useCameraFocus(matchId: string, enabled: boolean) {
  const [error, setError] = useState<string>();
  const revision = useRef(0);
  useEffect(() => {
    if (!enabled) setError(undefined);
    return () => {
      revision.current++;
    };
  }, [enabled, matchId]);
  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(undefined), 3000);
    return () => clearTimeout(timer);
  }, [error]);

  async function focus(target?: Point) {
    if (!enabled || !target) return;
    const current = ++revision.current;
    setError(undefined);
    const { x, y } = target;
    const reason = await window.ra3.focusCamera({ matchId, target: { x, y } }).catch(() => 'request_failed' as const);
    if (current === revision.current && reason) setError(cameraError(reason));
  }
  return { focus, error };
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

export function useMatchMap(matchId: string, mapReady: boolean) {
  const [loaded, setLoaded] = useState<DesktopMatchMap>();
  const map = mapReady && loaded?.matchId === matchId ? loaded : undefined;
  useEffect(() => {
    if (!mapReady || map) return;
    let active = true;
    void window.ra3.getMatchMap(matchId).then(
      result => {
        if (active && result?.matchId === matchId && validTerrain(result.terrain)) setLoaded(result);
      },
      () => {
        /* Keep the coordinate view when IPC fails. */
      },
    );
    return () => {
      active = false;
    };
  }, [matchId, mapReady, map]);
  return map;
}

export function MatchMapPanel({
  matchId,
  map,
  snapshot,
  objects,
  cameraEnabled,
  waiting,
  openMap,
  onMapName,
  ...overlay
}: GroupOverlay & {
  onMapName: (value: string) => void;
  openMap?: () => void;
  matchId: string;
  map?: DesktopMatchMap;
  snapshot: Snapshot | null;
  objects: MapObjects;
  cameraEnabled: boolean;
  waiting: string;
}) {
  const name = map?.terrain.name;
  useEffect(() => {
    if (name) onMapName(name);
  }, [name, onMapName]);

  if (!snapshot || snapshot.matchId !== matchId) {
    return (
      <Card className="match-map gap-0 p-0 shadow-none">
        <p className="notice" role="status">
          {waiting}
        </p>
      </Card>
    );
  }
  return (
    <MapViewport
      key={snapshot.matchId}
      snapshot={snapshot}
      data={objects}
      map={map}
      cameraEnabled={cameraEnabled && !!map}
      openMap={openMap}
      {...overlay}
    />
  );
}

function MapViewport({
  snapshot,
  data,
  map,
  cameraEnabled,
  openMap,
  groups,
  picker,
  selectedGroup,
  selectGroup,
  expandRef,
}: GroupOverlay & {
  snapshot: Snapshot;
  data: MapObjects;
  map?: DesktopMatchMap;
  cameraEnabled: boolean;
  openMap?: () => void;
}) {
  const [trace, setTrace] = useState<Arbitration>();
  const [layers, setLayers] = useState<Layers>({ resources: false, threats: false, tasks: false, sdk: false });
  const overlay = useRef<HTMLCanvasElement>(null);
  const marks = useRef<ReturnType<typeof overlays>>([]);
  useEffect(() => {
    let active = true;
    let updated = false;
    const unsubscribe = window.ra3.onAgentStatusChanged(status => {
      updated = true;
      setTrace(status.canObserve && status.mode !== 'paused' ? status.bot?.trace : undefined);
    });
    void window.ra3.getAgentStatus().then(status => {
      if (active && !updated && status.canObserve && status.mode !== 'paused') setTrace(status.bot?.trace);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  const terrain = map?.terrain;
  const preview = map?.preview;
  const stale = snapshot.freshness === 'stale';
  const markers = data.markers;
  const [fallback] = useState(() => fallbackBounds(data.markers));
  const bounds = useMemo(() => mapBounds({ terrain }) ?? fallback, [terrain, fallback]);
  const [tilted, setTilted] = useState(false);
  const [flat, setFlat] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [hovered, setHovered] = useState<string>();
  const stage = useRef<HTMLDivElement>(null);
  const markerElements = useRef(new Map<string, HTMLButtonElement>());
  const displayed = useRef<Marker[]>(noMarkers);
  const squadMarkers = useRef<BattleGroup[]>([]);
  const scene = useRef<ReturnType<typeof createMapScene>>(null);
  const camera = useCameraFocus(snapshot.matchId, cameraEnabled);
  const gesture = useRef({ x: 0, y: 0, dragged: false });
  const drag = useRef<{ id: number; start: Point } | null>(null);
  const [box, setBox] = useState<{ start: Point; end: Point }>();
  const selecting = !!picker?.enabled && !stale;
  useLayoutEffect(() => {
    if (!selecting) {
      drag.current = null;
      setBox(undefined);
    }
  }, [selecting]);
  const project = useRef<() => void>(null);
  const focused = markers.find(marker => marker.id === (hovered ?? selected));
  const currentGroup = groups.find(group => group.id === selectedGroup);

  useLayoutEffect(() => {
    const container = stage.current;
    if (!container) return;
    const texture = decodeMapPreview(preview);
    let fallbackCanvas: HTMLCanvasElement | undefined;
    const update = () => {
      const width = container.clientWidth;
      const height = container.clientHeight;
      if (!width || !height) return;
      const scale = 0.9 * Math.min(width / bounds.width, height / bounds.height);
      if (fallbackCanvas) {
        fallbackCanvas.style.width = bounds.width * scale + 'px';
        fallbackCanvas.style.height = bounds.height * scale + 'px';
      }
      if (overlay.current)
        paint(overlay.current, width, height, marks.current, p => {
          const point = scene.current?.project({ ...p, z: terrain ? (elevationAt(terrain, p) ?? 0) : 0 });
          if (point) return { x: point.x * width, y: point.y * height };
          const flat = worldToMap(bounds, p);
          return {
            x: width / 2 + (flat.x - 0.5) * bounds.width * scale,
            y: height / 2 + (flat.y - 0.5) * bounds.height * scale,
          };
        });
      const centers: Point[] = [];
      const objects: Point[] = [];
      const ctx = overlay.current?.getContext('2d');
      const ratio = window.devicePixelRatio || 1;
      for (const { id, position } of [...displayed.current, ...squadMarkers.current]) {
        if (!position) continue;
        const button = markerElements.current.get(id);
        if (!button) continue;
        const point = scene.current?.project(position);
        const flat = point ?? worldToMap(bounds, position);
        let x = point ? point.x * width : width / 2 + (flat.x - 0.5) * bounds.width * scale;
        let y = point ? point.y * height : height / 2 + (flat.y - 0.5) * bounds.height * scale;
        button.hidden = x < 0 || x > width || y < 0 || y > height;
        if (button.hidden) continue;
        if (button.classList.contains('map-group')) {
          const label = labelPosition({ x, y }, centers, objects, width, height);
          if (!label) {
            button.hidden = true;
            continue;
          }
          centers.push(label);
          // Snap only the rendered badge so its border and text move in whole device pixels.
          const cx = Math.round(label.x * ratio) / ratio;
          const cy = Math.round(label.y * ratio) / ratio;
          if (ctx) {
            const active = button.getAttribute('aria-pressed') === 'true';
            ctx.strokeStyle = active ? '#e7ffab' : '#d2f394a6';
            ctx.lineWidth = active ? 2 : 1;
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.lineTo(cx, cy);
            ctx.stroke();
          }
          x = cx;
          y = cy;
        } else objects.push({ x, y });
        button.style.left = x + 'px';
        button.style.top = y + 'px';
      }
    };
    project.current = update;
    let fallbackObserver: ResizeObserver | undefined;
    try {
      scene.current = createMapScene(container, bounds, terrain, texture, update);
      setFlat(false);
    } catch {
      setFlat(true);
      const image = texture?.image;
      if (image?.data instanceof Uint8Array) {
        const canvas = document.createElement('canvas');
        canvas.className = 'match-map-flat-preview';
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext('2d');
        if (context) {
          context.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
          container.appendChild(canvas);
          fallbackCanvas = canvas;
        }
      }
      fallbackObserver = new ResizeObserver(update);
      fallbackObserver.observe(container);
    }
    return () => {
      fallbackObserver?.disconnect();
      fallbackCanvas?.remove();
      scene.current?.dispose();
      texture?.dispose();
      scene.current = null;
      project.current = null;
    };
  }, [bounds, terrain, preview]);

  useLayoutEffect(() => {
    marks.current = overlays(snapshot, map, layers, trace);
    displayed.current = markers;
    squadMarkers.current = stale ? [] : groups;
    project.current?.();
  }, [markers, snapshot, map, layers, trace, groups, stale, selectedGroup]);

  useLayoutEffect(() => {
    scene.current?.setTilt(tilted);
  }, [bounds, terrain, preview, tilted]);

  function focusTerrain(event: React.MouseEvent) {
    if (!cameraEnabled || gesture.current.dragged || !(event.target instanceof HTMLCanvasElement)) return;
    // The flat fallback canvas is centered inside the stage with letterboxing.
    const rect = event.target.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    void camera.focus(scene.current ? scene.current.pick(x, y) : pickMapPoint(bounds, x, y));
  }

  // Use the same projected marker centres as the renderer, including tilted
  // terrain and the flat fallback. Labels and buildings are never selectable.
  function finishSelection(event: React.PointerEvent<HTMLDivElement>) {
    if (!picker?.enabled || drag.current?.id !== event.pointerId) return;
    const start = drag.current.start;
    drag.current = null;
    setBox(undefined);
    const rect = event.currentTarget.getBoundingClientRect();
    const end = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    const tap = Math.hypot(end.x - start.x, end.y - start.y) < 4;
    const ids: string[] = [];
    let nearest: Marker | undefined;
    let distance = 12;
    for (const marker of markers) {
      const element = markerElements.current.get(marker.id);
      if (!element || element.hidden) continue;
      const point = { x: parseFloat(element.style.left), y: parseFloat(element.style.top) };
      if (!picker.aim && marker.memberId && inBox(start, end, point)) ids.push(marker.memberId);
      if (!tap || (picker.aim === 'attack' ? marker.side !== 'enemy' : !marker.memberId)) continue;
      const d = Math.hypot(point.x - end.x, point.y - end.y);
      if (d < distance) {
        nearest = marker;
        distance = d;
      }
    }
    if (!picker.aim) {
      if (tap && nearest?.memberId) picker.choose([nearest.memberId], true);
      else if (!tap) picker.choose(ids, event.shiftKey);
      return;
    }
    if (!tap) return;
    const x = end.x / rect.width,
      y = end.y / rect.height;
    const scale = 0.9 * Math.min(rect.width / bounds.width, rect.height / bounds.height);
    const target = scene.current
      ? scene.current.pick(x, y)
      : pickMapPoint(
          bounds,
          0.5 + (end.x - rect.width / 2) / (bounds.width * scale),
          0.5 + (end.y - rect.height / 2) / (bounds.height * scale),
        );
    picker.target(target, nearest);
  }

  return (
    <Card className="match-map gap-0 p-0 shadow-none">
      <div className="match-map-meta">
        <MapName value={terrain?.name ?? tr('common.coordinateView')} />
        {openMap ? (
          <button
            className="zoom-map"
            onClick={openMap}
            ref={expandRef}
            title={tr('map.expandMap')}
            aria-label={tr('map.openMap')}
          >
            <Maximize2 size={17} />
          </button>
        ) : (
          !stale && (
            <span className="number">
              {counts.format(data.units)} {tr('map.units')} {counts.format(data.buildings)} {tr('common.buildings')}
              {data.remembered > 0 && ' ' + tr('map.lastSeenStructuresLabel') + ' ' + counts.format(data.remembered)}
              {data.omitted > 0 && ' · ' + counts.format(data.omitted) + ' ' + tr('map.withoutPositions')}
            </span>
          )
        )}
      </div>
      <div className="map-layers" hidden={!!openMap}>
        {(Object.keys(layerNames) as (keyof Layers)[]).map(key => (
          <label key={key}>
            <input
              type="checkbox"
              checked={layers[key]}
              onChange={() => setLayers({ ...layers, [key]: !layers[key] })}
            />
            {layerNames[key]}
          </label>
        ))}
      </div>
      <div
        className="match-map-viewport"
        aria-label={tr('map.mapViewport')}
        data-selecting={selecting}
        data-manual={!!picker && !stale}
        onPointerDownCapture={event => {
          if (
            !selecting ||
            event.button !== 0 ||
            !event.isPrimary ||
            (event.target instanceof Element && event.target.closest('.match-map-tools'))
          )
            return;
          event.stopPropagation();
          event.preventDefault();
          const rect = event.currentTarget.getBoundingClientRect();
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { id: event.pointerId, start: { x: event.clientX - rect.left, y: event.clientY - rect.top } };
        }}
        onPointerMove={event => {
          if (drag.current?.id !== event.pointerId || picker?.aim) return;
          const rect = event.currentTarget.getBoundingClientRect();
          setBox({ start: drag.current.start, end: { x: event.clientX - rect.left, y: event.clientY - rect.top } });
        }}
        onPointerUp={finishSelection}
        onLostPointerCapture={() => {
          drag.current = null;
          setBox(undefined);
        }}
        onMouseDownCapture={event => {
          if (event.detail < 2) gesture.current.dragged = false;
          gesture.current.x = event.clientX;
          gesture.current.y = event.clientY;
        }}
        onMouseMoveCapture={event => {
          const press = gesture.current;
          if (event.buttons === 1 && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 4)
            press.dragged = true;
        }}
      >
        <div className="match-map-stage" ref={stage} aria-hidden="true" onDoubleClick={focusTerrain} />
        <canvas className="map-overlay" ref={overlay} aria-hidden="true" />
        <div className="match-map-markers" aria-label={tr('map.mapObjects')}>
          {markers.map(marker => (
            <button
              key={marker.id}
              type="button"
              className="match-map-marker"
              data-kind={marker.kind}
              data-side={marker.side}
              data-low-health={marker.lowHealth}
              ref={button => {
                if (button) markerElements.current.set(marker.id, button);
                else markerElements.current.delete(marker.id);
              }}
              aria-label={gameName(marker.name) + ' · ' + describe(marker)}
              aria-pressed={picker ? !!marker.memberId && picker.selected.has(marker.memberId) : selected === marker.id}
              onFocus={() => setHovered(marker.id)}
              onBlur={() => setHovered(undefined)}
              onPointerEnter={() => setHovered(marker.id)}
              onPointerLeave={() => setHovered(undefined)}
              onClick={event => {
                if (picker) {
                  if (!picker.enabled) return;
                  if (picker.aim) picker.target(marker.position, marker);
                  else if (marker.memberId) picker.choose([marker.memberId], true);
                  return;
                }
                if (!cameraEnabled || event.detail < 2)
                  setSelected(current => (current === marker.id ? undefined : marker.id));
              }}
              onDoubleClick={() => {
                if (!picker && !gesture.current.dragged) void camera.focus(marker.position);
              }}
            />
          ))}
          {!stale &&
            groups.map(
              (group, i) =>
                group.position && (
                  <button
                    key={group.id}
                    type="button"
                    className="map-group"
                    ref={el => {
                      if (el) markerElements.current.set(group.id, el);
                      else markerElements.current.delete(group.id);
                    }}
                    aria-label={tr('map.locateGroup', { name: group.name, count: group.count })}
                    aria-pressed={selectedGroup === group.id}
                    title={group.name + ' · ' + group.task}
                    onClick={() => selectGroup(group.id)}
                    onDoubleClick={() => {
                      if (!gesture.current.dragged) void camera.focus(group.position);
                    }}
                  >
                    {i + 1}
                  </button>
                ),
            )}
        </div>
        {selecting && box && (
          <div
            className="selection-box"
            style={{
              left: Math.min(box.start.x, box.end.x),
              top: Math.min(box.start.y, box.end.y),
              width: Math.abs(box.start.x - box.end.x),
              height: Math.abs(box.start.y - box.end.y),
            }}
          />
        )}
        {selecting && <div className="map-selection">{picker.hint}</div>}
        {!stale && currentGroup && (
          <div className="map-selection">
            <b>{groups.indexOf(currentGroup) + 1}</b>
            {currentGroup.name} × {currentGroup.count}
          </div>
        )}
        {!stale && openMap && !focused && (
          <div className="match-map-legend map-key">
            {(['self', 'enemy'] as const).map(side => (
              <span key={side}>
                <i data-side={side} />
                {sides[side]}
              </span>
            ))}
          </div>
        )}
        {!flat && !openMap && (
          <div className="match-map-tools">
            <button type="button" className="unit-action-button" onClick={() => setTilted(value => !value)}>
              {tilted ? tr('map.topView') : tr('map.angledView')}
            </button>
            <button type="button" className="unit-action-button" onClick={() => scene.current?.reset()}>
              {tr('map.fitMap')}
            </button>
          </div>
        )}
        {(stale || camera.error) && (
          <p className="match-map-message" role="status">
            {stale ? tr('common.snapshotExpired') : camera.error}
          </p>
        )}
        {focused && (
          <p className="match-map-object">
            <strong>{gameName(focused.name)}</strong>
            <span>{describe(focused)}</span>
          </p>
        )}
      </div>
      <div className="match-map-legend" hidden={!!openMap}>
        <div>
          {(Object.keys(sides) as Marker['side'][]).map(side => (
            <span key={side}>
              <i data-side={side} aria-hidden="true" />
              {sides[side]}
            </span>
          ))}
        </div>
        <div>
          <span>
            <i className="match-map-shape" aria-hidden="true" />
            {tr('common.unitsLabel')}
          </span>
          <span>
            <i className="match-map-shape" data-kind="building" aria-hidden="true" />
            {tr('common.buildings')}
          </span>
          {!flat && (
            <span>
              {selecting ? tr('map.rightDragToPan') : tr('map.dragToPan')} {tr('map.scrollToZoom')}
            </span>
          )}
          {cameraEnabled && !selecting && <span>{tr('map.doubleClickToMoveTheGame')}</span>}
        </div>
      </div>
    </Card>
  );
}

const noMarkers: Marker[] = [];
