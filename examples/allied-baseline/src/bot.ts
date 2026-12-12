import { Bot, autoReinforcement, baseDefense, compose, scout, sentry, type Snapshot, type CommandResult, type Behavior } from '@ra3-agent/sdk';

export default class AlliedBot extends Bot {
  private tasks?: Behavior;

  onStep(snapshot: Snapshot) {
    if (!this.tasks) {
      const base = snapshot.buildings.find(item => item.ownership === 'local' && item.constructionYard);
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
