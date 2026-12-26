import {
  BuildOrder,
  PlacementRecovery,
  ProductionPlan,
  budget,
  canAfford,
  productionCount,
  propose,
  unitActionReason,
  type Action,
  type CommandResult,
  type Snapshot,
  type Structure,
} from '@ra3-agent/sdk';
import { alive, type Threats } from './threats';

const line = (peacekeepers: number, javelins: number) =>
  new ProductionPlan([
    { kind: 'peacekeeper', count: peacekeepers, priority: 70 },
    { kind: 'javelin', count: javelins, priority: 70 },
  ]);

export class Base {
  private readonly plots = new PlacementRecovery();
  private project?: { kind: Structure; order: BuildOrder };
  private readonly dog = new ProductionPlan([{ kind: 'attack_dog', count: 1, priority: 92 }]);
  private readonly front = line(5, 4);
  private readonly missiles = new ProductionPlan([
    { kind: 'javelin', count: 4, priority: 85 },
    { kind: 'peacekeeper', count: 5, priority: 70 },
  ]);
  private readonly air = new ProductionPlan([{ kind: 'vindicator', count: 1, priority: 91 }]);
  private readonly pair = new ProductionPlan([{ kind: 'vindicator', count: 2, priority: 82 }]);
  private readonly infantry = line(9, 6);
  private readonly reinforce = new ProductionPlan([
    { kind: 'javelin', count: 7, priority: 76 },
    { kind: 'peacekeeper', count: 7, priority: 70 },
  ]);
  private scouted = false;
  private deployed = false;
  private lostAirframes = 0;
  private readonly seenPlanes = new Set<string>();
  private airUnavailable = false;
  private missingControlSince?: number;
  private expand = false;
  private stalledSince?: number;
  private previous = '';

  constructor(private readonly log: (text: string) => void) {}

  feedback(result: CommandResult) {
    if (result.action.task?.id === 'base') this.project?.order.onCommandResult(result);
    if (result.action.type === 'train')
      for (const plan of [this.dog, this.front, this.missiles, this.air, this.pair, this.infantry, this.reinforce])
        plan.onCommandResult(result);
  }

  step(frame: Snapshot, threats: Threats, regrouping: boolean): Action[] {
    const actions: Action[] = [];
    if (!frame.yards.length && !frame.structures.length) {
      const mcv = frame.deployment?.find(v => v.available);
      if (mcv) {
        const deploy = { type: 'deploy', unitId: mcv.id } as const;
        if (!unitActionReason(frame, deploy)) actions.push(propose(frame, 'deploy', deploy, { priority: 100 }));
      }
      return actions;
    }
    const { powerMargin, available } = budget(frame.economy);
    if (!frame.constructionComplete || available === null || powerMargin === undefined || frame.economy.inFlight)
      return actions;
    const count = (k: Structure) => frame.structures.filter(b => b.kind === k).length;
    const mined = count('refinery') > 0;
    const now = frame.capturedAt;
    const airfield = count('airfield') > 0;
    const hasAirTech = frame.yards.some(y => y.costs.airfield !== undefined) || airfield;
    if (frame.units.some(u => u.kind === 'attack_dog')) this.scouted = true;
    const pk = frame.economy.owned.peacekeeper,
      jav = frame.economy.owned.javelin;
    this.deployed ||= pk >= 5 && jav >= 4;
    for (const p of frame.aircraft ?? []) if (alive(p)) this.seenPlanes.add(p.id);
    if (frame.roster?.self.unitsComplete) {
      const owned = productionCount(frame, 'vindicator').owned;
      this.lostAirframes = Math.max(
        this.lostAirframes,
        this.seenPlanes.size - Math.max(owned, frame.aircraft?.length ?? 0),
      );
    }
    if (regrouping || threats.airDenied) this.stalledSince ??= now;
    else this.stalledSince = undefined;
    if (mined && this.stalledSince !== undefined && now - this.stalledSince >= 15000) this.expand = true;
    const jets = productionCount(frame, 'vindicator');
    if (jets.owned && !frame.aircraft?.some(p => p.directAttack)) {
      this.missingControlSince ??= now;
      if (now - this.missingControlSince >= 4000 && !this.airUnavailable) {
        this.airUnavailable = true;
        this.log('未获得轰炸机攻击权限，检查配套启动器');
      }
    } else this.missingControlSince = undefined;
    const airSafe =
      !threats.airDenied && !this.airUnavailable && this.missingControlSince === undefined && this.lostAirframes < 2;
    const aimForTwo = airSafe && !threats.infantryOnly;
    const queue = frame.yards.flatMap(y => y.queue)[0];
    const nextProject = (): Structure | undefined => {
      if (powerMargin < 0) return 'power_plant';
      if (!count('barracks')) return 'barracks';
      if (!this.deployed && count('barracks') < 2) return 'barracks';
      if (!count('power_plant')) return 'power_plant';
      if (
        !airfield &&
        hasAirTech &&
        airSafe &&
        frame.yards.some(y => y.costs.airfield !== undefined && !y.disabled?.includes('airfield'))
      )
        return 'airfield';
      if (!mined) return 'refinery';
      if (this.expand && count('refinery') < 2) {
        if (powerMargin < 50 && count('power_plant') < 2) return 'power_plant';
        return 'refinery';
      }
    };
    // Finish an existing paid job before replanning, even if the tactical situation changed.
    const desired = queue ? queue.kind : nextProject();
    if (!this.project?.order.committed && this.project?.kind !== desired) this.project = undefined;
    if (!this.project && desired) {
      this.project = {
        kind: desired,
        order: new BuildOrder([
          { id: desired, kind: desired, count: count(desired) + 1, placementRecovery: this.plots },
        ]),
      };
    }
    const order = this.project?.order;
    const build = order?.onStep(frame);
    if (order?.status.state === 'complete' || order?.status.reason === 'queue_disappeared') this.project = undefined;
    if (
      this.project?.kind === 'airfield' &&
      !queue &&
      (order?.status.state === 'no_site' || order?.status.state === 'rejected')
    ) {
      this.airUnavailable = true;
      this.project = undefined;
    }
    if (build && (build.type === 'place' || build.type === 'build')) {
      const floor =
        mined && build.type === 'build' && build.kind !== 'power_plant' && count('barracks') > 0 && (pk < 3 || jav < 3)
          ? 900
          : 0;
      if (
        build.type === 'place' ||
        canAfford(frame.economy, frame.yards.find(y => y.id === build.buildingId)?.costs[build.kind] ?? Infinity, floor)
      )
        actions.push(
          propose(frame, 'base', build, { priority: build.type === 'place' ? 100 : 95, reserveCredits: floor }),
        );
    }
    if (powerMargin < 0 || frame.producers.some(p => !p.queue || p.queue.includes(null))) return actions;

    const reserveOre = !mined && frame.yards.length && queue?.kind !== 'refinery' ? 2000 : 0;
    const plans: [ProductionPlan, number][] = [];
    if (!this.scouted && !this.deployed) plans.push([this.dog, reserveOre]);
    if (!this.deployed || pk < 3 || jav < 3) {
      const lines = frame.producers.filter(p => p.costs.javelin !== undefined);
      // Favor the second idle barracks for missiles. Either can cover the other queue.
      const rear = lines.length > 1 && (!lines[0].available || lines[0].queue?.length);
      plans.push([rear || (this.deployed && jav < 3) ? this.missiles : this.front, reserveOre]);
    }
    const lineOpen = airfield && frame.producers.some(p => p.costs.vindicator !== undefined);
    const flight = jets.total;
    if (lineOpen && airSafe) {
      plans.push([this.air, reserveOre]);
      if (aimForTwo) plans.push([this.pair, reserveOre]);
    }
    if (this.deployed && (mined || !frame.yards.length)) {
      const spare = lineOpen && airSafe && !regrouping ? Math.max(0, (aimForTwo ? 2 : 1) - flight) * 1200 : 0;
      // Save for the second mine only once a viable ground force has been restored.
      const bank =
        this.expand && count('refinery') < 2 && pk >= 3 && jav >= 3 && !queue
          ? desired === 'power_plant'
            ? 800
            : 2000
          : 0;
      const cushion = aimForTwo && lineOpen && !regrouping ? 400 : 0;
      plans.push([threats.armorExpected ? this.reinforce : this.infantry, Math.max(cushion, bank) + spare]);
    }
    const mode =
      !hasAirTech || this.airUnavailable
        ? '机场不可用，地面补员'
        : !airSafe
          ? '暂停增派飞机'
          : aimForTwo
            ? '双机支援'
            : '单机支援，增派步兵';
    if (mode !== this.previous) {
      this.log(mode);
      this.previous = mode;
    }
    for (const [plan, reserve] of plans) {
      const train = plan.onStep(frame, reserve);
      if (train) {
        actions.push(train);
        break;
      }
    }
    return actions;
  }
}
