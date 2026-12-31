import { gameName } from '../../i18n/game';
import { translatedLabels, tr, numberFormat, timeFormat } from '../../i18n';
import { layerNames, overlays, type Layers } from '@/lib/map-diagnostics';
import type { Arbitration } from '@runtime/bot/scheduler';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MapObjects, Marker } from '@/lib/map-objects';
import { Card } from '@/components/ui/card';
import { createMapScene } from '@/lib/match-map-scene';
import { useMapPulse } from '@/lib/map-canvas';
import {
  markerAt,
  paintLiveMap,
  placeGroups,
  sameDrawing,
  visibleMarkers,
  type MapView,
  type Point,
} from '@/lib/live-map';
import { mapBounds, validTerrain, type MapBounds } from '../../../../../framework/sdk/src/terrain';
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

const noMarks: ReturnType<typeof overlays> = [];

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
  const needsTrace = layers.tasks || layers.sdk;
  useEffect(() => {
    if (!needsTrace) {
      setTrace(undefined);
      return;
    }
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
  }, [needsTrace]);
  const terrain = map?.terrain;
  const preview = map?.preview;
  const stale = snapshot.freshness === 'stale';
  const markers = data.markers;
  const [fallback] = useState(() => fallbackBounds(data.markers));
  const bounds = useMemo(() => mapBounds({ terrain }) ?? fallback, [terrain, fallback]);
  const [selected, setSelected] = useState<string>();
  const [hovered, setHovered] = useState<string>();
  const pointer = useRef<Point>(undefined);
  const [keyboard, setKeyboard] = useState<string>();
  const stage = useRef<HTMLDivElement>(null);
  const scene = useRef<ReturnType<typeof createMapScene>>(null);
  const [view, setView] = useState<MapView>();
  const last = useRef<Parameters<typeof paintLiveMap>[1]>(undefined);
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
  useLayoutEffect(() => {
    const container = stage.current!;
    const update = () => {
      const width = container.clientWidth,
        height = container.clientHeight;
      if (!width || !height) return;
      setView({
        width,
        height,
        project: point => {
          const p = current.project(point);
          return { x: p.x * width, y: p.y * height };
        },
      });
    };
    const current = createMapScene(container, bounds, terrain, preview, update);
    scene.current = current;
    update();
    return () => {
      current.dispose();
      scene.current = null;
    };
  }, [bounds, terrain, preview]);

  const points = useMemo(() => visibleMarkers(view, markers), [view, markers]);
  function inspect(point?: Point) {
    pointer.current = point;
    setHovered(point && markerAt(points, point)?.id);
  }
  useLayoutEffect(() => {
    if (pointer.current) setHovered(markerAt(points, pointer.current)?.id);
  }, [points]);
  const labels = useMemo(() => placeGroups(view, points, stale ? [] : groups), [view, points, groups, stale]);
  const marks = useMemo(() => {
    if (!layers.resources && !layers.threats && !needsTrace) return noMarks;
    const shapes = overlays(snapshot, map, layers, trace);
    return shapes.length ? shapes : noMarks;
  }, [layers, needsTrace, snapshot, map, trace]);
  const dim = useMapPulse(!stale && points.some(p => p.marker.lowHealth));
  const active = hovered ?? keyboard ?? selected;
  const focused = points.find(p => p.marker.id === active)?.marker;
  const currentGroup = groups.find(group => group.id === selectedGroup);

  useLayoutEffect(() => {
    if (!view || !overlay.current || document.hidden) return;
    const frame = { view, points, labels, marks, active, selected: picker?.selected, selectedGroup, dim };
    if (last.current && sameDrawing(last.current, frame)) return;
    paintLiveMap(overlay.current, frame);
    last.current = frame;
  }, [view, points, labels, marks, active, picker?.selected, selectedGroup, dim]);

  function local(event: React.MouseEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function focusTerrain(event: React.MouseEvent<HTMLDivElement>) {
    if (picker || !cameraEnabled || gesture.current.dragged || !view) return;
    const p = local(event);
    const marker = markerAt(points, p);
    void camera.focus(marker?.position ?? scene.current?.pick(p.x / view.width, p.y / view.height));
  }

  function browse(event: React.KeyboardEvent<HTMLCanvasElement>) {
    if (!points.length) return;
    const index = points.findIndex(p => p.marker.id === keyboard);
    const marker = points[index]?.marker;
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowUp':
        setKeyboard(points[(Math.max(index, 0) + points.length - 1) % points.length].marker.id);
        break;
      case 'ArrowRight':
      case 'ArrowDown':
        setKeyboard(points[(index + 1) % points.length].marker.id);
        break;
      case 'Enter':
      case ' ':
        // A unit may have left the viewport between focus and confirmation.
        if (!marker || marker.id !== active || event.repeat) break;
        if (selecting && picker.aim) picker.target(marker.position, marker);
        else if (selecting && marker.memberId) picker.choose([marker.memberId], true);
        else if (!picker) setSelected(old => (old === marker.id ? undefined : marker.id));
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    inspect();
  }

  function finishSelection(event: React.PointerEvent<HTMLDivElement>) {
    if (!picker?.enabled || drag.current?.id !== event.pointerId) return;
    const start = drag.current.start;
    drag.current = null;
    setBox(undefined);
    const rect = event.currentTarget.getBoundingClientRect();
    const end = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    const tap = Math.hypot(end.x - start.x, end.y - start.y) < 4;
    if (!picker.aim) {
      if (tap) {
        const id = markerAt(points, end, 'member')?.memberId;
        if (id) picker.choose([id], true);
      } else {
        const ids = points.flatMap(p => (p.marker.memberId && inBox(start, end, p) ? [p.marker.memberId] : []));
        picker.choose(ids, event.shiftKey);
      }
    } else if (tap) {
      const target = scene.current?.pick(end.x / rect.width, end.y / rect.height);
      picker.target(target, picker.aim === 'attack' ? markerAt(points, end, 'enemy') : undefined);
    }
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
          inspect();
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
        <div
          className="match-map-stage"
          ref={stage}
          aria-hidden="true"
          data-hovered={!!hovered}
          onPointerMove={event => {
            if (!event.buttons && event.pointerType !== 'touch') {
              setKeyboard(undefined);
              inspect(local(event));
            }
          }}
          onPointerLeave={() => inspect()}
          onClick={event => {
            if (picker || gesture.current.dragged || event.detail >= 2) return;
            const id = markerAt(points, local(event))?.id;
            setSelected(old => (old === id ? undefined : id));
          }}
          onDoubleClick={focusTerrain}
        />
        <canvas
          className="map-overlay"
          ref={overlay}
          role="button"
          tabIndex={points.length ? 0 : -1}
          aria-label={focused ? gameName(focused.name) + ' · ' + describe(focused) : tr('map.mapObjects')}
          aria-description={tr('map.browseObjects')}
          aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Enter Space"
          onFocus={() => {
            inspect();
            setKeyboard(points.find(p => p.marker.id === selected)?.marker.id ?? points[0]?.marker.id);
          }}
          onKeyDown={browse}
          onBlur={() => setKeyboard(undefined)}
        />
        <div className="match-map-markers">
          {labels.map(({ group, index, x, y }) => (
            <button
              key={group.id}
              type="button"
              className="map-group"
              style={{ left: x, top: y }}
              aria-label={tr('map.locateGroup', { name: group.name, count: group.count })}
              aria-pressed={selectedGroup === group.id}
              title={group.name + ' · ' + group.task}
              onClick={() => selectGroup(group.id)}
              onDoubleClick={() => {
                if (!picker && !gesture.current.dragged) void camera.focus(group.position);
              }}
            >
              {index + 1}
            </button>
          ))}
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
        {!openMap && (
          <div className="match-map-tools">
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
          <span>
            {selecting ? tr('map.rightDragToPan') : tr('map.dragToPan')} {tr('map.scrollToZoom')}
          </span>
          {cameraEnabled && !selecting && <span>{tr('map.doubleClickToMoveTheGame')}</span>}
        </div>
      </div>
    </Card>
  );
}
