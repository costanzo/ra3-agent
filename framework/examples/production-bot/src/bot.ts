import { Bot, autoReinforcement, type Snapshot } from '@ra3-agent/sdk';

export default class ProductionBot extends Bot {
  private readonly production = autoReinforcement({ peacekeeper: 6, javelin: 4 }, 500);

  onStep(world: Snapshot) {
    return this.production.onStep(world);
  }
}
