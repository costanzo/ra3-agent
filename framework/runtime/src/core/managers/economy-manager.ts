import type { AgentManager, ReadyFrame, WorldView } from '../contracts';
import { productionInput } from '../production-planner';

export class EconomyManager implements AgentManager {
  readonly id = 'economy';
  private sample?: WorldView;
  private input?: ReturnType<typeof productionInput>;

  onSnapshot({ world }: ReadyFrame): void {
    this.sample = world;
    this.input = productionInput(world);
  }

  production(world: WorldView): ReturnType<typeof productionInput> {
    return this.sample === world && this.input ? this.input : productionInput(world);
  }

  powerMargin(): number | undefined {
    const power = this.sample?.power;
    if (power) return power.generated - power.consumed;
  }
}
