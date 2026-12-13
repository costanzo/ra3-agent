import { AlliedEconomy, Bot, autoReinforcement, baseDefense, canAfford, opening, propose, scout, sentry,
  type BotContext, type Snapshot, type CommandResult, type ManagerRegistry, type ActionManager } from '@ra3-agent/sdk';

const reserveCredits = 3000;

export default class AlliedBot extends Bot {
  private managers!: ManagerRegistry;
  private tasks?: ActionManager;
  private context?: BotContext;
  private lastProgress?: string;
  private lastEconomy?: string;
  private readonly economy = new AlliedEconomy({
    minimumPower: 85, maxPowerPlants: 2, refineries: 2, warFactory: true, reserveCredits,
    units: [
      { kind: 'peacekeeper', count: 6, priority: 65 },
      { kind: 'javelin', count: 4, priority: 60 },
    ],
  });
  private readonly order = opening([
    { id: 'power', kind: 'power_plant' },
    { id: 'infantry', kind: 'barracks', requires: ['power'] },
    { id: 'ore', kind: 'refinery', requires: ['infantry'] },
  ]);

  onStart(context: BotContext) { this.context = context; }

  configureManagers(managers: ManagerRegistry) {
    this.managers = managers;
  }

  async onStep(snapshot: Snapshot) {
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
      const next = this.economy.onStep(snapshot);
      if (this.lastEconomy !== this.economy.status) {
        this.lastEconomy = this.economy.status;
        this.context?.log('economy · ' + this.lastEconomy);
      }
      if (next) return next;
    }
    if (!this.tasks) {
      const buildings = this.managers.get('building');
      const base = buildings.mainBase ?? buildings.buildings.filter(item => item.constructionYard).first;
      if (!base) return;
      const { x, y } = base.position;
      const route = [{ x: x + 300, y }, { x: x + 300, y: y + 200 }, { x, y }];
      this.tasks = this.managers.get('action').add('defense', baseDefense(700), { priority: 100 });
      if (snapshot.source !== 'native') {
        this.tasks.add('reinforce', autoReinforcement({ peacekeeper: 6, javelin: 4 }, 0), { priority: 60, reserveCredits: 500 });
      }
      this.tasks.add('scout', scout(route, { trainIfMissing: true }), {
        priority: 70, reserveCredits: snapshot.source === 'native' ? reserveCredits : 500,
      })
        .add('sentry', sentry(), { priority: 30 });
    }
    const actions = await this.tasks.onStep(snapshot);
    if (snapshot.source !== 'native') return actions;
    // Only spend on a scout after the expansion and infantry goals are covered.
    return actions.filter(action => {
      if (action.type !== 'train') return true;
      const cost = snapshot.producers.find(p => p.id === action.buildingId)?.costs[action.kind];
      return this.economy.status === 'target_met' && cost !== undefined && canAfford(snapshot.economy, cost, reserveCredits);
    });
  }

  onCommandResult(result: CommandResult) {
    if (result.action.task?.id === 'opening') return this.order.onCommandResult(result);
    if (result.action.task?.id.startsWith('expand-')) return this.economy.onCommandResult(result);
    return this.tasks?.onCommandResult(result);
  }
}
