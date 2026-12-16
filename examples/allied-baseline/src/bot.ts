import { measure, AlliedEconomy, AlliedHarvestMonitor, AlliedSquads, Bot, ProductionPlan, opening, propose, unitActionReason,
  type Action, type BotContext, type Snapshot, type CommandResult, type ManagerRegistry } from '@ra3-agent/sdk';

const reserveCredits = 3000;

function constructionPlans(manualPlacement: boolean) {
  const order = opening([
    { id: 'power', kind: 'power_plant' },
    { id: 'infantry', kind: 'barracks', requires: ['power'] },
    { id: 'ore', kind: 'refinery', requires: ['infantry'], manualPlacement },
  ]);
  const economy = new AlliedEconomy({
    minimumPower: 85, maxPowerPlants: 2, refineries: 2, warFactory: true, reserveCredits,
    manualRefineryPlacement: manualPlacement,
    units: [
      { kind: 'peacekeeper', count: 6, priority: 65 },
      { kind: 'javelin', count: 4, priority: 60 },
    ],
  });
  return { order, economy };
}

export default class AlliedBot extends Bot {
  private readonly harvest = new AlliedHarvestMonitor();
  private squads!: AlliedSquads;
  private readonly demoProduction = new ProductionPlan([
    { kind: 'peacekeeper', count: 6, priority: 60 }, { kind: 'javelin', count: 4, priority: 60 },
    { kind: 'attack_dog', count: 1, priority: 55 },
  ], 500);
  private readonly scoutProduction = new ProductionPlan([{ kind: 'attack_dog', count: 1 }], reserveCredits);
  private context?: BotContext;
  private lastProgress?: string;
  private lastEconomy?: string;
  private plans?: ReturnType<typeof constructionPlans>;

  private logConstruction(snapshot: Snapshot, status: string) {
    if (status.endsWith('waiting_for_placement')) {
      const number = snapshot.structures.filter(b => b.kind === 'refinery').length + 1;
      this.context?.log(`第 ${number} 座精炼厂已就绪，请在游戏中吸附到空闲矿点放置`);
    } else this.context?.log(status);
  }

  onStart(context: BotContext) { this.context = context; }

  configureManagers(managers: ManagerRegistry) {
    const path = managers.get('path');
    this.squads = new AlliedSquads(managers.get('squad'), {
      defenseRadius: 700, launchSize: 4, retreatSize: 1, rallyRadius: 350,
      // Keep the old terrain route for recordings without destination orders.
      route: (unit, target, frame) => frame.capabilities.moveTo ? undefined
        : path.nextGroundStep?.(unit.position, target) ?? path.nextStep(unit.position, target),
    }, line => this.context?.log(line));
  }

  onStep(snapshot: Snapshot) {
    for (const { truckId, refineryId, reason } of this.harvest.observe(snapshot)) {
      const message = { center_entry: '返厂时进入厂中心', center_hold: '连续采样 5 秒仍在厂中心', outside_map: '位置已超出地图' };
      this.context?.log(`精炼厂 ${refineryId} · 矿车 ${truckId} · ${message[reason]}`);
    }
    const actions: Action[] = [];
    if (snapshot.source === 'native' || snapshot.capabilities.canBuild) {
      if (!this.lastProgress && !snapshot.yards.length) {
        const vehicle = snapshot.deployment?.find(mcv => mcv.available);
        if (!vehicle) return;
        const deploy = { type: 'deploy', unitId: vehicle.id } as const;
        if (!unitActionReason(snapshot, deploy)) return propose(snapshot, 'deploy', deploy, { priority: 100 });
        return;
      }
      const { order, economy } = this.plans ??= constructionPlans(snapshot.source === 'native');
      const action = measure(snapshot, 'order', () => order.onStep(snapshot));
      const { stepId, state, reason } = order.status;
      const progress = [stepId, state, reason].filter(Boolean).join(' · ');
      if (progress !== this.lastProgress) {
        this.logConstruction(snapshot, progress);
        this.lastProgress = progress;
      }
      if (action) return propose(snapshot, 'opening', action, { source: stepId, priority: 90 });
      if (state !== 'complete') return;
      const next = measure(snapshot, 'economy', () => economy.onStep(snapshot));
      if (this.lastEconomy !== economy.status) {
        this.lastEconomy = economy.status;
        this.logConstruction(snapshot, 'economy · ' + this.lastEconomy);
      }
      if (next) actions.push(next);
      else if (economy.status === 'target_met' && snapshot.roster?.self.unitsComplete
        && snapshot.producers.every(p => p.queue && !p.queue.includes(null))) {
        const scout = measure(snapshot, 'scoutProduction', () => this.scoutProduction.onStep(snapshot));
        if (scout) actions.push(scout);
      }
    } else {
      const train = measure(snapshot, 'demoProduction', () => this.demoProduction.onStep(snapshot));
      if (train) actions.push(train);
    }
    actions.push(...measure(snapshot, 'squads', () => this.squads.onStep(snapshot)));
    return actions;
  }

  onCommandResult(result: CommandResult) {
    if (result.action.task?.id === 'opening') return this.plans?.order.onCommandResult(result);
    if (result.action.task?.id.startsWith('expand-')) return this.plans?.economy.onCommandResult(result);
  }

  onEnd() { this.squads?.stop(); }
}
