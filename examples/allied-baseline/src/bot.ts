import { Bot, autoReinforcement, baseDefense, compose, createWorld, scout, sentry, type Snapshot, type CommandResult, type Behavior } from '@ra3-agent/sdk';

export default class AlliedBot extends Bot {
  private tasks?: Behavior;

  onStep(snapshot: Snapshot) {
    if (!this.tasks) {
      const { self } = createWorld(snapshot);
      const base = self.mainBase ?? self.buildings.filter(item => item.constructionYard).first;
      if (!base) return;
      const { x, y } = base.position;
      this.tasks = compose(
        baseDefense(),
        autoReinforcement({ peacekeeper: 5, javelin: 3 }),
        scout([{ x: x + 300, y }, { x: x + 300, y: y + 200 }, { x, y }]),
        sentry(),
      );
    }
    return this.tasks.onStep(snapshot);
  }

  onCommandResult(result: CommandResult) {
    return this.tasks?.onCommandResult?.(result);
  }
}
