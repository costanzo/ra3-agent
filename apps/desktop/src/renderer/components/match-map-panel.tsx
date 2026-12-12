import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Card } from '@/components/ui/card';
import { createMapScene, decodeMapPreview, gridCellSize, type MapBounds } from '@/lib/match-map-scene';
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
      omitted += Math.max(0, data.unitCount - data.units.length)
        + Math.max(0, (data.buildingCount ?? 0) - (data.buildings?.length ?? 0));
    }
  }
  return { markers, units, buildings, omitted };
}

function mapBounds(terrain: MatchMap['terrain'] | undefined, snapshot: Snapshot, markers: Marker[]): MapBounds {
  if (terrain) return { x: 0, y: 0, width: terrain.width, height: terrain.height };
  const grid = snapshot.navigationGrid;
  if (grid?.rows[0]?.length) {
    return { x: grid.originX, y: grid.originY, width: grid.rows[0].length * gridCellSize, height: grid.rows.length * gridCellSize };
  }
  let left = 0;
  let bottom = 0;
  let right = 1000;
  let top = 1000;
  for (const { position: { x, y } } of markers) {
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

function validTerrain(terrain: MatchMap['terrain'] | undefined): terrain is MatchMap['terrain'] {
  return !!terrain && Number.isFinite(terrain.width) && terrain.width > 0 && Number.isFinite(terrain.height) && terrain.height > 0
    && Number.isInteger(terrain.step) && terrain.step > 0
    && terrain.rows === Math.ceil(terrain.height / terrain.step) + 1
    && terrain.columns === Math.ceil(terrain.width / terrain.step) + 1
    && terrain.rows <= 193 && terrain.columns <= 193
    && Array.isArray(terrain.elevations) && terrain.elevations.length === terrain.rows * terrain.columns
    && terrain.elevations.every(Number.isFinite);
}

export function MatchMapPanel({ snapshot, source, waiting }: {
  snapshot: Snapshot | null;
  source: 'native' | 'demo' | undefined;
  waiting: string;
}) {
  const [map, setMap] = useState<DesktopMatchMap | null>();
  const matchId = snapshot?.matchId;
  useEffect(() => {
    if (!matchId || source !== 'native') return;
    let active = true;
    void window.ra3.getMatchMap(matchId).then(map => {
      if (active) setMap(validTerrain(map?.terrain) ? map : null);
    }, () => { if (active) setMap(null); });
    return () => { active = false; };
  }, [matchId, source]);

  if (!snapshot || (source === 'native' && map === undefined)) {
    return (
      <Card className="match-map gap-0 p-0 shadow-none">
        <p className="notice" role="status">{snapshot ? '正在读取地图' : waiting}</p>
      </Card>
    );
  }
  return <MapViewport key={snapshot.matchId} snapshot={snapshot} map={map ?? undefined} />;
}

function MapViewport({ snapshot, map }: { snapshot: Snapshot; map?: DesktopMatchMap }) {
  const terrain = map?.terrain;
  const preview = map?.preview;
  const data = useMemo(() => mapObjects(snapshot), [snapshot]);
  const stale = snapshot.freshness === 'stale';
  const markers = stale ? noMarkers : data.markers;
  const [grid] = useState(snapshot.navigationGrid);
  const [bounds] = useState(() => mapBounds(terrain, snapshot, data.markers));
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
      for (const { id, position } of displayed.current) {
        const button = markerElements.current.get(id);
        if (!button) continue;
        const point = scene.current?.project(position);
        const x = point ? point.x * width : width / 2 + (position.x - bounds.x - bounds.width / 2) * scale;
        const y = point ? point.y * height : height / 2 - (position.y - bounds.y - bounds.height / 2) * scale;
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
    displayed.current = markers;
    project.current?.();
  }, [markers]);

  function toggleTilt() {
    const next = !tilted;
    scene.current?.setTilt(next);
    setTilted(next);
  }

  return (
    <Card className="match-map gap-0 p-0 shadow-none">
      <div className="match-map-meta">
        <span>{terrain?.name ?? (grid ? '演示地图' : '坐标视图')}</span>
        {!stale && <span className="number">
          {counts.format(data.units)} 单位 · {counts.format(data.buildings)} 建筑
          {data.omitted > 0 && ' · ' + counts.format(data.omitted) + ' 条无坐标'}
        </span>}
      </div>
      <div className="match-map-viewport" aria-label="地图视口">
        <div className="match-map-stage" ref={stage} aria-hidden="true" />
        <div className="match-map-markers" aria-label="地图对象">
          {markers.map(marker => (
            <button key={marker.id} type="button" className="match-map-marker" data-kind={marker.kind} data-side={marker.side}
              ref={button => {
                if (button) markerElements.current.set(marker.id, button);
                else markerElements.current.delete(marker.id);
              }}
              aria-label={marker.name + ' · ' + describe(marker)}
              aria-pressed={selected === marker.id}
              onFocus={() => setHovered(marker.id)} onBlur={() => setHovered(undefined)}
              onPointerEnter={() => setHovered(marker.id)} onPointerLeave={() => setHovered(undefined)}
              onClick={() => setSelected(current => current === marker.id ? undefined : marker.id)}
            />
          ))}
        </div>
        {!flat && (
          <div className="match-map-tools">
            <button type="button" className="unit-action-button" onClick={toggleTilt}>{tilted ? '俯视' : '斜视'}</button>
            <button type="button" className="unit-action-button" onClick={() => scene.current?.reset()}>回到全图</button>
          </div>
        )}
        {stale && <p className="match-map-message" role="status">快照已过期</p>}
        {focused && <p className="match-map-object"><strong>{focused.name}</strong><span>{describe(focused)}</span></p>}
      </div>
      <div className="match-map-legend">
        <div>
          {(Object.keys(sides) as Side[]).map(side => <span key={side}><i data-side={side} aria-hidden="true" />{sides[side]}</span>)}
        </div>
        <div>
          <span><i className="match-map-shape" aria-hidden="true" />单位</span>
          <span><i className="match-map-shape" data-kind="building" aria-hidden="true" />建筑</span>
          {!flat && <span>拖动平移 · 滚轮缩放</span>}
        </div>
      </div>
    </Card>
  );
}

const noMarkers: Marker[] = [];

