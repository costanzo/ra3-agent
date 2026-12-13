import { Bot, autoReinforcement, baseDefense, opening, propose, scout, sentry,
  type BotContext, type Snapshot, type CommandResult, type ManagerRegistry, type ActionManager } from '@ra3-agent/sdk';

export default class AlliedBot extends Bot {
  private managers!: ManagerRegistry;
  private tasks?: ActionManager;
  private context?: BotContext;
  private lastProgress?: string;
  private readonly order = opening([
    { id: 'power', kind: 'power_plant' },
    { id: 'infantry', kind: 'barracks', requires: ['power'] },
    { id: 'ore', kind: 'refinery', requires: ['infantry'] },
  ]);

  onStart(context: BotContext) { this.context = context; }

  configureManagers(managers: ManagerRegistry) {
    this.managers = managers;
  }

  onStep(snapshot: Snapshot) {
    if (snapshot.source === 'native' && (snapshot.yards.length || this.lastProgress)) {
      const action = this.order.onStep(snapshot);
      const { stepId, state, reason } = this.order.status;
      const progress = [stepId, state, reason].filter(Boolean).join(' · ');
      if (progress !== this.lastProgress) {
        this.context?.log(progress);
        this.lastProgress = progress;
      }
      if (action) return propose(snapshot, 'opening', action, { source: this.order.status.stepId, priority: 90 });
      if (this.order.status.state !== 'complete') return;
    }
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
    if (result.action.task?.id === 'opening') return this.order.onCommandResult(result);
    return this.tasks?.onCommandResult(result);
  }
}
