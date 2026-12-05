import type { ScoutIntent } from './commands';
import { stepTowards } from './movement';
import { controllableUnit, type Position, type Soldier, type WorldView } from './world';

const STEP = 100;
const CONTACT_RADIUS = 300;
const MAX_DISTANCE_FROM_START = 300;
const WITHDRAW_HEALTH_RATIO = 0.4;
const UNIT_OBSERVATION_TIMEOUT_MS = 4000;

type ScoutState = 'idle' | 'waiting_for_unit' | 'patrolling' | 'returning' | 'unit_unavailable'
  | 'completed' | 'stopped' | 'manual' | 'blocked' | 'lost';
type ReturnReason = 'route_complete' | 'enemy_contact' | 'low_health';

export interface ScoutProgress {
  active: boolean;
  state: ScoutState;
  unitName: string | null;
  visited: number;
  returnReason: ReturnReason | null;
}

interface Route {
  unit: Soldier;
  points: readonly Position[];
  visited: number;
  returnReason: ReturnReason | null;
  unavailableSince?: number;
}

export class ScoutPatrol {
  private route?: Route;
  private state: ScoutState = 'idle';

  get active(): boolean {
    return this.state === 'waiting_for_unit' || this.state === 'patrolling'
      || this.state === 'returning' || this.state === 'unit_unavailable';
  }

  get assignedUnit(): string | undefined {
    return this.active ? this.route?.unit.id : undefined;
  }

  get progress(): ScoutProgress {
    return {
      active: this.active,
      state: this.state,
      unitName: this.route?.unit.name ?? null,
      visited: this.route?.visited ?? 0,
      returnReason: this.route?.returnReason ?? null,
    };
  }

  start(): void {
    this.route = undefined;
    this.state = 'waiting_for_unit';
  }

  stop(reason: 'stopped' | 'manual' | 'blocked'): void {
    if (this.active) this.state = reason;
  }

  step(world: WorldView, reserved: ReadonlySet<string>): ScoutIntent | undefined {
    if (!this.active) return;
    if (!this.route) {
      const candidates = [...(world.dedicatedScouts?.values() ?? []), ...world.soldiers.values()];
      const unit = candidates.find(candidate => !reserved.has(candidate.id)
        && (!candidate.health || candidate.health.current > candidate.health.max * WITHDRAW_HEALTH_RATIO));
      if (!unit) return;
      const { x, y } = unit.position;
      this.route = {
        unit,
        points: [{ x: x + STEP, y }, { x: x + STEP, y: y + STEP }, { x, y: y + STEP }],
        visited: 0,
        returnReason: null,
      };
    }
    const route = this.route;
    const unit = controllableUnit(world, route.unit.id);
    if (!unit) {
      route.unavailableSince ??= world.capturedAt;
      this.state = world.capturedAt - route.unavailableSince >= UNIT_OBSERVATION_TIMEOUT_MS ? 'lost' : 'unit_unavailable';
      return;
    }
    route.unavailableSince = undefined;
    if (Math.hypot(unit.position.x - route.unit.position.x, unit.position.y - route.unit.position.y) > MAX_DISTANCE_FROM_START) {
      this.stop('blocked');
      return;
    }

    if (!route.returnReason) {
      if (world.visibleEnemies.some(enemy => (
        Math.hypot(enemy.position.x - unit.position.x, enemy.position.y - unit.position.y) <= CONTACT_RADIUS
      ))) {
        route.returnReason = 'enemy_contact';
      } else if (unit.health && unit.health.current <= unit.health.max * WITHDRAW_HEALTH_RATIO) {
        route.returnReason = 'low_health';
      }
    }

    while (!route.returnReason && route.visited < route.points.length) {
      const direction = stepTowards(unit.position, route.points[route.visited]);
      if (direction) {
        this.state = 'patrolling';
        return { matchId: world.matchId, sequence: world.sequence, unitId: unit.id,
          action: { type: 'move', direction }, reason: 'scout_patrol' };
      }
      ++route.visited;
    }

    route.returnReason ??= 'route_complete';
    const direction = stepTowards(unit.position, route.unit.position);
    this.state = direction ? 'returning' : 'completed';
    if (direction) {
      return { matchId: world.matchId, sequence: world.sequence, unitId: unit.id,
        action: { type: 'move', direction }, reason: 'scout_return' };
    }
  }
}
