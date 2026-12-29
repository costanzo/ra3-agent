import {
  BuildOrder,
  PlacementRecovery,
  alliedProtocols,
  budget,
  canAfford,
  clearanceCost,
  createWorld,
  gameObject,
  placementCandidates,
  productionCount,
  propose,
  refinerySite,
  selectProtocol,
  unitActionReason,
  type Action,
  type CommandResult,
  type Point,
  type Producer,
  type Snapshot,
  type Structure,
  type TrainableKind,
  type World,
} from '@ra3-agent/sdk';

interface Situation {
  defending: boolean;
  coast?: boolean;
  reservingDock?: boolean;
  naval: boolean;
  airSuccess: boolean;
  airLosses: number;
  airBlocked: boolean;
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const projects: Structure[] = ['barracks', 'power_plant', 'refinery', 'war_factory', 'airfield'];
const fighter = 'AlliedFighterAircraft';
const destroyer = 'AlliedAntiNavyShipTech1';
const hydrofoil = 'AlliedAntiAirShip';
const dolphin = 'AlliedAntiNavalScout';
const tanks = new Set([
  'JapanAntiVehicleVehicleTech1',
  'JapanAntiVehicleVehicleTech1_Naval',
  'SovietAntiVehicleVehicleTech1',
  'AlliedAntiVehicleVehicleTech1',
]);

// A miner returning to a rebuilt refinery starts a new record. Never direct either working miner.
class Income {
  private readonly trips = new Map<string, { docked: boolean; rose: boolean; rounds: number; last: number }>();
  private credits?: number;

  observe(frame: Snapshot, log: (line: string) => void) {
    const credits = frame.economy.credits;
    const rose = credits !== null && this.credits !== undefined && credits > this.credits;
    this.credits = credits ?? undefined;
    const working = new Set<string>();
    const activeTrucks = new Set<string>();
    const miners = frame.observedUnits.filter(
      u =>
        u.ownership === 'local' &&
        u.id &&
        !u.contained &&
        gameObject(u.typeId)?.kind === 'AlliedMiner' &&
        (u.health?.current ?? 1) > 0 &&
        !frame.manualUnits?.includes(u.controlId ?? u.id!),
    );
    for (const b of frame.buildings) {
      if (b.ownership !== 'local' || !b.id || gameObject(b.typeId)?.kind !== 'refinery') continue;
      const nodes = frame.terrain?.landmarks?.oreNodes.filter(n => distance(refinerySite(n), b.position) <= 25);
      if (nodes?.length !== 1) continue;
      const node = nodes[0];
      for (const miner of miners) {
        const id = b.id + '/' + miner.id;
        const atOre = distance(miner.position, node) <= 55;
        let trip = this.trips.get(id);
        if (!trip) {
          if (!atOre) continue;
          trip = { docked: false, rose: false, rounds: 0, last: 0 };
          this.trips.set(id, trip);
        }
        if (distance(miner.position, b.position) <= 55) {
          trip.docked = true;
          trip.rose ||= rose;
        }
        if (atOre && trip.docked) {
          trip.last = frame.capturedAt;
          trip.rounds++;
          if (trip.rounds <= 2) {
            const balance = trip.rose ? '余额有回升' : '未见余额回升';
            log(`矿场/矿车 ${id} 完成第 ${trip.rounds} 轮，停靠期间${balance}`);
          }
          trip.docked = trip.rose = false;
        }
        if (
          trip.rounds >= 2 &&
          frame.capturedAt - trip.last <= 45000 &&
          !activeTrucks.has(miner.id!) &&
          !working.has(b.id)
        ) {
          working.add(b.id);
          activeTrucks.add(miner.id!);
        }
      }
    }
    return working.size >= 2;
  }
}

type Goal = [kind: TrainableKind, count: number];

// Check technology before reserving money. A coastal dock can have less
// clearance than the main factory, even after the upgrade has completed.
function unlocked(world: World, producer: Producer, kind: TrainableKind) {
  if (producer.costs[kind] === undefined || producer.disabledReasons?.[kind] !== undefined) return false;
  const building = world.self.buildings.items.find(b => b.id === producer.id);
  if (building?.productionOptions === undefined) return true;
  const option = building.productionOption(kind);
  if (!option || option.structure || option.disabledReason) return false;
  const req = option.requirements;
  return (
    !req ||
    (req.producerReady === true &&
      !req.missingStructures.length &&
      (req.upgrade === 'met' || (req.upgrade === 'not_required' && !gameObject(kind)?.upgrade)))
  );
}

export class Economy {
  private readonly plots = new PlacementRecovery();
  private readonly income = new Income();
  private readonly refused = new Set<string>();
  private readonly uncertain = new Map<TrainableKind, number>();
  private readonly previous = new Map<TrainableKind, ReturnType<typeof productionCount>>();
  private project?: { kind: Structure; order: BuildOrder };
  private blockedMineSince?: number;
  private waitingSince?: number;
  private researching = false;
  private clearanceAttempted = false;
  private protocolAttempted = false;
  private scouted = false;
  private airUntil = 0;
  private tankUntil = 0;
  private phase = '';
  lightPush = false;
  canExpand = false;

  constructor(private readonly log: (line: string) => void) {}

  feedback(result: CommandResult) {
    const { action, status, retryable } = result;
    if (!action.task?.id.startsWith('economy-')) return;
    if (action.type === 'build' || action.type === 'place') this.project?.order.onCommandResult(result);
    if (status === 'skipped' && retryable !== false) return;
    if (action.type === 'upgrade_clearance') {
      this.clearanceAttempted = true;
      if (status === 'unknown' || status === 'rejected') this.log('许可未确认，保留轻装甲与标枪生产');
    }
    if (action.type === 'select_protocol') this.protocolAttempted = true;
    if (action.type === 'train') {
      if (status === 'rejected' || (status === 'skipped' && retryable === false))
        this.refused.add(action.buildingId + '/' + action.kind);
      if (status === 'unknown') this.uncertain.set(action.kind, this.previous.get(action.kind)?.owned ?? 0);
      if (status === 'confirmed') {
        this.uncertain.delete(action.kind);
        if (action.kind === 'attack_dog') this.scouted = true;
      }
    }
  }

  private construct(frame: Snapshot, desired?: Structure) {
    const job = frame.yards.flatMap(y => y.queue)[0];
    // Harbor owns the shipyard's placement coordinates, retries and receipts.
    if (job && (!job.kind || !projects.includes(job.kind))) return;
    const kind = job?.kind ?? desired;
    if (!this.project?.order.committed && this.project?.kind !== kind) this.project = undefined;
    if (kind && !this.project) {
      const count = frame.structures.filter(b => b.kind === kind).length + 1;
      this.project = { kind, order: new BuildOrder([{ id: kind, kind, count, placementRecovery: this.plots }]) };
    }
    const order = this.project?.order;
    const action = order?.onStep(frame);
    if (order?.status.state === 'complete' || order?.status.reason === 'queue_disappeared') this.project = undefined;
    if (action?.type === 'place' || action?.type === 'build') return action;
  }

  private train(frame: Snapshot, world: World, goals: Goal[], reserve: number, missileFund: number) {
    if (!frame.capabilities.canTrain || frame.roster?.self.unitsComplete === false) return;
    const buildings = world.self.buildings.items;
    const shipyard = (id: string) => gameObject(buildings.find(b => b.id === id)?.typeId)?.kind === 'AlliedNavalYard';
    // One snapshot can show an empty queue before the corresponding actor appears.
    const settling = new Set<TrainableKind>();
    for (const kind of new Set([...this.previous.keys(), ...goals.map(([k]) => k)])) {
      const before = this.previous.get(kind);
      const count = productionCount(frame, kind);
      if (before && before.queued > count.queued && before.total > count.total) settling.add(kind);
      if (count.queued || count.owned > (this.uncertain.get(kind) ?? Infinity)) this.uncertain.delete(kind);
      this.previous.set(kind, count);
    }
    for (const [kind, count] of goals) {
      if (this.previous.get(kind)!.total >= count || settling.has(kind) || this.uncertain.has(kind)) continue;
      const options = frame.producers.filter(
        p => p.available && p.queue?.length === 0 && unlocked(world, p, kind) && !this.refused.has(p.id + '/' + kind),
      );
      if (kind === 'riptide') options.sort((a, b) => Number(shipyard(b.id)) - Number(shipyard(a.id)));
      for (const producer of options) {
        const floor = kind === 'javelin' ? reserve : reserve + missileFund;
        if (!canAfford(frame.economy, producer.costs[kind]!, floor)) {
          if (missileFund && kind !== 'javelin') continue;
          return;
        }
        const building = buildings.find(b => b.id === producer.id);
        // train() checks each producer's current requirements, including its local clearance.
        if (building && !building.canTrain(kind)) continue;
        return propose(
          frame,
          'economy-' + kind,
          { type: 'train', buildingId: producer.id, kind, count: 1 },
          { priority: 84, source: '补充' + gameObject(kind)?.name, reserveCredits: floor },
        );
      }
    }
  }

  step(frame: Snapshot, situation: Situation, world = createWorld(frame)): Action[] {
    this.canExpand = false;
    const actions: Action[] = [];
    const now = frame.capturedAt;
    const stable = this.income.observe(frame, this.log);
    if (!frame.yards.length && !frame.structures.length) {
      const mcv = frame.deployment?.find(u => u.available && !frame.manualUnits?.includes(u.id));
      if (mcv) {
        const deploy = { type: 'deploy', unitId: mcv.id } as const;
        if (!unitActionReason(frame, deploy))
          actions.push(propose(frame, 'economy-deploy', deploy, { priority: 98, source: '展开基地车' }));
      }
      return actions;
    }
    const enemies = frame.enemies.filter(e => (e.health?.current ?? 1) > 0);
    if (enemies.some(e => e.airborne || e.targetKind === 'aircraft')) this.airUntil = now + 30000;
    if (enemies.some(e => tanks.has(gameObject(e.typeId)?.template ?? ''))) this.tankUntil = now + 30000;
    const airThreat = now < this.airUntil;
    const armored = now < this.tankUntil;
    const air = !situation.airBlocked && situation.airLosses < 2;
    const intercept = airThreat && situation.airLosses < 2;
    const { advancedAeronautics, highTechnology } = alliedProtocols;
    if (
      !this.protocolAttempted &&
      !frame.protocols?.some(p => p.id === advancedAeronautics || p.id === highTechnology)
    ) {
      const tech = armored || !air;
      const buy = selectProtocol(frame, tech ? highTechnology : advancedAeronautics);
      if (buy)
        actions.push(propose(frame, 'economy-protocol', buy, { priority: 83, source: tech ? '高科技' : '先进航空学' }));
    }
    const { available, powerMargin } = budget(frame.economy);
    if (!frame.constructionComplete || frame.economy.inFlight) return actions;
    const count = (kind: Structure) => frame.structures.filter(s => s.kind === kind).length;
    const mines = count('refinery'),
      power = count('power_plant'),
      factory = count('war_factory'),
      airport = count('airfield');
    const yard = frame.yards.find(y => y.available && !y.queue.length);
    // The independent factory queue can train a prospector while the yard researches clearance.
    const expansionYard = yard ?? frame.yards.find(y => y.available && y.clearance === 'researching');
    const noMineSite =
      mines === 1 &&
      yard?.position &&
      frame.terrain &&
      !placementCandidates(frame, yard.position, 'refinery').some(c => !c.reason);
    if (mines === 1 && yard && (noMineSite || !yard.costs.refinery || yard.disabled?.includes('refinery'))) {
      this.blockedMineSince ??= now;
    } else if (mines !== 1 || yard) this.blockedMineSince = undefined;
    const skipMine = this.blockedMineSince !== undefined && now - this.blockedMineSince >= 12000;
    const wantsAirport =
      !airport &&
      (air || intercept) &&
      frame.yards.some(y => y.costs.airfield !== undefined && !y.disabled?.includes('airfield'));
    const next = (): Structure | undefined => {
      if (powerMargin !== undefined && powerMargin < 0) return 'power_plant';
      if (!count('barracks')) return 'barracks';
      if (!power) return 'power_plant';
      if (!mines) return 'refinery';
      if (mines < 2 && !skipMine) return 'refinery';
      if (power < 2) return 'power_plant';
      if (!factory) return 'war_factory';
    };
    const ready = frame.producers.some(p => unlocked(world, p, 'guardian'));
    const research = frame.yards.some(y => y.clearance === 'researching');
    const total = (kind: TrainableKind) => productionCount(frame, kind).total;
    const screened = total('riptide') >= 1 && total('javelin') >= 3;
    const mature = factory > 0 && (mines >= 2 || skipMine);
    const harbor = situation.coast && world.self.buildings.ofType('AlliedNavalYard').exists;
    const rushTech =
      armored && !ready && !research && !this.clearanceAttempted && screened && yard?.clearance === 'available';
    const desired = next() ?? (wantsAirport && !rushTech ? 'airfield' : undefined);
    const build = this.construct(frame, desired);
    if (build?.type === 'place') {
      actions.push(propose(frame, 'economy-base', build, { priority: 98, source: '建筑落地' }));
      return actions;
    }
    if (
      available === null ||
      powerMargin === undefined ||
      frame.producers.some(p => !p.queue || p.queue.includes(null))
    )
      return actions;
    const essential = build && (build.kind === 'power_plant' || build.kind === 'barracks' || build.kind === 'refinery');
    const short = total('javelin') < 3;
    const prices = frame.producers
      .filter(p => p.available && p.costs.javelin !== undefined && !this.refused.has(p.id + '/javelin'))
      .map(p => p.costs.javelin!);
    const missileFund = short && prices.length ? Math.min(...prices) : 0;
    // Protect the first ACV when the airfield and the factory become available together.
    const firstCar =
      !total('riptide') && build?.kind === 'airfield'
        ? (frame.producers.find(
            p =>
              p.available && !p.queue?.length && !this.refused.has(p.id + '/riptide') && p.costs.riptide !== undefined,
          )?.costs.riptide ?? 0)
        : 0;
    const floor = essential ? 0 : missileFund + firstCar;
    if (
      build &&
      canAfford(frame.economy, frame.yards.find(y => y.id === build.buildingId)?.costs[build.kind] ?? Infinity, floor)
    )
      actions.push(
        propose(frame, 'economy-base', build, {
          priority: essential ? 91 : 85,
          source: '双矿与生产线',
          reserveCredits: floor,
        }),
      );
    if (powerMargin < 0) return actions;

    // A cleared building queue or a busy factory can leave one frame with no proposals.
    // That gap must not divert the first sortie's funds into a premature clearance upgrade.
    const needsPad =
      wantsAirport && this.project?.order.status.state !== 'no_site' && this.project?.order.status.state !== 'rejected';
    const needsPlane = (air || intercept) && airport > 0 && !total('vindicator') && !total(fighter);
    const opening = total('riptide') < 2 || needsPad || needsPlane;
    const canResearch = canAfford(frame.economy, clearanceCost);
    if (!mature || ready) this.waitingSince = undefined;
    else if (research && !this.researching) this.waitingSince = now;
    else if (
      screened &&
      yard &&
      !build &&
      !needsPad &&
      (canResearch || yard.clearance !== 'available' || this.clearanceAttempted)
    )
      this.waitingSince ??= now;
    this.researching = research;
    this.lightPush = this.waitingSince !== undefined && now - this.waitingSince >= 35000;
    const upgrade =
      mature &&
      screened &&
      !ready &&
      !research &&
      !this.clearanceAttempted &&
      frame.source === 'native' &&
      frame.capabilities.canBuild &&
      yard?.clearance === 'available' &&
      !build;
    const goals: Goal[] = [];
    this.scouted ||= total('attack_dog') > 0;
    if (!this.scouted && !factory) goals.push(['attack_dog', 1]);
    if (situation.defending || armored || airThreat) goals.push(['javelin', 3]);
    goals.push(['peacekeeper', 2], ['javelin', 3], ['riptide', 1]);
    if (airThreat || this.lightPush) goals.push(['ifv', 1]);
    if (intercept) goals.push([fighter, 1]);
    if (armored) goals.push(['guardian', 2]);
    if (total(fighter)) goals.push(['riptide', 2]);
    if (air) goals.push(['vindicator', 1]);
    goals.push(['riptide', 2], ['guardian', 2], ['ifv', 1]);
    const wounded = frame.units.filter(u => u.kind === 'javelin' && u.health && u.health.current < u.health.max * 0.55);
    if (this.lightPush || armored || wounded.length >= 2) goals.push(['javelin', 5]);
    // A dock outside the yard's clearance radius may only offer tier-one ships.
    // Start its patrol even if the enemy fleet is still hidden in fog.
    if (harbor || situation.naval) {
      if (airThreat) goals.push([hydrofoil, 1]);
      goals.push([destroyer, 1], [dolphin, 1]);
      if (situation.naval) goals.push([destroyer, 2]);
      if (harbor) goals.push([hydrofoil, 1]);
    }
    if (air && situation.airSuccess && !situation.defending) goals.push(['vindicator', 2]);
    const prioritizeTech = upgrade && (!opening || armored || this.lightPush);
    const reserveMine =
      !mines &&
      yard &&
      !yard.queue.length &&
      this.project?.kind === 'refinery' &&
      this.project.order.status.state !== 'no_site'
        ? (yard.costs.refinery ?? 0)
        : 0;
    const dockFund =
      situation.reservingDock && stable && mines >= 2 && !situation.defending && !short && !harbor
        ? (expansionYard?.costs.AlliedNavalYard ?? 0)
        : 0;
    const reserve = Math.max(reserveMine, prioritizeTech ? clearanceCost : 0, dockFund);
    const train = this.train(frame, world, goals, reserve, missileFund);
    if (prioritizeTech && canResearch) {
      actions.push(
        propose(
          frame,
          'economy-clearance',
          { type: 'upgrade_clearance', buildingId: yard.id },
          { priority: 87, source: '二级盟军许可' },
        ),
      );
    }
    if (train) actions.push(train);
    const guard: Goal[] = [
      ['riptide', 1],
      ['peacekeeper', 1],
      ['javelin', 2],
    ];
    const active = [...frame.units, ...(frame.vehicles ?? [])].filter(
      u =>
        !frame.manualUnits?.includes(u.id) &&
        (!u.health || u.health.current >= u.health.max * (u.kind === 'javelin' ? 0.55 : 0.35)),
    );
    // Once the new miner is on its way do not wait for the whole column to be
    // rebuilt before using the outpost. Losing the core force used to stall it.
    const secured = guard.every(([kind, required]) => active.filter(u => u.kind === kind).length >= required);
    const clearance =
      research || ready || yard?.clearance === 'unlocked' || active.some(u => u.kind === 'guardian') || this.lightPush;
    this.canExpand =
      !harbor &&
      stable &&
      mines >= 2 &&
      !!expansionYard &&
      !build &&
      !situation.defending &&
      (!!situation.reservingDock || (!!factory && (!!airport || !air) && secured && clearance));
    const phase = this.lightPush
      ? '科技延迟，轻装守坡'
      : ready
        ? '装甲补员'
        : research
          ? '升级二级许可'
          : factory
            ? '空海牵制'
            : skipMine
              ? '矿位受阻，先出重工'
              : '双矿开局';
    if (phase !== this.phase) this.log((this.phase = phase));
    return actions;
  }
}
