import {
  propose,
  unitActionReason,
  type Action,
  type Aircraft,
  type CommandResult,
  type Point,
  type Snapshot,
} from '@ra3-agent/sdk';
import { distance, harvester } from '../../allied-infantry-rush/src/config';
import { alive, antiInfantry, armor, factory, type Threats } from './threats';

type Target = Snapshot['enemies'][number] | Snapshot['buildings'][number];
const key = (e: Target) => [e.playerId, e.id].join('/');
const reloadMs = 10000;
const nearPad = 175;
interface Flight {
  target: string;
  sent: number;
  departed: boolean;
  returning: boolean;
  recalled?: number;
  arrived?: number;
}

export class AirWing {
  private readonly flights = new Map<string, Flight>();
  private readonly retry = new Map<string, number>();
  private now = 0;
  private lastLaunch = -Infinity;
  supporting = false;

  // Losing arbitration or being busy does not expend a sortie.
  feedback({ action, status, retryable }: CommandResult) {
    if (action.task?.id !== 'sortie' && action.task?.id !== 'recall') return;
    if (action.type !== 'attack' && action.type !== 'return_to_base') return;
    const id = action.unitId;
    if (status === 'rejected' || (status === 'skipped' && retryable === false)) {
      this.retry.set(id, this.now + 3000);
      return;
    }
    if (status !== 'submitted' && status !== 'unknown') return;
    if (action.type === 'return_to_base') {
      const flight = this.flights.get(id);
      if (flight) {
        flight.returning = true;
        flight.recalled = this.now;
      }
    } else {
      this.lastLaunch = this.now;
      this.flights.set(id, {
        target: action.playerId + '/' + action.targetId,
        sent: this.now,
        departed: false,
        returning: false,
      });
    }
  }

  step(frame: Snapshot, threats: Threats): Action[] {
    const now = (this.now = frame.capturedAt);
    const pads = frame.structures.filter(b => b.kind === 'airfield');
    const planes = frame.aircraft ?? [];
    const ready: Aircraft[] = [];
    const actions: Action[] = [];
    const engaged = new Set<string>();
    this.supporting = false;
    const targets: Target[] = [
      ...frame.enemies.filter(e => alive(e) && !e.airborne && e.targetKind === 'vehicle' && e.targetable !== false),
      ...frame.buildings.filter(b => b.ownership === 'enemy' && alive(b)),
    ];
    for (const id of frame.manualUnits ?? []) this.flights.delete(id);
    for (const [id, flight] of this.flights) {
      if (!pads.length || !planes.some(p => p.id === id && alive(p))) flight.arrived = undefined;
    }
    if (!pads.length) return actions;
    for (const p of planes) {
      if (!alive(p) || frame.manualUnits?.includes(p.id)) continue;
      const flight = this.flights.get(p.id);
      const docked = pads.some(
        b => distance(b.position, p.position) <= nearPad && Math.abs(b.position.z - p.position.z) < 100,
      );
      if (!flight) {
        if (
          docked &&
          p.health.current >= p.health.max * 0.3 &&
          p.available &&
          p.directAttack &&
          now >= (this.retry.get(p.id) ?? 0)
        )
          ready.push(p);
        continue;
      }
      // A submitted order proves neither takeoff nor rearming. Require an observed
      // departure followed by a continuous low-altitude stay near a friendly pad.
      if (docked && flight.departed) {
        flight.arrived ??= now;
        if (now - flight.arrived >= reloadMs) this.flights.delete(p.id);
        continue;
      }
      flight.arrived = undefined;
      if (!docked) flight.departed = true;
      const elapsed = now - flight.sent;
      if (!flight.departed && elapsed > 7000) {
        this.flights.delete(p.id);
        continue;
      }
      const target = targets.find(e => key(e) === flight.target);
      const abort =
        !target ||
        threats.unsafe(p.position, target.position) ||
        elapsed >= 30000 ||
        p.health.current < p.health.max * 0.3;
      if (abort) flight.returning = true;
      if (!flight.returning && target) {
        engaged.add(flight.target);
        if ('targetKind' in target && armor(target)) this.supporting = true;
        // The game automatically returns an empty bomber. Allow time for the pass
        // before issuing a fallback recall if it remains away from the airfield.
        if (distance(p.position, target.position) < 225) flight.returning = true;
      }
      if (
        flight.returning &&
        flight.departed &&
        abort &&
        now - (flight.recalled ?? -Infinity) > 12000 &&
        now >= (this.retry.get(p.id) ?? 0)
      ) {
        const action = { type: 'return_to_base', unitId: p.id } as const;
        if (!unitActionReason(frame, action)) actions.push(propose(frame, 'recall', action, { priority: 98 }));
      }
    }

    if (now - this.lastLaunch < 1200 || !ready.length) return actions;
    const ground = frame.units.filter(u => u.kind !== 'attack_dog' && alive(u) && !frame.manualUnits?.includes(u.id));
    const gap = (point: Point) => Math.min(Infinity, ...ground.map(u => distance(point, u.position)));
    const rank = (t: Target) => {
      if ('ownership' in t) return factory(t) ? 4 : t.constructionYard ? 6 : 7;
      if (armor(t)) return gap(t.position) < 500 ? (antiInfantry(t) ? 0 : 1) : 2;
      if (t.typeId === '0xA02E31D3') return 3;
      if (harvester(t)) return 5;
      return 8;
    };
    const choices = targets
      .filter(t => {
        if (!t.id || t.playerId === undefined || !t.health || rank(t) === 8) return false;
        if (rank(t) > 3 && targets.some(e => !('ownership' in e) && armor(e))) return false;
        if (engaged.has(key(t)) && (t.health.current < 500 || rank(t) > 1)) return false;
        // Don't spend the first pass on a mine before the enemy production line has been scouted.
        return rank(t) <= 3 || (gap(t.position) <= 430 && (!threats.armorExpected || rank(t) === 4));
      })
      .sort((a, b) => rank(a) - rank(b) || a.health!.current - b.health!.current || gap(a.position) - gap(b.position));
    for (const t of choices)
      for (const p of ready) {
        if (threats.unsafe(p.position, t.position)) continue;
        const action = {
          type: 'attack',
          unitId: p.id,
          playerId: t.playerId!,
          targetId: t.id!,
          ...('ownership' in t && { targetType: 'building' as const }),
        } as const;
        if (unitActionReason(frame, action)) continue;
        actions.push(propose(frame, 'sortie', action, { priority: rank(t) <= 1 ? 97 : 84, ttlMs: 500 }));
        return actions;
      }
    return actions;
  }
}
