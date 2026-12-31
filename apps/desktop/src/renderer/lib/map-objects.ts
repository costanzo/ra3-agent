import type { Feed, Snapshot } from '../../feed';
import { mapHealth } from '../../map-health';
import { unitObservationId } from '../../unit-roster';
import { maxSampleGapMs, recheckMs, scoutRadius } from './building-damage';

type Unit = Snapshot['units'][number];
type Building = NonNullable<Snapshot['buildings']>[number];
export type Marker = Pick<Unit, 'name' | 'position'> & {
  id: string;
  kind: 'unit' | 'building';
  side: 'self' | 'ally' | 'enemy' | 'remembered';
  owner: number;
  memberId?: string;
  targetId?: string;
  healthPercent?: number;
  lowHealth?: true;
  lastSeenAt?: string;
};

export type MapObjects = {
  markers: Marker[];
  units: number;
  buildings: number;
  remembered: number;
  omitted: number;
};

export const emptyMap: MapObjects = { markers: [], units: 0, buildings: 0, remembered: 0, omitted: 0 };

function site({ x, y }: Building['position']) {
  return x + ',' + y;
}

function markerId(side: Marker['side'], owner: number, kind: Marker['kind'], id: string | number) {
  return [side, owner, kind, id].join('/');
}

// Feed-scoped so sightings survive navigation, including time spent off the map.
export class MatchMapTracker {
  private matchId: string | null = null;
  private playerId?: number;
  private sequence = 0;
  private readonly sightings = new Map<string, Marker>();
  private readonly inspecting = new Map<string, number>();
  private lastSample = 0;
  private current = emptyMap;

  receive(feed: Feed): MapObjects {
    const matchId =
      feed.connection === 'connected' && feed.status.gamePhase === 'in_match' ? feed.status.matchId : null;
    const snapshot = feed.connection === 'connected' ? feed.snapshot : null;
    if (this.matchId !== matchId || (snapshot && this.playerId !== snapshot.player.id)) {
      this.matchId = matchId;
      this.playerId = snapshot?.player.id;
      this.sequence = 0;
      this.sightings.clear();
      this.inspecting.clear();
      this.current = emptyMap;
    }
    if (!matchId || snapshot?.matchId !== matchId || snapshot.freshness !== 'fresh') {
      this.inspecting.clear();
      return emptyMap;
    }
    if (snapshot.sequence <= this.sequence) return this.current;
    this.sequence = snapshot.sequence;
    this.current = this.collect(snapshot, feed.connection === 'connected' && feed.status.source === 'native');
    return this.current;
  }

  private collect(snapshot: Snapshot, native: boolean): MapObjects {
    const groups = [
      { side: 'self' as const, owner: snapshot.player.id, data: snapshot },
      ...(snapshot.allies ?? []).map(data => ({ side: 'ally' as const, owner: data.player.id, data })),
      ...(snapshot.enemies ?? []).map(data => ({ side: 'enemy' as const, owner: data.playerId, data })),
    ];
    const markers: Marker[] = [];
    const occupied = new Set<string>();
    let units = 0;
    let buildings = 0;
    let omitted = 0;
    for (const { side, owner, data } of groups) {
      const collect = (row: Unit | Building, id: string | undefined, index: number, kind: Marker['kind']) => {
        if (side === 'enemy' && row.localVisibility !== 'visible') return;
        const { name, position } = row;
        if (!position || ![position.x, position.y, position.z].every(Number.isFinite)) {
          omitted++;
          return;
        }
        const key = markerId(side, owner, kind, id ?? (kind === 'building' ? site(position) : index));
        if (kind === 'building') {
          occupied.add(site(position));
          if (side === 'enemy') {
            this.sightings.delete(key);
            this.inspecting.delete(key);
            if ((row.health?.current ?? 1) <= 0) return;
          }
          buildings++;
        } else units++;
        const marker: Marker = { id: key, name, position, side, owner, kind };
        if (kind === 'unit') {
          const unit = row as Unit;
          if (!unit.containment) Object.assign(marker, mapHealth(unit.health));
          if (side === 'self') marker.memberId = unitObservationId(unit);
          if (side === 'enemy' && (unit.health?.current ?? 0) > 0) {
            marker.targetId = native ? unit.targetId?.toString() : unit.observationId;
          }
        } else if (native && side === 'enemy' && (row.health?.current ?? 0) > 0) {
          marker.targetId = (row as Building).instanceId;
        }
        markers.push(marker);
      };
      data.units.forEach((row, index) => collect(row, row.observationId ?? row.nativeId?.toString(), index, 'unit'));
      data.buildings?.forEach((row, index) => collect(row, row.instanceId, index, 'building'));
      if (side !== 'enemy') {
        omitted +=
          Math.max(0, data.unitCount - data.units.length) +
          Math.max(0, (data.buildingCount ?? 0) - (data.buildings?.length ?? 0));
      }
    }

    const now = Date.parse(snapshot.capturedAt);
    if (!Number.isFinite(now) || now - this.lastSample > maxSampleGapMs || now < this.lastSample) {
      this.inspecting.clear();
    }
    this.lastSample = now;
    const remembered: Marker[] = [];
    for (const [id, marker] of this.sightings) {
      if (occupied.has(site(marker.position)) || this.rechecked(snapshot, marker, now)) {
        this.sightings.delete(id);
        this.inspecting.delete(id);
      } else remembered.push(marker);
    }
    for (const marker of markers) {
      if (marker.kind === 'building' && marker.side === 'enemy') {
        this.sightings.set(marker.id, {
          ...marker,
          position: { ...marker.position },
          side: 'remembered',
          lastSeenAt: snapshot.capturedAt,
        });
      }
    }
    return { markers: [...remembered, ...markers], units, buildings, remembered: remembered.length, omitted };
  }

  // No sight grid is available. Infer a revisit only from sustained close scouting
  // with a complete roster, never from a building disappearing under fog alone.
  private rechecked(snapshot: Snapshot, marker: Marker, now: number) {
    const enemy = snapshot.enemies?.find(e => e.playerId === marker.owner);
    const checked =
      Number.isFinite(now) &&
      enemy?.buildings &&
      enemy.buildingCount === enemy.buildings.length &&
      snapshot.units.some(
        unit =>
          !unit.containment &&
          (unit.health?.current ?? 1) > 0 &&
          unit.position &&
          Math.hypot(unit.position.x - marker.position.x, unit.position.y - marker.position.y) <= scoutRadius,
      ) &&
      // A matching or unidentified row with no sight still leaves the site in doubt.
      !enemy.buildings.some(
        b =>
          b.localVisibility !== 'visible' &&
          (!b.instanceId || markerId('enemy', marker.owner, 'building', b.instanceId) === marker.id),
      );
    if (!checked) {
      this.inspecting.delete(marker.id);
      return false;
    }
    const since = this.inspecting.get(marker.id) ?? now;
    this.inspecting.set(marker.id, since);
    return now - since >= recheckMs;
  }
}
