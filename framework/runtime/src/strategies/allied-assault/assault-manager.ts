import type { CommandUpdate } from '../../command-history';
import { budget } from '../../../../sdk/src/economy';
import { attackProfile, demoRange } from '../../../../sdk/src/unit-actions';
import {
  controllableInfantry,
  type AgentManager,
  type CommandFailure,
  type FrameContext,
  type Intent,
  type Position,
  type ReadyFrame,
  type Soldier,
  type TaskUnitIntent,
  type TaskUnits,
  type TrainableUnitKind,
  type WorldView,
} from '../../core/contracts';
import { planUnitTraining } from '../../core/production-planner';
import { withinRadius } from '../../core/spatial';
import { movementStep } from '../../core/movement';

const formation = { peacekeeper: 3, javelin: 2, attack_dog: 2 } as const;
const roles = ['peacekeeper', 'javelin', 'attack_dog'] as const;
const RALLY_RADIUS = 180;
const SEARCH_RADIUS = 2500;

type Member = Soldier & { kind: TrainableUnitKind };

export class AssaultManager implements AgentManager {
  readonly id = 'assault';
  private readonly members = new Map<string, TrainableUnitKind>();
  private readonly blocked = new Set<string>();
  private readonly excludedYards = new Set<string>();
  private readonly rejectedYards = new Set<string>();
  private trainingSuspended = false;
  private rally?: Position;
  private deployed = false;
  private lastAttacker?: string;
  private next?: Intent;
  private units?: TaskUnits;

  canControl(frame: ReadyFrame): boolean {
    return frame.canControl || frame.canTrain;
  }

  squadMemberships() {
    return [{ id: this.id, memberIds: [...this.members.keys()] }];
  }

  candidate() {
    return this.next;
  }

  onFrame(context: FrameContext): void {
    const { frame, units } = context;
    this.units = units;
    this.next = undefined;
    for (const [id, kind] of this.members) {
      const soldier = controllableInfantry(frame.world, id);
      if (soldier?.kind === kind && (soldier.health?.current ?? 1) > 0) continue;
      this.members.delete(id);
      units.release(id);
    }
    const owned = this.roster(frame.world);
    const available = [...frame.world.soldiers.values(), ...(frame.world.dedicatedScouts?.values() ?? [])];
    const counts = { peacekeeper: 0, javelin: 0, attack_dog: 0 };
    for (const member of owned) counts[member.kind]++;
    for (const soldier of available) {
      const { kind, id } = soldier;
      if (
        !kind ||
        this.members.has(id) ||
        this.blocked.has(id) ||
        (soldier.health?.current ?? 1) <= 0 ||
        counts[kind] >= formation[kind] ||
        !units.claim(id)
      )
        continue;
      this.members.set(id, kind);
      counts[kind]++;
    }

    if (roles.some(kind => counts[kind] !== formation[kind])) {
      this.deployed = false;
      this.next = this.training(frame, counts);
      return;
    }
    const members = this.roster(frame.world);
    this.rally ??= members.find(unit => unit.kind === 'peacekeeper')?.position;
    this.next = this.tactics(context, members);
  }

  onTakeOver(id: string): void {
    if (this.members.delete(id)) {
      this.deployed = false;
      this.next = undefined;
    }
  }

  onBuildingTakeOver(id: string): void {
    this.excludedYards.add(id);
    if (this.next && 'buildingId' in this.next && this.next.buildingId === id) this.next = undefined;
  }

  onFailure(intent: Intent, failure: CommandFailure): void {
    if ('buildingId' in intent) {
      if (failure === 'rejected') this.rejectedYards.add(intent.buildingId);
      else this.trainingSuspended = true;
    } else if ('unitId' in intent && (intent.action.type !== 'attack' || failure === 'unknown')) {
      this.blocked.add(intent.unitId);
    }
  }

  onCommand(intent: Intent, update: CommandUpdate): void {
    if ('unitId' in intent && intent.action.type === 'attack' && update.state === 'sending')
      this.lastAttacker = intent.unitId;
  }

  onResume(): void {
    for (const id of this.members.keys()) this.units?.release(id);
    this.members.clear();
    this.rally = undefined;
    this.deployed = false;
    this.lastAttacker = undefined;
    this.next = undefined;
    this.blocked.clear();
    this.rejectedYards.clear();
    this.trainingSuspended = false;
  }

  private roster(world: WorldView): Member[] {
    return [...this.members.keys()].flatMap(id => {
      const unit = controllableInfantry(world, id);
      return unit?.kind && (unit.health?.current ?? 1) > 0 ? [{ ...unit, kind: unit.kind }] : [];
    });
  }

  private training(frame: ReadyFrame, counts: Record<TrainableUnitKind, number>): Intent | undefined {
    const { world } = frame;
    const production = world.production;
    if (!frame.canTrain || this.trainingSuspended || !production) return;
    const { available } = budget(production);
    if (available === null) return;
    for (const producer of production.producers.values()) {
      if (producer.queue === null) return;
      for (const kind of producer.queue)
        if (kind === 'peacekeeper' || kind === 'javelin' || kind === 'attack_dog') counts[kind]++;
    }
    const missing = roles.filter(kind => counts[kind] < formation[kind]);
    const plan = planUnitTraining(world, new Set([...this.excludedYards, ...this.rejectedYards]), missing, available);
    if (plan.state === 'ready') return { ...plan.intent, label: '进攻小队补员' };
  }

  private tactics({ frame, observations, canSubmit }: FrameContext, members: readonly Member[]): Intent | undefined {
    const { world } = frame;
    const mobile = members.filter(unit => !this.blocked.has(unit.id));
    const order = (unit: Member, action: TaskUnitIntent['action'], label: string): TaskUnitIntent => ({
      matchId: world.matchId,
      sequence: world.sequence,
      unitId: unit.id,
      reason: 'task',
      action,
      label,
    });
    const rally = this.rally;
    if (!this.deployed && rally) {
      const separated = members.filter(unit => !withinRadius(unit.position, rally, RALLY_RADIUS));
      for (const unit of separated) {
        if (this.blocked.has(unit.id)) continue;
        const step = movementStep(world, unit, rally, () => observations.path.nextStep(unit.position, rally));
        if (step.state === 'move') return order(unit, step.action, '进攻小队集结');
      }
      if (separated.length) return;
      this.deployed = true;
    }
    const objective = observations.targeting.select(
      mobile.map(unit => unit.position),
      SEARCH_RADIUS,
    );
    if (!objective) return;
    const infantry = observations.targeting.select([objective.position], 350, enemy => enemy.targetKind === 'infantry');
    const armor = observations.targeting.select([objective.position], 350, enemy => enemy.targetKind === 'vehicle');
    const support = members.find(unit => unit.kind === 'peacekeeper')?.position;
    const attacks: TaskUnitIntent[] = [];
    const advances: { intent: TaskUnitIntent; distance: number }[] = [];
    for (const unit of mobile) {
      const target = unit.kind === 'attack_dog' ? infantry : unit.kind === 'javelin' ? (armor ?? objective) : objective;
      const direct = frame.directAttack && (world.source !== 'native' || unit.directAttack);
      if (!direct && target && unit.stance && unit.stance !== 'aggressive') {
        return order(unit, { type: 'set_stance', stance: 'aggressive' }, '进攻小队进入交战姿态');
      }
      const destination = target?.position ?? support;
      if (!destination) continue;
      const range = target
        ? unit.directAttack
          ? attackProfile(unit, target)?.orderRange
          : demoRange[unit.kind]
        : RALLY_RADIUS;
      if (range === undefined) continue;
      if (withinRadius(unit.position, destination, range)) {
        if (direct && target) {
          const attack = order(
            unit,
            { type: 'attack', playerId: target.playerId, targetId: target.id },
            '进攻小队交战',
          );
          if (canSubmit(attack)) attacks.push(attack);
        }
        continue;
      }
      const step = movementStep(world, unit, destination, () => observations.path.nextStep(unit.position, destination));
      if (step.state === 'move')
        advances.push({
          intent: order(unit, step.action, target ? '进攻小队推进' : '警犬跟随步兵'),
          distance: Math.hypot(unit.position.x - destination.x, unit.position.y - destination.y),
        });
    }
    if (advances.length) return advances.sort((a, b) => b.distance - a.distance)[0].intent;
    if (!attacks.length) return;
    const last = attacks.findIndex(intent => intent.unitId === this.lastAttacker);
    return attacks[(last + 1) % attacks.length];
  }
}
