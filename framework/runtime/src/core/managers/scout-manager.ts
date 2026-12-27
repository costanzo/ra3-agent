import {
  controllableInfantry,
  type AgentManager,
  type FrameContext,
  type Intent,
  type MatchObservations,
  type TaskUnits,
  type Position,
  type ScoutIntent,
  type ScoutPolicy,
  type ScoutProgress,
  type ScoutReturnReason,
  type ScoutState,
  type Soldier,
  type WorldView,
} from '../contracts';
import { directPathStep, movementStep } from '../movement';

const UNIT_OBSERVATION_TIMEOUT_MS = 4000;

interface Route {
  unit: Soldier;
  points: readonly Position[];
  visited: number;
  returnReason: ScoutReturnReason | null;
  unavailableSince?: number;
}

export class ScoutManager implements AgentManager {
  readonly id = 'scout';
  private units?: TaskUnits;
  private next?: ScoutIntent;
  private route?: Route;
  private state: ScoutState = 'idle';

  constructor(private readonly policy: ScoutPolicy) {}

  get active(): boolean {
    return (
      this.state === 'waiting_for_unit' ||
      this.state === 'patrolling' ||
      this.state === 'returning' ||
      this.state === 'unit_unavailable'
    );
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
      waypointCount: this.route?.points.length ?? 0,
      returnReason: this.route?.returnReason ?? null,
    };
  }

  start(): void {
    this.route = undefined;
    this.state = 'waiting_for_unit';
  }

  stop(reason: 'stopped' | 'manual' | 'blocked'): void {
    if (this.assignedUnit) this.units?.release(this.assignedUnit);
    if (this.active) this.state = reason;
  }

  onTakeOver(id: string): void {
    if (this.assignedUnit === id) this.stop('manual');
  }

  onFailure(intent: Intent): void {
    if ('unitId' in intent && this.assignedUnit === intent.unitId) this.stop('blocked');
  }

  onFrame({ frame: { world }, units, observations }: FrameContext): void {
    this.units = units;
    const previous = this.assignedUnit;
    this.next = this.step(world, units.reserved(), observations.intel, observations.path);
    if (previous && previous !== this.assignedUnit) units.release(previous);
    if (this.assignedUnit && !units.claim(this.assignedUnit)) this.stop('blocked');
  }

  candidate(): ScoutIntent | undefined {
    return this.active && this.next?.unitId === this.assignedUnit ? this.next : undefined;
  }

  step(
    world: WorldView,
    reserved: ReadonlySet<string>,
    intel?: MatchObservations['intel'],
    path?: MatchObservations['path'],
  ): ScoutIntent | undefined {
    if (!this.active) return;
    if (!this.route) {
      const id = this.policy.select(world, reserved);
      const unit = id && !reserved.has(id) ? controllableInfantry(world, id) : undefined;
      if (!unit) return;
      this.route = {
        unit,
        points: this.policy.waypoints(unit.position),
        visited: 0,
        returnReason: null,
      };
    }
    const route = this.route;
    const unit = controllableInfantry(world, route.unit.id);
    if (!unit) {
      route.unavailableSince ??= world.capturedAt;
      this.state =
        world.capturedAt - route.unavailableSince >= UNIT_OBSERVATION_TIMEOUT_MS ? 'lost' : 'unit_unavailable';
      return;
    }
    route.unavailableSince = undefined;
    if (
      Math.hypot(unit.position.x - route.unit.position.x, unit.position.y - route.unit.position.y) >
      this.policy.maxDistanceFromStart
    ) {
      this.stop('blocked');
      return;
    }

    route.returnReason ??= this.policy.withdraw(unit, world, intel);
    const limit = { origin: route.unit.position, radius: this.policy.maxDistanceFromStart };
    const nextStep = (target: Position) =>
      movementStep(
        world,
        unit,
        target,
        () => path?.nextStep(unit.position, target, limit) ?? directPathStep(unit.position, target),
      );

    while (!route.returnReason && route.visited < route.points.length) {
      const step = nextStep(route.points[route.visited]);
      if (step.state === 'unreachable') {
        this.stop('blocked');
        return;
      }
      if (step.state === 'moving') {
        this.state = 'patrolling';
        return;
      }
      if (step.state === 'move') {
        this.state = 'patrolling';
        return {
          matchId: world.matchId,
          sequence: world.sequence,
          unitId: unit.id,
          action: step.action,
          reason: 'scout_patrol',
        };
      }
      ++route.visited;
    }

    route.returnReason ??= 'route_complete';
    const step = nextStep(route.unit.position);
    if (step.state === 'unreachable') {
      this.stop('blocked');
      return;
    }
    this.state = step.state === 'arrived' ? 'completed' : 'returning';
    if (step.state === 'move') {
      return {
        matchId: world.matchId,
        sequence: world.sequence,
        unitId: unit.id,
        action: step.action,
        reason: 'scout_return',
      };
    }
  }
}
