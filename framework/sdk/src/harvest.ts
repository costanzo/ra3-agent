import type { Snapshot } from './index';
import { distance, pairedOreNode } from './resources';

export interface HarvestWarning {
  readonly truckId: string;
  readonly refineryId: string;
  readonly reason: 'center_entry' | 'center_hold' | 'outside_map';
}

interface ReturnTrip {
  refineryId: string;
  centerAt?: number;
  lastSeen: number;
  reported: Set<HarvestWarning['reason']>;
}

/** Observations only. A placement receipt and player credits cannot confirm an individual delivery. */
export class AlliedHarvestMonitor {
  private match?: string;
  private sequence = -1;
  private trips = new Map<string, ReturnTrip>();

  observe(s: Snapshot): HarvestWarning[] {
    if (s.matchId !== this.match) {
      this.trips.clear();
      this.match = s.matchId;
      this.sequence = -1;
    }
    if (s.sequence <= this.sequence) return [];
    this.sequence = s.sequence;
    const nodes = s.terrain?.landmarks?.oreNodes;
    if (!s.terrain || !nodes?.length || s.source !== 'native') {
      this.trips.clear();
      return [];
    }
    const warnings: HarvestWarning[] = [];
    const sites = s.buildings.filter(
      b => b.ownership === 'local' && b.typeId === '0x8ECE261C' && b.id && (b.health?.current ?? 1) > 0,
    );
    const seen = new Set<string>();
    for (const u of s.observedUnits) {
      const { id, position } = u;
      if (
        !id ||
        u.ownership !== 'local' ||
        u.typeId !== '0x2A196E71' ||
        u.contained ||
        (u.health?.current ?? 1) <= 0 ||
        s.manualUnits?.includes(u.controlId ?? id)
      )
        continue;
      const { x, y } = position;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      seen.add(id);
      let trip = this.trips.get(id);
      if (!trip) {
        // Only associate a truck seen at a mine paired to exactly one local site.
        const candidates = sites.filter(b => {
          const node = pairedOreNode(nodes, b.position);
          return node && distance(node, position) <= 55;
        });
        if (candidates.length !== 1 || !candidates[0].id) continue;
        trip = { refineryId: candidates[0].id, lastSeen: s.capturedAt, reported: new Set() };
        this.trips.set(id, trip);
      }
      const site = sites.find(b => b.id === trip.refineryId);
      if (!site) {
        this.trips.delete(id);
        continue;
      }
      const gap = s.capturedAt - trip.lastSeen;
      trip.lastSeen = s.capturedAt;
      if (gap > 1000 || gap < 0) trip.centerAt = undefined;
      let reason: HarvestWarning['reason'] | undefined;
      if (x < 0 || y < 0 || x > s.terrain.width || y > s.terrain.height) {
        trip.centerAt = undefined;
        reason = 'outside_map';
      } else if (distance(site.position, position) <= 2) {
        trip.centerAt ??= s.capturedAt;
        // Wall-clock observation, not evidence that simulation time advanced.
        reason = s.capturedAt - trip.centerAt >= 5000 ? 'center_hold' : 'center_entry';
      } else {
        trip.centerAt = undefined;
      }
      if (reason && !trip.reported.has(reason)) {
        trip.reported.add(reason);
        warnings.push({ truckId: id, refineryId: trip.refineryId, reason });
      }
    }
    for (const id of this.trips.keys()) if (!seen.has(id)) this.trips.delete(id);
    return warnings;
  }
}
