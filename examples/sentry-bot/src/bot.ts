import { Bot, baseDefense, compose, sentry, type Snapshot } from '@ra3-agent/sdk';

export default class SentryBot extends Bot {
  private readonly tasks = compose(baseDefense(), sentry());

  onStep(world: Snapshot) {
    return this.tasks.onStep(world);
  }
}
