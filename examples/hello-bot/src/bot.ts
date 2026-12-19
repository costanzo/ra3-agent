import {
  Bot,
  draw,
  movementFor,
  arrivalRadius,
  type Action,
  type BotContext,
  type CommandResult,
  type Point,
  type Snapshot,
} from '@ra3-agent/sdk';

export default class HelloBot extends Bot {
  private unitId?: string;
  private stepConfirmed = false;
  private destination?: Point;
  private done = false;
  private context!: BotContext;

  onStart(context: BotContext) {
    this.context = context;
    context.log('等待可用的维和步兵');
  }

  onStep(world: Snapshot): Action | undefined {
    if (this.done) return;
    const unit = world.units.find(
      item =>
        item.available &&
        item.kind === 'peacekeeper' &&
        item.stance &&
        item.stance !== 'hold_ground' &&
        (!this.unitId || item.id === this.unitId),
    );
    if (!unit) return;
    draw(world, { type: 'circle', center: unit.position, radius: 65 });
    draw(world, { type: 'text', at: unit.position, text: 'hello-bot' });
    if (world.mode === 'control') this.unitId = unit.id;
    if (this.stepConfirmed) return { type: 'hold_ground', unitId: unit.id };
    if (this.destination || world.capabilities.moveTo) {
      const target = this.destination ?? { x: unit.position.x + 100, y: unit.position.y + 50 };
      if (world.mode === 'control') this.destination = target;
      if (!world.capabilities.moveTo) return;
      if (Math.hypot(unit.position.x - target.x, unit.position.y - target.y) > arrivalRadius) {
        return movementFor(world, unit, target);
      }
      return { type: 'hold_ground', unitId: unit.id };
    }
    return { type: 'move', unitId: unit.id, direction: 'right' };
  }

  onCommandResult(result: CommandResult) {
    this.context.log(result.id + ' · ' + result.status);
    if (result.status === 'confirmed') {
      if (result.action.type === 'move') this.stepConfirmed = !result.action.target;
      else this.done = true;
    }
    if (
      result.status === 'rejected' ||
      (result.status === 'unknown' && !(result.action.type === 'move' && result.action.target))
    ) {
      this.done = true;
    }
  }
}
