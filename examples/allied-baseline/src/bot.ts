import { Bot, autoReinforcement, baseDefense, scout, sentry,
  type Snapshot, type CommandResult, type ManagerRegistry, type ActionManager } from '@ra3-agent/sdk';

export default class AlliedBot extends Bot {
  private managers!: ManagerRegistry;
  private tasks?: ActionManager;

  configureManagers(managers: ManagerRegistry) {
    this.managers = managers;
  }

  onStep(snapshot: Snapshot) {
    if (!this.tasks) {
      const buildings = this.managers.get('building');
      const base = buildings.mainBase ?? buildings.buildings.filter(item => item.constructionYard).first;
      if (!base) return;
      const { x, y } = base.position;
      const route = [{ x: x + 300, y }, { x: x + 300, y: y + 200 }, { x, y }];
      this.tasks = this.managers.get('action')
        .add('defense', baseDefense(700), { priority: 100 })
        .add('reinforce', autoReinforcement({ peacekeeper: 6, javelin: 4 }, 0), { priority: 60, reserveCredits: 500 })
        .add('scout', scout(route, { trainIfMissing: true }), { priority: 70, reserveCredits: 500 })
        .add('sentry', sentry(), { priority: 30 });
    }
    return this.tasks.onStep(snapshot);
  }

  onCommandResult(result: CommandResult) {
    return this.tasks?.onCommandResult(result);
  }
}
