import {
  BuildOrder,
  PlacementRecovery,
  propose,
  unitActionReason,
  type CommandResult,
  type Snapshot,
} from '@ra3-agent/sdk';
import { rush } from './config';

export class Barracks {
  private readonly order = new BuildOrder([
    {
      id: 'barracks',
      kind: 'barracks',
      count: rush.barracks,
      placementRecovery: new PlacementRecovery(),
    },
  ]);

  get complete() {
    return this.order.status.state === 'complete';
  }

  step(frame: Snapshot) {
    if (!frame.yards.length && !frame.structures.length && !this.complete) {
      const vehicle = frame.deployment?.find(u => u.available);
      if (!vehicle) return;
      const action = { type: 'deploy', unitId: vehicle.id } as const;
      if (!unitActionReason(frame, action)) return propose(frame, 'deploy', action, { priority: 100 });
      return;
    }
    if (this.complete || frame.economy.inFlight) return;
    const next = this.order.onStep(frame);
    if (next) return propose(frame, 'barracks', next, { priority: 100 });
  }

  feedback(result: CommandResult) {
    if (result.action.task?.id === 'barracks') this.order.onCommandResult(result);
  }
}
