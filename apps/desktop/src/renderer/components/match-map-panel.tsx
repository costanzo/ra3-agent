import { layerNames, overlays, paint, type Layers } from '@/lib/map-diagnostics';
import type { Arbitration } from '@runtime/bot/scheduler';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Card } from '@/components/ui/card';
import { createMapScene, decodeMapPreview } from '@/lib/match-map-scene';
import {
  elevationAt,
  mapBounds,
  validTerrain,
  worldToMap,
  type MapBounds,
} from '../../../../../packages/sdk/src/terrain';
import type { DesktopMatchMap, MatchMap, Snapshot } from '../../feed';

const sides = { self: '己方', ally: '队友', enemy: '可见敌方' } as const;
const coordinates = new Intl.NumberFormat('zh-CN', { useGrouping: false, maximumFractionDigits: 0 });
const counts = new Intl.NumberFormat('zh-CN');
type Side = keyof typeof sides;
type Unit = Snapshot['units'][number];
type Building = NonNullable<Snapshot['buildings']>[number];
type Marker = Pick<Unit, 'name' | 'position'> & {
  id: string;
  kind: 'unit' | 'building';
  side: Side;
  owner: number;
};

function mapObjects(snapshot: Snapshot) {
  const groups = [
    { side: 'self' as const, owner: snapshot.player.id, data: snapshot },
    ...(snapshot.allies ?? []).map(data => ({ side: 'ally' as const, owner: data.player.id, data })),
    ...(snapshot.enemies ?? []).map(data => ({ side: 'enemy' as const, owner: data.playerId, data })),
  ];
  const markers: Marker[] = [];
  let units = 0;
  let buildings = 0;
  let omitted = 0;
  for (const { side, owner, data } of groups) {
    const prefix = side + '/' + owner;
    const collect = (row: Unit | Building, id: string | undefined, index: number, kind: Marker['kind']) => {
      if (side === 'enemy' && row.localVisibility !== 'visible') return;
      const { name, position } = row;
      if (!position || ![position.x, position.y, position.z].every(Number.isFinite)) {
        omitted++;
        return;
      }
      markers.push({ id: prefix + '/' + kind + '/' + (id ?? index), name, position, side, owner, kind });
      if (kind === 'unit') units++;
      else buildings++;
    };
    data.units.forEach((row, index) => collect(row, row.observationId ?? row.nativeId?.toString(), index, 'unit'));
    data.buildings?.forEach((row, index) => collect(row, row.instanceId, index, 'building'));
    if (side !== 'enemy') {
      omitted +=
        Math.max(0, data.unitCount - data.units.length) +
        Math.max(0, (data.buildingCount ?? 0) - (data.buildings?.length ?? 0));
    }
  }
  return { markers, units, buildings, omitted };
}

function displayBounds(terrain: MatchMap['terrain'] | undefined, snapshot: Snapshot, markers: Marker[]): MapBounds {
  const known = mapBounds({ terrain, navigationGrid: snapshot.navigationGrid });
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

function describe({ side, owner, position: { x, y, z } }: Marker): string {
  const position = [x, y, z].map(value => coordinates.format(value)).join(' / ');
  const affiliation = side === 'ally' ? `队友（玩家 ${owner}）` : sides[side];
  return affiliation + ' · ' + position;
}

export function MatchMapPanel({
  snapshot,
  source,
  waiting,
  openMap,
}: {
  openMap?: () => void;
  snapshot: Snapshot | null;
  source: 'native' | 'demo' | undefined;
  waiting: string;
}) {
  const [map, setMap] = useState<DesktopMatchMap | null>();
  const matchId = snapshot?.matchId;
  useEffect(() => {
    if (!matchId || source !== 'native') return;
    let active = true;
    void window.ra3.getMatchMap(matchId).then(
      map => {
        if (active) setMap(validTerrain(map?.terrain) ? map : null);
      },
      () => {
        if (active) setMap(null);
      },
    );
    return () => {
      active = false;
    };
  }, [matchId, source]);

  if (!snapshot || (source === 'native' && map === undefined)) {
    return (
      <Card className="match-map gap-0 p-0 shadow-none">
        <p className="notice" role="status">
          {snapshot ? '正在读取地图' : waiting}
        </p>
      </Card>
    );
  }
  return <MapViewport key={snapshot.matchId} snapshot={snapshot} map={map ?? undefined} openMap={openMap} />;
}

function MapViewport({ snapshot, map, openMap }: { snapshot: Snapshot; map?: DesktopMatchMap; openMap?: () => void }) {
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
  const data = useMemo(() => mapObjects(snapshot), [snapshot]);
  const stale = snapshot.freshness === 'stale';
  const markers = stale ? noMarkers : data.markers;
  const [grid] = useState(snapshot.navigationGrid);
  const [bounds] = useState(() => displayBounds(terrain, snapshot, data.markers));
  const [tilted, setTilted] = useState(false);
  const [flat, setFlat] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [hovered, setHovered] = useState<string>();
  const stage = useRef<HTMLDivElement>(null);
  const markerElements = useRef(new Map<string, HTMLButtonElement>());
  const displayed = useRef<Marker[]>(noMarkers);
  const scene = useRef<ReturnType<typeof createMapScene>>(null);
  const project = useRef<() => void>(null);
  const focused = markers.find(marker => marker.id === (hovered ?? selected));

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
      for (const { id, position } of displayed.current) {
        const button = markerElements.current.get(id);
        if (!button) continue;
        const point = scene.current?.project(position);
        const flat = point ?? worldToMap(bounds, position);
        const x = point ? point.x * width : width / 2 + (flat.x - 0.5) * bounds.width * scale;
        const y = point ? point.y * height : height / 2 + (flat.y - 0.5) * bounds.height * scale;
        button.hidden = x < 0 || x > width || y < 0 || y > height;
        button.style.left = x + 'px';
        button.style.top = y + 'px';
      }
    };
    project.current = update;
    let fallbackObserver: ResizeObserver | undefined;
    try {
      scene.current = createMapScene(container, bounds, terrain, grid, texture, update);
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
    project.current?.();
  }, [markers, snapshot, map, layers, trace]);

  function toggleTilt() {
    const next = !tilted;
    scene.current?.setTilt(next);
    setTilted(next);
  }

  return (
    <Card className="match-map gap-0 p-0 shadow-none">
      <div className="match-map-meta">
        <span>{terrain?.name ?? (grid ? '演示地图' : '坐标视图')}</span>
        {openMap ? (
          <button className="bot-text-button" onClick={openMap}>
            打开地图
          </button>
        ) : (
          !stale && (
            <span className="number">
              {counts.format(data.units)} 单位 · {counts.format(data.buildings)} 建筑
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
      <div className="match-map-viewport" aria-label="地图视口">
        <div className="match-map-stage" ref={stage} aria-hidden="true" />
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
              onClick={() => setSelected(current => (current === marker.id ? undefined : marker.id))}
            />
          ))}
        </div>
        {!flat && !openMap && (
          <div className="match-map-tools">
            <button type="button" className="unit-action-button" onClick={toggleTilt}>
              {tilted ? '俯视' : '斜视'}
            </button>
            <button type="button" className="unit-action-button" onClick={() => scene.current?.reset()}>
              回到全图
            </button>
          </div>
        )}
        {stale && (
          <p className="match-map-message" role="status">
            快照已过期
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
          {(Object.keys(sides) as Side[]).map(side => (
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
        </div>
      </div>
    </Card>
  );
}

const noMarkers: Marker[] = [];
