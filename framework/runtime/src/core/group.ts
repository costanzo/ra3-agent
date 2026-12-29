import type { GroupOrder } from '../../../sdk/src';
import { validDestination, validGroup } from '../../../sdk/src/unit-actions';
import { checkAttack } from './attack';
import { controllableUnit, type ReadyFrame } from './contracts';

/** Validate the whole selection again at dispatch and Bridge submission. */
export function checkGroup(frame: ReadyFrame, leader: string, action: GroupOrder) {
  if (!validGroup(leader, action)) return 'invalid_request';
  if (!frame.canControl) return 'command_unavailable';
  const { order } = action;
  for (const id of [leader, ...action.members]) {
    if (order.type === 'attack') {
      const reason = checkAttack(frame, id, order);
      if (reason) return reason;
      continue;
    }
    const unit = controllableUnit(frame.world, id);
    if (!unit || (unit.health?.current ?? 1) <= 0) return 'unit_unavailable';
    if (order.type === 'set_stance' && !unit.stance) return 'stance_unavailable';
    if (order.type === 'move' && !validDestination(frame.world, order.target, id)) return 'invalid_point';
  }
}
