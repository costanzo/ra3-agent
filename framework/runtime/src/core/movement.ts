import { destinationReason, validDestination } from '../../../sdk/src/unit-actions';
import type { MoveOrder } from '../../../sdk/src';
import type { PathStep } from '../../../sdk/src/navigation';
import type { Position, Soldier, WorldView } from './contracts';

export { directPathStep, type PathStep } from '../../../sdk/src/navigation';

export function supportsDestination(world: WorldView) {
  return world.source === 'native' ? !!world.terrain : world.source === 'demo' && !!world.navigationGrid;
}

export function movementStep(
  world: WorldView,
  unit: Soldier,
  target: Position,
  fallback: () => PathStep,
): { state: 'move'; action: MoveOrder } | { state: 'arrived' | 'unreachable' | 'moving' } {
  if (!supportsDestination(world)) {
    const step = fallback();
    return step.state === 'move' ? { state: 'move', action: { type: 'move', direction: step.direction } } : step;
  }
  if (!validDestination(world, target)) return { state: 'unreachable' };
  const reason = destinationReason(unit.position, target, world.movements?.get(unit.id));
  if (reason === 'already_arrived') return { state: 'arrived' };
  if (reason === 'already_moving') return { state: 'moving' };
  if (reason) return { state: 'unreachable' };
  return { state: 'move', action: { type: 'move', target: { x: target.x, y: target.y } } };
}
