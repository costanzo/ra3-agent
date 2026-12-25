import type { Contact, Snapshot } from '../../../framework/sdk/src';
import { mapBounds, validTerrain, type MapBounds } from '../../../framework/sdk/src/terrain';

export interface ReplayObject {
  id?: string;
  player?: number;
  controlId?: string;
  type: string;
  side: 'local' | 'ally' | 'enemy' | 'neutral';
  building: boolean;
  produced?: boolean;
}

export type ReplayPosition = [object: number, x: number, y: number, healthPercent: number | null];
export interface ReplaySample {
  time: number;
  mode?: Snapshot['mode'];
  credits: number | null;
  units: number | null;
  buildings: number | null;
  power?: number;
  incomplete?: boolean;
  breakBefore?: boolean;
  positions: ReplayPosition[];
  orders?: string[];
}

export interface ReplayBattle {
  matchId: string;
  offset: number;
  source?: Snapshot['source'];
  terrain?: Snapshot['terrain'];
  grid?: Snapshot['navigationGrid'];
  bounds: MapBounds;
  objects: ReplayObject[];
  samples: ReplaySample[];
}

function gridOf(grid: Snapshot['navigationGrid']) {
  if (
    grid &&
    Number.isFinite(grid.originX) &&
    Number.isFinite(grid.originY) &&
    Array.isArray(grid.rows) &&
    grid.rows.length &&
    grid.rows.length <= 128 &&
    grid.rows.every(row => typeof row === 'string' && /^[.#]{1,128}$/.test(row) && row.length === grid.rows[0].length)
  )
    return grid;
}

function count(value: number | null | undefined) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function queues(snapshot: Snapshot) {
  const heads = new Map<string, string | null>();
  for (const producer of snapshot.producers ?? []) {
    if (Array.isArray(producer.queue)) heads.set(producer.id, producer.queue[0] ?? null);
  }
  for (const yard of snapshot.yards ?? []) {
    if (Array.isArray(yard.queue)) heads.set(yard.id, yard.queue[0]?.kind ?? null);
  }
  return heads;
}

// Store one map and one object dictionary per match. Never send entire SDK snapshots over IPC.
export class ReplayBuilder {
  readonly battles: ReplayBattle[] = [];
  private ids = new Map<string, number>();
  private heads = new Map<string, string | null>();
  private previous?: number;
  private index = 0;

  add(s: Snapshot) {
    let battle = this.battles.at(-1);
    if (!battle || battle.matchId !== s.matchId) {
      this.previous = undefined;
      this.ids.clear();
      this.heads.clear();
      battle = {
        offset: this.index,
        matchId: s.matchId,
        source: s.source,
        samples: [],
        objects: [],
        bounds: { x: 0, y: 0, width: 1000, height: 1000 },
      };
      this.battles.push(battle);
    }
    this.index++;
    let bytes = 0;
    if (!battle.terrain && validTerrain(s.terrain) && typeof s.terrain.name === 'string') {
      battle.terrain = s.terrain;
      battle.bounds = mapBounds({ terrain: s.terrain })!;
      bytes += Buffer.byteLength(JSON.stringify(s.terrain));
    }
    if (!battle.terrain && !battle.grid) {
      battle.grid = gridOf(s.navigationGrid);
      if (battle.grid) {
        battle.bounds = mapBounds({ navigationGrid: battle.grid })!;
        bytes += Buffer.byteLength(JSON.stringify(battle.grid));
      }
    }

    const last = battle.samples.at(-1);
    const gap = this.previous === undefined ? NaN : s.capturedAt - this.previous;
    this.previous = Number.isFinite(s.capturedAt) ? s.capturedAt : undefined;
    const time = last ? last.time + (Number.isSafeInteger(gap) && gap >= 0 ? Math.max(1, gap) : 100) : 0;
    const { self } = s.roster ?? {};
    const power = s.economy?.power;
    const sample: ReplaySample = {
      time,
      mode: s.mode,
      positions: [],
      credits: count(s.economy?.credits),
      power: power && Number.isFinite(power.generated - power.consumed) ? power.generated - power.consumed : undefined,
      units: count(self?.unitCount),
      buildings: count(self?.buildingCount),
      incomplete: self?.unitsComplete === false || self?.buildingsComplete === false || undefined,
      breakBefore: (last && (gap < 0 || gap >= 2500)) || undefined,
    };
    const heads = queues(s);
    if (last && !sample.breakBefore) {
      for (const [id, head] of heads) {
        if (typeof head === 'string' && this.heads.get(id) === null) (sample.orders ??= []).push(head);
      }
    }
    this.heads = heads;
    const before = battle.objects.length;
    const add = (
      row: Contact,
      side: ReplayObject['side'],
      building: boolean,
      slot: number,
      controlId?: string,
      produced?: boolean,
    ) => {
      if (!row?.position || !['local', 'ally', 'enemy', 'neutral'].includes(side)) return;
      const { x, y } = row.position;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      const type = typeof row.typeId === 'string' ? row.typeId : '';
      const id = typeof row.id === 'string' ? row.id : undefined;
      const player = row.playerId;
      const key = JSON.stringify([side, player, building, type, id ?? (building ? [x, y] : slot), controlId]);
      let object = this.ids.get(key);
      if (object === undefined) {
        object = battle.objects.length;
        this.ids.set(key, object);
        battle.objects.push({ id, player, controlId, type, side, building, produced });
      }
      const hp = row.health;
      const health =
        hp && hp.max > 0 && Number.isFinite(hp.current)
          ? Math.min(100, Math.max(hp.current > 0 ? 1 : 0, Math.round((100 * hp.current) / hp.max)))
          : null;
      sample.positions.push([object, Math.round(x), Math.round(y), health]);
      if (!battle.terrain && !battle.grid) {
        const b = battle.bounds;
        const left = Math.min(b.x, x - 150),
          bottom = Math.min(b.y, y - 150);
        battle.bounds = {
          x: left,
          y: bottom,
          width: Math.max(b.x + b.width, x + 150) - left,
          height: Math.max(b.y + b.height, y + 150) - bottom,
        };
      }
    };
    // Older recordings have only action handles and visible enemies.
    if (s.observedUnits?.length) {
      s.observedUnits.forEach((u, i) => {
        if (!u.contained) add(u, u.ownership, false, i, u.controlId, u.produced);
      });
    } else {
      s.units?.forEach((u, i) => add({ ...u, typeId: u.kind }, 'local', false, i, u.id));
      s.enemies?.forEach((u, i) => add(u, 'enemy', false, i));
    }
    s.buildings?.forEach((b, i) => add(b, b.ownership, true, i));
    if (!s.buildings?.length) {
      s.structures?.forEach((b, i) => add({ ...b, typeId: b.kind }, 'local', true, i));
      s.yards?.forEach((b, i) => {
        if (b.position) add({ id: b.id, position: b.position, typeId: 'construction_yard' }, 'local', true, i);
      });
    }
    if (s.observedUnits || s.units)
      sample.units ??= s.observedUnits?.length
        ? s.observedUnits.filter(u => u.ownership === 'local').length
        : (s.units?.length ?? 0);
    if (s.buildings || s.structures)
      sample.buildings ??= sample.positions.filter(
        ([key]) => battle.objects[key].side === 'local' && battle.objects[key].building,
      ).length;
    battle.samples.push(sample);
    return (
      bytes +
      Buffer.byteLength(JSON.stringify(sample)) +
      Buffer.byteLength(JSON.stringify(battle.objects.slice(before)))
    );
  }
}
