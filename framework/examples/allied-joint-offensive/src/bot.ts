import {
  Bot,
  createWorld,
  type Action,
  type BotContext,
  type CommandResult,
  type ManagerRegistry,
  type PathManager,
  type Snapshot,
} from '@ra3-agent/sdk';
import { Air } from './air';
import { Director } from './director';
import { Economy } from './economy';
import { Harbor } from './harbor';

export default class AlliedJointOffensive extends Bot {
  private context?: BotContext;
  private path?: PathManager;
  private readonly log = (line: string) => this.context?.log(line);
  private readonly economy = new Economy(this.log);
  private readonly director = new Director(this.log);
  private readonly air = new Air(this.log);
  private readonly harbor = new Harbor(this.log);

  configureManagers(registry: ManagerRegistry) {
    this.path = registry.get('path');
  }
  onStart(context: BotContext) {
    this.context = context;
  }
  onStep(frame: Snapshot) {
    const world = createWorld(frame);
    const plan = this.director.step(frame, this.economy.lightPush, this.path);
    const air = plan.support ? this.air.step(frame, plan.support, world) : [];
    const base = this.economy.step(
      frame,
      {
        defending: plan.defending,
        naval: plan.naval,
        coast: !!plan.coast,
        reservingDock: this.harbor.reservingDock,
        airSuccess: this.air.success,
        airBlocked: this.air.blocked,
        airLosses: this.air.losses,
      },
      world,
    );
    const expansion = this.harbor.step(frame, plan.coast, this.economy.canExpand, world);
    // Keep all economic proposals eligible for arbitration and their paired receipts.
    const actions: Action[] = [...base, ...expansion];
    const assigned = new Set(actions.flatMap(a => ('unitId' in a ? [a.unitId] : [])));
    for (const a of [...air, ...plan.actions].sort((a, b) => (b.task?.priority ?? 0) - (a.task?.priority ?? 0))) {
      if (actions.length >= 128) break;
      if ('unitId' in a) {
        if (assigned.has(a.unitId) || frame.manualUnits?.includes(a.unitId)) continue;
        assigned.add(a.unitId);
      }
      actions.push(a);
    }
    return actions;
  }
  onCommandResult(result: CommandResult) {
    this.economy.feedback(result);
    this.harbor.feedback(result);
    this.director.feedback(result);
    this.air.feedback(result);
  }
}
