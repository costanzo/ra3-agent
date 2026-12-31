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
import { underway } from '../../allied-infantry-rush/src/movement';
import { alive, antiInfantry, armor, factory, infantryProducer, tengu, warrior, type Threats } from './threats';

type Target = Snapshot['enemies'][number] | Snapshot['buildings'][number];
// Other openings can choose their own support axis while sharing all flight,
// visibility, interception and retry checks. Ranks 0–3 are urgent, Infinity skips.
interface Targeting {
  rank(target: Target): number;
  gap(target: Target): number;
  track(plane: Aircraft, target: Target, phase: 'outbound' | 'pass'): void;
  stalled(): void;
}
const key = (e: Target) => [e.playerId, 'ownership' in e ? 'building' : 'unit', e.id].join('/');
const attemptKey = (plane: string, target?: string) => plane + '/' + (target ?? 'return');
const reloadMs = 10000;
const nearPad = 175;
interface Flight {
  target: string;
  sent: number;
  departed: boolean;
  phase: 'outbound' | 'pass' | 'recall';
  recalls: number;
  recalled?: number;
  arrived?: number;
  building?: Point;
  missingSince?: number;
  uncertain?: boolean;
}

export class AirWing {
  private readonly flights = new Map<string, Flight>();
  private readonly retry = new Map<string, { failures: number; after: number }>();
  private now = 0;
  private lastLaunch = -Infinity;
  private readonly pause = new Map<string, number>();
  private readonly mobileFailures = new Map<string, number>();
  private lastFailure = -Infinity;
  private quietUntil = 0;
  private sites = new Map<string, Point>();
  supporting = false;
  covering?: Point;

  constructor(private readonly log: (line: string) => void = () => {}) {}

  private failed(id: string, target: string | undefined, reason: string, retry: boolean) {
    const token = attemptKey(id, target);
    const failures = (this.retry.get(token)?.failures ?? 0) + 1;
    const delay = retry && failures < 3 ? (failures === 1 ? 3000 : 8000) : Infinity;
    this.retry.set(token, { failures, after: this.now + delay });
    this.log(
      id +
        (target ? ' 号机出击' : ' 号机返航') +
        '受阻（' +
        reason +
        '），' +
        (Number.isFinite(delay) ? delay / 1000 + ' 秒后复查' : '停止重试该指令'),
    );
  }

  private eligible(id: string, target?: string) {
    return this.now >= (this.retry.get(attemptKey(id, target))?.after ?? 0);
  }

  // Losing arbitration or being busy does not expend a sortie.
  feedback({ action, status, retryable, reason }: CommandResult) {
    if (action.task?.id !== 'sortie' && action.task?.id !== 'recall') return;
    if (action.type !== 'attack' && action.type !== 'return_to_base') return;
    const id = action.unitId;
    const target =
      action.type === 'attack' ? [action.playerId, action.targetType, action.targetId].join('/') : undefined;
    if (status === 'rejected' || (status === 'skipped' && retryable === false)) {
      if (action.type === 'attack' && action.targetType !== 'building') {
        // Avoid cycling across every Tengu after a refusal. A second plane can still cover the first.
        this.pause.set(id, this.now + 2500);
        if (this.now - this.lastFailure < 5000) this.quietUntil = this.now + 8000;
        this.lastFailure = this.now;
        this.mobileFailures.set(action.playerId + '/' + action.targetId, this.now + 2500);
      }
      this.failed(id, target, reason ?? status, retryable === true);
      return;
    }
    if (status === 'skipped' && reason === 'target_unavailable' && target) {
      // A visibility change during validation is not an attempted flight.
      const token = attemptKey(id, target);
      this.retry.set(token, { failures: this.retry.get(token)?.failures ?? 0, after: this.now + 1200 });
    }
    if (status !== 'submitted' && status !== 'unknown') return;
    if (action.type === 'return_to_base') {
      this.retry.delete(attemptKey(id));
      const flight = this.flights.get(id);
      if (flight) {
        flight.phase = 'recall';
        flight.uncertain = status === 'unknown';
        flight.recalled = this.now;
        flight.recalls++;
      }
    } else {
      this.lastLaunch = this.now;
      this.flights.set(id, {
        target: target!,
        building: this.sites.get(target!),
        recalls: 0,
        sent: this.now,
        uncertain: status === 'unknown',
        departed: false,
        phase: 'outbound',
      });
    }
  }

  step(frame: Snapshot, threats: Threats, targeting?: Targeting): Action[] {
    const now = (this.now = frame.capturedAt);
    const pads = frame.structures.filter(b => b.kind === 'airfield');
    const planes = frame.aircraft ?? [];
    const ready: Aircraft[] = [];
    const actions: Action[] = [];
    const engaged = new Set<string>();
    this.supporting = false;
    this.covering = undefined;
    const targets: Target[] = [
      ...frame.enemies.filter(
        e =>
          alive(e) &&
          e.health &&
          !e.airborne &&
          (e.targetKind === 'vehicle' || (targeting ? e.targetKind === 'infantry' : warrior(e))) &&
          e.targetable !== false,
      ),
      ...frame.buildings.filter(b => b.ownership === 'enemy' && b.health && alive(b)),
    ];
    this.sites = new Map(frame.buildings.filter(b => b.ownership === 'enemy').map(b => [key(b), b.position]));
    for (const [id, until] of this.mobileFailures) if (now >= until) this.mobileFailures.delete(id);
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
        if (docked && p.health.current >= p.health.max * 0.3 && p.available && p.directAttack) ready.push(p);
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
      if (!docked && !flight.departed) {
        flight.departed = true;
        flight.uncertain = false;
        this.retry.delete(attemptKey(p.id, flight.target));
      }
      const elapsed = now - flight.sent;
      if (!flight.departed && elapsed > 7000) {
        targeting?.stalled();
        if (targeting && flight.uncertain) continue;
        this.failed(p.id, flight.target, '未观察到离场', true);
        this.flights.delete(p.id);
        continue;
      }
      const target = targets.find(e => key(e) === flight.target);
      if (target) flight.missingSince = undefined;
      else flight.missingSince ??= now;
      // A one-sample fog boundary must not cancel an accepted building attack.
      // Never issue a new order from memory. Mobile targets and new AA abort immediately.
      const destination = target?.position ?? flight.building;
      const abort =
        !destination ||
        (!target && now - flight.missingSince! >= 600) ||
        threats.unsafe(p.position, destination) ||
        elapsed >= 30000 ||
        p.health.current < p.health.max * 0.3;
      if (abort) flight.phase = 'recall';
      if (flight.phase === 'outbound' && target) {
        engaged.add(flight.target);
        if (!('ownership' in target)) {
          if (armor(target) && distance(p.position, target.position) < 450) this.supporting = true;
          if (warrior(target) && elapsed < 8000) this.covering = target.position;
        }
        // The game automatically returns an empty bomber. Allow time for the pass
        // before issuing a fallback recall if it remains away from the airfield.
        if (distance(p.position, target.position) < 225) flight.phase = 'pass';
      }
      if (flight.departed && target && flight.phase !== 'recall') targeting?.track(p, target, flight.phase);
      if (
        flight.phase === 'recall' &&
        flight.departed &&
        !(targeting && flight.uncertain) &&
        now - (flight.recalled ?? -Infinity) > 12000 &&
        flight.recalls < 3 &&
        this.eligible(p.id)
      ) {
        const action = { type: 'return_to_base', unitId: p.id } as const;
        if (!unitActionReason(frame, action))
          actions.push(propose(frame, 'recall', action, { priority: 98, retryOnRejection: true }));
      }
    }

    if (now - this.lastLaunch < 1200 || !ready.length) return actions;
    const ground = frame.units.filter(u => u.kind !== 'attack_dog' && alive(u) && !frame.manualUnits?.includes(u.id));
    const gap = (point: Point) => Math.min(Infinity, ...ground.map(u => distance(point, u.position)));
    const local = (t: Target) => pads.some(b => distance(t.position, b.position) <= 1300);
    const vehicles = frame.enemies.filter(e => armor(e) && local(e));
    const warriors = frame.enemies.filter(e => warrior(e) && e.targetable !== false && e.health);
    const seaIndex = (t: Target) => ('ownership' in t ? threats.offshore.indexOf(t) : -1);
    const density = (t: Target) => warriors.filter(w => distance(w.position, t.position) < 120).length;
    const rank = (t: Target) => {
      if (targeting) return targeting.rank(t);
      if ('ownership' in t) {
        if (seaIndex(t) >= 0) return 7;
        if (factory(t)) return 5;
        if (infantryProducer(t)) return 6;
        return t.constructionYard ? 9 : 10;
      }
      if (armor(t)) return gap(t.position) < 500 ? (antiInfantry(t) ? 0 : 1) : 2;
      if (warrior(t) && gap(t.position) < 500 && density(t) >= 3) return 3;
      if (t.typeId === '0xA02E31D3') return 4;
      if (harvester(t)) return 8;
      return Infinity;
    };
    const choices = targets
      .map(t => ({ t, rank: rank(t), gap: targeting?.gap(t) ?? gap(t.position) }))
      .filter(({ t, rank, gap }) => {
        if (!t.id || t.playerId === undefined || !t.health || !Number.isFinite(rank)) return false;
        const sea = rank === 7;
        if (engaged.has(key(t)) && (t.health.current < 500 || (!targeting && !sea && rank > 1 && rank !== 5)))
          return false;
        if (!('ownership' in t)) {
          if (now < this.quietUntil || now < (this.mobileFailures.get(t.playerId + '/' + t.id) ?? 0)) return false;
          if (!threats.settled(t, now) || (!targeting && tengu(t) && !local(t))) return false;
          if (rank <= 3) return true;
        }
        if (targeting) return true;
        if (vehicles.length) return false;
        if (rank === 4) return true;
        if (sea) return true;
        if (threats.armorExpected && rank !== 5) return false;
        // A nearly destroyed site next to our assault team may disappear before takeoff.
        if ('ownership' in t && gap <= 215 && t.health.current <= 220) return false;
        // Once it has been scouted, pressure the fixed source of reinforcements even during a ground fallback.
        if (
          rank === 5 &&
          threats.prioritizeFactory &&
          gap > 430 &&
          (gap <= 850 || frame.enemies.some(e => tengu(e) && !local(e)))
        )
          return true;
        if (gap <= 430) return true;
        // Lead a moving column by the estimated flight time. The dog alone is not a column.
        if (rank !== 5 && rank !== 6) return false;
        const seconds = 2 + distance(ready[0].position, t.position) / 175;
        const lead = Math.min(850, 45 * seconds + 100);
        return (
          ground.filter(u => {
            const end = underway(u);
            const left = distance(u.position, t.position);
            return end && left <= lead && distance(end, t.position) < left - 60;
          }).length >= 2
        );
      })
      .sort(
        (a, b) =>
          a.rank - b.rank ||
          (a.rank === 3 ? density(b.t) - density(a.t) : 0) ||
          (a.rank === 7 ? seaIndex(a.t) - seaIndex(b.t) : 0) ||
          a.t.health!.current - b.t.health!.current ||
          a.gap - b.gap,
      );
    for (const { t, rank } of choices)
      for (const p of ready) {
        if (!('ownership' in t) && now < (this.pause.get(p.id) ?? 0)) continue;
        if (!this.eligible(p.id, key(t)) || threats.unsafe(p.position, t.position)) continue;
        const action = {
          type: 'attack',
          unitId: p.id,
          playerId: t.playerId!,
          targetId: t.id!,
          targetType: 'ownership' in t ? 'building' : 'unit',
        } as const;
        if (unitActionReason(frame, action)) continue;
        actions.push(
          propose(frame, 'sortie', action, { priority: rank <= 3 ? 97 : 84, ttlMs: 500, retryOnRejection: true }),
        );
        return actions;
      }
    return actions;
  }
}
