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
import { MapName } from './map-name';
import { Maximize2 } from 'lucide-react';

const sides = { self: '己方', ally: '队友', enemy: '可见敌方', remembered: '曾见敌方建筑' } as const;
const coordinates = new Intl.NumberFormat('zh-CN', { useGrouping: false, maximumFractionDigits: 0 });
const counts = new Intl.NumberFormat('zh-CN');
const observedTime = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium', hour12: false });

function fallbackBounds(snapshot: Snapshot, markers: Marker[]): MapBounds {
  const known = mapBounds({ navigationGrid: snapshot.navigationGrid });
  if (known) return known;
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

function describe({ side, owner, position: { x, y, z }, lastSeenAt }: Marker): string {
  const position = [x, y, z].map(value => coordinates.format(value)).join(' / ');
  if (lastSeenAt) {
    const seen = Date.parse(lastSeenAt);
    if (Number.isFinite(seen)) return '敌方 · 上次侦察 ' + observedTime.format(seen) + ' · ' + position;
  }
  const affiliation = side === 'ally' ? `队友（玩家 ${owner}）` : sides[side];
  return affiliation + ' · ' + position;
}

type GroupOverlay = {
  groups: BattleGroup[];
  selectedGroup?: string;
  selectGroup: (id: string) => void;
  expandRef: React.Ref<HTMLButtonElement>;
};

type Point = { x: number; y: number };

function cameraError(reason: CameraFailure) {
  switch (reason) {
    case 'unsupported_source':
      return '当前启动器不支持切换视角';
    case 'command_unsupported_match':
      return '当前对局不支持切换视角';
    case 'input_busy':
      return '游戏繁忙，请稍后再试';
    case 'snapshot_unavailable':
    case 'match_changed':
      return '正在更新对局，请稍后再试';
    case 'command_unconfirmed':
      return '未确认视角切换，请检查游戏画面';
    case 'invalid_point':
      return '请双击地图范围内的位置';
    default:
      return '无法切换视角，请检查游戏和启动器';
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

export function MatchMapPanel({
  matchId,
  mapReady,
  snapshot,
  objects,
  source,
  cameraEnabled,
  waiting,
  openMap,
  onMapName,
  ...overlay
}: GroupOverlay & {
  onMapName: (value: string) => void;
  openMap?: () => void;
  matchId: string;
  mapReady: boolean;
  snapshot: Snapshot | null;
  objects: MapObjects;
  source: 'native' | 'demo' | undefined;
  cameraEnabled: boolean;
  waiting: string;
}) {
  const [loaded, setLoaded] = useState<DesktopMatchMap>();
  const map = source === 'native' && mapReady && loaded?.matchId === matchId ? loaded : undefined;
  const name = map?.terrain.name;
  useEffect(() => {
    if (name) onMapName(name);
  }, [name, onMapName]);
  useEffect(() => {
    if (!mapReady || source !== 'native' || map) return;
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
  }, [matchId, source, mapReady, map]);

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
  const [grid] = useState(snapshot.navigationGrid);
  const [fallback] = useState(() => fallbackBounds(snapshot, data.markers));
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
      scene.current = createMapScene(container, bounds, terrain, grid, texture, update);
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
  }, [bounds, terrain, grid, preview]);

  useLayoutEffect(() => {
    marks.current = overlays(snapshot, map, layers, trace);
    displayed.current = markers;
    squadMarkers.current = stale ? [] : groups;
    project.current?.();
  }, [markers, snapshot, map, layers, trace, groups, stale, selectedGroup]);

  useLayoutEffect(() => {
    scene.current?.setTilt(tilted);
  }, [bounds, terrain, grid, preview, tilted]);

  function focusTerrain(event: React.MouseEvent) {
    if (!cameraEnabled || gesture.current.dragged || !(event.target instanceof HTMLCanvasElement)) return;
    // The flat fallback canvas is centered inside the stage with letterboxing.
    const rect = event.target.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    void camera.focus(scene.current ? scene.current.pick(x, y) : pickMapPoint(bounds, x, y));
  }

  return (
    <Card className="match-map gap-0 p-0 shadow-none">
      <div className="match-map-meta">
        <MapName value={terrain?.name ?? (grid ? '演示地图' : '坐标视图')} />
        {openMap ? (
          <button className="zoom-map" onClick={openMap} ref={expandRef} title="放大地图" aria-label="打开地图">
            <Maximize2 size={17} />
          </button>
        ) : (
          !stale && (
            <span className="number">
              {counts.format(data.units)} 单位 · {counts.format(data.buildings)} 建筑
              {data.remembered > 0 && ' · 曾见敌方建筑 ' + counts.format(data.remembered)}
              {data.omitted > 0 && ' · ' + counts.format(data.omitted) + ' 条无坐标'}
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
        aria-label="地图视口"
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
        <div className="match-map-markers" aria-label="地图对象">
          {markers.map(marker => (
            <button
              key={marker.id}
              type="button"
              className="match-map-marker"
              data-kind={marker.kind}
              data-side={marker.side}
              ref={button => {
                if (button) markerElements.current.set(marker.id, button);
                else markerElements.current.delete(marker.id);
              }}
              aria-label={marker.name + ' · ' + describe(marker)}
              aria-pressed={selected === marker.id}
              onFocus={() => setHovered(marker.id)}
              onBlur={() => setHovered(undefined)}
              onPointerEnter={() => setHovered(marker.id)}
              onPointerLeave={() => setHovered(undefined)}
              onClick={event => {
                if (!cameraEnabled || event.detail < 2)
                  setSelected(current => (current === marker.id ? undefined : marker.id));
              }}
              onDoubleClick={() => {
                if (!gesture.current.dragged) void camera.focus(marker.position);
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
                    aria-label={'定位' + group.name + '，' + group.count + ' 个单位'}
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
              {tilted ? '俯视' : '斜视'}
            </button>
            <button type="button" className="unit-action-button" onClick={() => scene.current?.reset()}>
              回到全图
            </button>
          </div>
        )}
        {(stale || camera.error) && (
          <p className="match-map-message" role="status">
            {stale ? '快照已过期' : camera.error}
          </p>
        )}
        {focused && (
          <p className="match-map-object">
            <strong>{focused.name}</strong>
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
            单位
          </span>
          <span>
            <i className="match-map-shape" data-kind="building" aria-hidden="true" />
            建筑
          </span>
          {!flat && <span>拖动平移 · 滚轮缩放</span>}
          {cameraEnabled && <span>双击切换游戏视角</span>}
        </div>
      </div>
    </Card>
  );
}

const noMarkers: Marker[] = [];
