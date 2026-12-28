import {
  BuildOrder,
  PlacementRecovery,
  budget,
  canAfford,
  clearanceCost,
  productionCount,
  propose,
  unitActionReason,
  type Snapshot,
  type CommandResult,
  type Structure,
  type Action,
  type UnitKind,
  type VehicleKind,
} from '@ra3-agent/sdk';
import { distance } from '../../allied-infantry-rush/src/config';
import { alive, flying, tengu, tank } from './targets';

type Kind = UnitKind | VehicleKind;
type Goal = [Kind, number];

export class Economy {
  private readonly plots = new PlacementRecovery();
  private project?: { kind: Structure; order: BuildOrder };
  private readonly refused = new Set<string>();
  private queued = new Set<string>();
  private readonly attempted = new Set<string>();
  private sentDog = false;
  private airUntil = 0;
  private infantryUntil = 0;
  private armorUntil = 0;
  private blockedMineSince?: number;
  private waitingSince?: number;
  private researching = false;
  private previous = '';
  lightPush = false;

  constructor(private readonly log: (line: string) => void) {}

  feedback(result: CommandResult) {
    const { action, status, retryable } = result;
    if (action.type === 'train') {
      if (status === 'rejected' || (status === 'skipped' && retryable === false))
        this.refused.add(action.buildingId + '/' + action.kind);
      if (action.kind === 'attack_dog' && status === 'confirmed') this.sentDog = true;
    }
    if (action.type === 'build' || action.type === 'place') this.project?.order.onCommandResult(result);
    if (action.type === 'upgrade_clearance' && (status !== 'skipped' || retryable === false)) {
      this.attempted.add(action.buildingId);
      if (status === 'rejected' || status === 'unknown') this.log('二级许可未确认，保留轻装甲和标枪补员');
    }
  }

  private construction(frame: Snapshot, desired: Structure | undefined) {
    const queue = frame.yards.flatMap(y => y.queue)[0];
    const kind = queue ? queue.kind : desired;
    if (!this.project?.order.committed && this.project?.kind !== kind) this.project = undefined;
    if (kind && !this.project) {
      const count = frame.structures.filter(b => b.kind === kind).length + 1;
      this.project = { kind, order: new BuildOrder([{ id: kind, kind, count, placementRecovery: this.plots }]) };
    }
    const order = this.project?.order;
    const proposal = order?.onStep(frame);
    if (order?.status.state === 'complete' || order?.status.reason === 'queue_disappeared') this.project = undefined;
    if (proposal?.type === 'build' || proposal?.type === 'place')
      return propose(frame, 'base', proposal, {
        priority: proposal.type === 'place' ? 100 : 96,
        source: '重工开局与补建',
      });
  }

  private train(frame: Snapshot, goals: Goal[], reserve: number) {
    // A factory can report an empty queue one sample before its vehicle appears.
    // Observe every queue, even while the previous goal is already covered.
    const before = this.queued;
    this.queued = new Set(frame.producers.flatMap(p => p.queue?.filter(k => k !== null) ?? []));
    if (!frame.capabilities.canTrain) return;
    for (const [kind, count] of goals) {
      if (productionCount(frame, kind).total >= count) continue;
      if (before.has(kind) && !this.queued.has(kind)) return;
      const producer = frame.producers.find(
        p =>
          p.available && p.queue?.length === 0 && p.costs[kind] !== undefined && !this.refused.has(p.id + '/' + kind),
      );
      const cost = producer?.costs[kind];
      if (!producer || cost === undefined) continue;
      // Don't spend the next tank's money on a cheaper, lower-priority unit.
      if (!canAfford(frame.economy, cost, reserve)) return;
      return propose(
        frame,
        'train-' + kind,
        { type: 'train', count: 1, buildingId: producer.id, kind },
        { priority: 85, reserveCredits: reserve },
      );
    }
  }

  step(frame: Snapshot): Action[] {
    if (!frame.yards.length && !frame.structures.length) {
      const mcv = frame.deployment?.find(u => u.available);
      if (!mcv) return [];
      const deploy = { type: 'deploy', unitId: mcv.id } as const;
      return unitActionReason(frame, deploy) ? [] : [propose(frame, 'deploy', deploy, { priority: 100 })];
    }
    const now = frame.capturedAt;
    const { powerMargin, available } = budget(frame.economy);
    const enemies = frame.enemies.filter(alive);
    const home = frame.yards[0]?.position ?? frame.structures[0]?.position;
    const defending = !!home && enemies.some(e => distance(home, e.position) < 675);
    if (enemies.some(e => flying(e) || tengu(e))) this.airUntil = now + 30000;
    if (enemies.filter(e => e.targetKind === 'infantry').length >= 4) this.infantryUntil = now + 20000;
    if (enemies.some(tank)) this.armorUntil = now + 30000;
    const air = now < this.airUntil,
      armored = now < this.armorUntil,
      swarm = now < this.infantryUntil;
    this.sentDog ||= frame.units.some(u => u.kind === 'attack_dog');
    const count = (kind: Structure) => frame.structures.filter(s => s.kind === kind).length;
    const mines = count('refinery'),
      power = count('power_plant'),
      factory = count('war_factory');
    const ready = frame.producers.some(p => p.costs.guardian !== undefined);
    const research = frame.yards.some(y => y.clearance === 'researching');
    const yard = frame.yards.find(
      y => y.available && !y.queue.length && y.clearance === 'available' && !this.attempted.has(y.id),
    );
    if (!frame.constructionComplete || available === null || powerMargin === undefined || frame.economy.inFlight)
      return [];

    const next: Structure | undefined =
      powerMargin < 0
        ? 'power_plant'
        : !count('barracks')
          ? 'barracks'
          : !power
            ? 'power_plant'
            : !mines
              ? 'refinery'
              : !factory
                ? 'war_factory'
                : power < 2
                  ? 'power_plant'
                  : mines < 2
                    ? 'refinery'
                    : undefined;

    const actions: Action[] = [];
    const build = this.construction(frame, next);
    if (build) actions.push(build);
    if (powerMargin < 0 || frame.producers.some(p => !p.queue || p.queue.includes(null))) return actions;

    const blocked = this.project?.order.status.state;
    if (mines !== 1 || next !== 'refinery' || build || blocked === 'building') this.blockedMineSince = undefined;
    else if (blocked === 'no_site' || blocked === 'rejected' || blocked === 'waiting_for_yard')
      this.blockedMineSince ??= now;
    const mature =
      !!factory && (mines >= 2 || (this.blockedMineSince !== undefined && now - this.blockedMineSince >= 12000));
    const first = productionCount(frame, 'riptide');
    const screen = first.total > 0 && productionCount(frame, 'javelin').total >= 3;
    const upgrade = mature && !ready && !research && !!yard && screen && !build;
    if (upgrade && canAfford(frame.economy, clearanceCost))
      actions.push(
        propose(
          frame,
          'clearance',
          { type: 'upgrade_clearance', buildingId: yard.id },
          { priority: 95, source: '二级盟军许可' },
        ),
      );

    if (research && !this.researching) this.waitingSince = now;
    this.researching = research;
    if (mature && !ready) this.waitingSince ??= now;
    else this.waitingSince = undefined;
    this.lightPush = this.waitingSince !== undefined && now - this.waitingSince >= 35000;
    const stage = ready
      ? '守护者已开放'
      : this.lightPush
        ? '轻装甲推进'
        : research
          ? '正在升级二级许可'
          : mature
            ? mines >= 2
              ? '双矿转型'
              : '单矿转型'
            : factory
              ? '激流护矿'
              : '单营开局';
    if (stage !== this.previous) this.log((this.previous = stage));

    const goals: Goal[] = [];
    if (!this.sentDog && !factory) goals.push(['attack_dog', 1]);
    if (factory) goals.push(['riptide', 1]);
    if (defending || air || armored) goals.push(['javelin', 3]);
    goals.push(['peacekeeper', 2], ['javelin', 3]);
    const firstMine = !mines && frame.yards.some(y => y.available && !y.queue.length) && blocked !== 'no_site';
    // Finish the paid opening before adding nonessential units. Continue fielding
    // defenders if the second site is missing or the yard was lost.
    if (mature || defending || !frame.yards.length || ready) {
      if (air) goals.push(['ifv', 2]);
      if (swarm) goals.push(['riptide', 2]);
      if (armored) goals.push(['guardian', 3], ['javelin', 6]);
      goals.push(['guardian', 1], ['ifv', 1], ['javelin', 4], ['guardian', 3], ['peacekeeper', 3], ['javelin', 6]);
      if (this.lightPush) goals.push(['riptide', 3], ['ifv', 2]);
      else goals.push(['riptide', 2], ['guardian', armored ? 6 : 4]);
    }
    const training = this.train(frame, goals, firstMine ? 2000 : upgrade ? clearanceCost : 0);
    if (training) actions.push(training);
    return actions;
  }
}
