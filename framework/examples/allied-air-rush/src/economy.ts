import {
  BuildOrder,
  PlacementRecovery,
  ProductionPlan,
  budget,
  canAfford,
  placementCandidates,
  productionCount,
  propose,
  unitActionReason,
  type Action,
  type CommandResult,
  type Snapshot,
  type Structure,
} from '@ra3-agent/sdk';
import { distance } from '../../allied-infantry-rush/src/config';
import { alive, armor, type Threats } from './threats';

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
  private readonly minimum = new ProductionPlan([{ kind: 'javelin', count: 3, priority: 93 }]);
  private readonly screen = new ProductionPlan([{ kind: 'peacekeeper', count: 5, priority: 70 }]);
  private readonly navalStrike = new ProductionPlan([{ kind: 'vindicator', count: 4, priority: 81 }]);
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
      for (const plan of [
        this.dog,
        this.front,
        this.minimum,
        this.screen,
        this.missiles,
        this.air,
        this.pair,
        this.navalStrike,
        this.infantry,
        this.reinforce,
      ])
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
    const pk = productionCount(frame, 'peacekeeper').owned,
      jav = productionCount(frame, 'javelin').owned;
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
    const queue = frame.yards.flatMap(y => y.queue)[0];
    const needsSecond = count('refinery') < 2;
    const underAttack = frame.yards.some(
      y =>
        y.position &&
        frame.enemies.some(
          e =>
            alive(e) &&
            !e.airborne &&
            (e.targetKind === 'infantry' || armor(e)) &&
            distance(e.position, y.position!) < 650,
        ),
    );
    const expansionDue =
      (!mined && queue?.kind === 'refinery' && threats.productionSeen) ||
      (this.stalledSince !== undefined && now - this.stalledSince >= 15000);
    // Check the second ore axis before saving. The first site may still only be a paid queue entry.
    if (!this.expand && expansionDue && needsSecond && (mined || queue?.kind === 'refinery')) {
      this.expand = frame.yards.some(
        y =>
          y.position &&
          y.costs.refinery !== undefined &&
          placementCandidates(frame, y.position, 'refinery').filter(p => !p.reason).length >= (mined ? 1 : 2),
      );
      if (this.expand) this.log('确认二矿位置，先扩经济再补第二架');
    }
    const saving = this.expand && needsSecond && !!frame.yards.length && !underAttack;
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
    const expandWing = airSafe && !underAttack && threats.seaStalled && mined && pk >= 3 && jav >= 3;
    const aimForTwo = airSafe && (!threats.infantryOnly || threats.seaStalled);
    const lines = frame.producers.filter(p => p.costs.javelin !== undefined);
    const short = this.deployed && productionCount(frame, 'javelin').total < 3;
    // Keep the next missile team's actual price intact, even while both queues are occupied.
    const prices = lines.filter(p => p.available).map(p => p.costs.javelin!);
    const missileFund = short && prices.length ? Math.min(...prices) : 0;
    const nextProject = (): Structure | undefined => {
      if (powerMargin < 0) return 'power_plant';
      if (!count('barracks')) return 'barracks';
      if (!this.deployed && count('barracks') < 2) return 'barracks';
      if (!count('power_plant')) return 'power_plant';
      if (short && !mined) return 'refinery';
      if (
        !airfield &&
        hasAirTech &&
        airSafe &&
        frame.yards.some(y => y.costs.airfield !== undefined && !y.disabled?.includes('airfield'))
      )
        return 'airfield';
      if (!mined) return 'refinery';
      if (saving) {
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
    const expansionBlocked =
      !queue &&
      mined &&
      (order?.status.state === 'no_site' ||
        order?.status.state === 'rejected' ||
        order?.status.state === 'waiting_for_tech' ||
        order?.status.state === 'waiting_for_yard');
    if (build && (build.type === 'place' || build.type === 'build')) {
      const essential =
        build.type === 'place' ||
        !count('barracks') ||
        (build.kind === 'power_plant' && (powerMargin < 0 || !count('power_plant'))) ||
        (build.kind === 'refinery' && !mined);
      const floor = essential ? 0 : Math.max(missileFund, mined && (pk < 3 || jav < 3) ? 900 : 0);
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
    const reserve = reserveOre + missileFund;
    if (short) plans.push([this.minimum, reserveOre]);
    else if (!this.deployed || pk < 3 || jav < 3) {
      // Favor the second idle barracks for missiles. Either can cover the other queue.
      const rear = lines.length > 1 && (!lines[0].available || lines[0].queue?.length);
      plans.push([rear || (this.deployed && jav < 3) ? this.missiles : this.front, reserveOre]);
    }
    const lineOpen = airfield && frame.producers.some(p => p.costs.vindicator !== undefined);
    const flight = jets.total;
    if (lineOpen && airSafe) {
      plans.push([this.air, reserve]);
      if (aimForTwo && !underAttack && (!saving || expansionBlocked)) plans.push([this.pair, reserve]);
      if (expandWing && !saving) plans.push([this.navalStrike, Math.max(reserve, 900)]);
    }
    if (this.deployed && (mined || !frame.yards.length)) {
      const buildingMine = saving && !expansionBlocked;
      const spare =
        lineOpen && airSafe && !regrouping && !underAttack
          ? Math.max(0, (aimForTwo && !buildingMine ? 2 : 1) - flight) * 1200
          : 0;
      // Save for the second mine only once a viable ground force has been restored.
      const bank =
        buildingMine && pk >= 3 && jav >= 3 && queue?.kind !== 'refinery'
          ? (frame.yards[0]?.costs.refinery ?? 2000) +
            (desired === 'power_plant' && !queue ? (frame.yards[0]?.costs.power_plant ?? 800) : 0)
          : 0;
      const cushion = aimForTwo && lineOpen && !regrouping && !underAttack ? 400 : 0;
      if (short && missileFund) {
        // If a missile order cannot be placed, reserve its price even on a fallback screen order.
        plans.push([this.screen, missileFund + spare]);
      } else plans.push([threats.armorExpected ? this.reinforce : this.infantry, Math.max(cushion, bank) + spare]);
    }
    const mode =
      !hasAirTech || this.airUnavailable
        ? '机场不可用，地面补员'
        : !airSafe
          ? '暂停增派飞机'
          : saving && !expansionBlocked
            ? '二矿优先，保留前线补员'
            : expandWing
              ? '海上目标久攻未下，增派至四机'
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
