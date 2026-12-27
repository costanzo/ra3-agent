import type { AttackOrder } from '../../../sdk/src';
import { attackOrderReason } from '../../../sdk/src/unit-actions';
import { controllableUnit, type ReadyFrame } from './contracts';

/** Re-evaluate the actual sender and the currently visible opponent at each host boundary. */
export function checkAttack(frame: ReadyFrame, unitId: string, order: AttackOrder) {
  const { world } = frame;
  const unit = controllableUnit(world, unitId);
  return attackOrderReason(
    {
      source: world.source,
      roster: world.roster,
      capabilities: frame,
      enemies: world.visibleEnemies,
      buildings: world.buildings ?? [],
    },
    unit?.kind ? { ...unit, kind: unit.kind } : (world.aircraft?.get(unitId) ?? world.actors?.get(unitId)),
    order,
  );
}
