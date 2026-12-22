import { destinationReason, movementFor, validDestination } from './unit-actions';
import { BuildOrder, type BuildStep } from './build-order';
import { budget } from './economy';
import { queryType } from './catalog';
import type { Action, Behavior, CommandResult, Location, Point, Snapshot, Structure, Unit } from './index';

export function autoReinforcement(targets: { peacekeeper: number; javelin: number }, reserve = 500): Behavior {
  return {
    onStep({ economy, producers, capabilities }) {
      if (!capabilities.canTrain || economy.inFlight || producers.some(p => p.queue === null)) return;
      const available = budget(economy, reserve).available;
      if (available === null) return;
      for (const kind of ['peacekeeper', 'javelin'] as const) {
        if (economy.owned[kind] + economy.queued[kind] >= targets[kind]) continue;
        const producer = producers.find(
          p => p.available && p.queue?.length === 0 && (p.costs[kind] ?? Infinity) <= available,
        );
        if (producer) return { type: 'train', kind, buildingId: producer.id };
      }
    },
  };
}

export function sentry(): Behavior {
  return {
    onStep: world =>
      world.units
        .filter(unit => unit.available && unit.kind !== 'attack_dog' && unit.stance && unit.stance !== 'hold_ground')
        .map(unit => ({ type: 'hold_ground' as const, unitId: unit.id })),
  };
}

export function rally(point: Point, select: (unit: Unit) => boolean = () => true): Behavior {
  return {
    onStep(world) {
      const actions: Action[] = [];
      for (const unit of world.units) {
        if (!unit.available || !select(unit)) continue;
        const action = movementFor(world, unit, point);
        if (action) actions.push(action);
      }
      return actions;
    },
  };
}

export function baseDefense(radius = 350): Behavior {
  return {
    onStep(world) {
      const base = world.buildings.find(
        building =>
          building.ownership === 'local' &&
          building.constructionYard &&
          world.enemies.some(
            enemy =>
              Math.hypot(enemy.position.x - building.position.x, enemy.position.y - building.position.y) <= radius,
          ),
      );
      if (base) return rally(base.position, unit => unit.kind !== 'attack_dog').onStep(world);
    },
  };
}

export function scout(route: readonly Point[], options: { trainIfMissing?: boolean } = {}): Behavior {
  let index = 0;
  let scoutId: string | undefined;
  return {
    onStep(world) {
      if (index >= route.length) return;
      const dogs = world.units.filter(item => item.kind === 'attack_dog');
      const observed = world.observedUnits.filter(
        item => item.ownership === 'local' && queryType(item.typeId) === 'attack_dog',
      );
      if (
        scoutId &&
        options.trainIfMissing &&
        world.roster?.self.unitsComplete &&
        world.mode === 'control' &&
        !dogs.some(dog => dog.id === scoutId) &&
        !observed.some(dog => (dog.controlId ?? dog.id) === scoutId)
      ) {
        scoutId = undefined;
      }
      if (
        options.trainIfMissing &&
        !dogs.length &&
        !observed.length &&
        world.capabilities.canTrain &&
        !world.economy.inFlight &&
        world.roster?.self.unitsComplete &&
        world.economy.complete &&
        world.economy.credits !== null &&
        world.producers.every(p => p.queue && !p.queue.includes('attack_dog') && !p.queue.includes(null))
      ) {
        const available = budget(world.economy).available;
        if (available === null) return;
        const producer = world.producers.find(
          p => p.available && !p.queue?.length && (p.costs.attack_dog ?? Infinity) <= available,
        );
        if (producer) return { type: 'train', buildingId: producer.id, kind: 'attack_dog' };
      }
      const unit = dogs.find(item => item.available && (!scoutId || item.id === scoutId));
      if (!unit) return;
      if (world.mode === 'control') scoutId = unit.id;
      const target = route[index];
      const action = movementFor(world, unit, target);
      if (action) return action;
      if (world.mode !== 'control') return;
      if (
        world.capabilities.moveTo &&
        validDestination(world, target) &&
        destinationReason(unit.position, target, unit.movement) === 'already_moving'
      )
        return;
      index++;
    },
    onCommandResult({ action, status }: CommandResult) {
      if (
        action.type === 'move' &&
        action.unitId === scoutId &&
        (status === 'rejected' || (status === 'unknown' && !action.target))
      )
        index = route.length;
    },
  };
}

type FixedStep = { kind: Structure; position: Location };

/** Steps with IDs opt into the stateful build order. Preserve legacy fixed-site semantics. */
export function opening(steps: readonly BuildStep[]): BuildOrder;
export function opening(steps: readonly FixedStep[]): Behavior;
export function opening(steps: readonly (BuildStep | FixedStep)[]): Behavior {
  if (steps.every((step): step is BuildStep => 'id' in step)) return new BuildOrder(steps);
  if (steps.some(step => 'id' in step)) throw new Error('建造步骤必须全部提供 ID');
  const fixed = steps as readonly FixedStep[];
  return {
    onStep(world: Snapshot) {
      if (!world.capabilities.canBuild) return;
      const next = fixed.find(step => !world.structures.some(item => item.kind === step.kind));
      if (!next) return;
      const yard = world.yards.find(item => item.available && item.costs[next.kind] !== undefined);
      if (!yard) return;
      const queued = yard.queue.find(item => item.kind === next.kind);
      if (yard.queue.length && !queued?.ready) return;
      return { ...next, buildingId: yard.id, type: queued?.ready ? 'place' : 'build' };
    },
  };
}
