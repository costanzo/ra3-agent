import type { Action, Behavior, Point, Snapshot, Unit } from './index';
import { propose } from './action-manager';
import type { PathStep } from './navigation';
import { resourceView, distance } from './resources';
import { attackProfile, demoRange, movementFor, unitActionReason } from './unit-actions';
import type { SquadManager } from './squads';

type Enemy = Snapshot['enemies'][number];
type Mission = 'defend' | 'rally' | 'attack' | 'retreat' | 'scout' | 'hold';
export interface Sighting {
  readonly position: Point;
  readonly lastSeenAt: number;
  readonly playerId: number;
  readonly id: string;
}

/** Historical observations carry a position, never a command handle. */
export class ContactMemory {
  private readonly seen = new Map<string, Sighting>();
  private match?: string;
  private time?: number;

  constructor(private readonly ttlMs = 15000) {
    if (!Number.isFinite(ttlMs) || ttlMs < 0) throw new Error('无效的情报时限');
  }

  update(frame: Snapshot) {
    const { matchId, capturedAt } = frame;
    if (
      matchId !== this.match ||
      (this.time !== undefined && (capturedAt < this.time || capturedAt - this.time >= 2500))
    ) {
      this.clear();
    }
    this.match = matchId;
    this.time = capturedAt;
    for (const [key, sighting] of this.seen) {
      if (capturedAt - sighting.lastSeenAt >= this.ttlMs) this.seen.delete(key);
    }
    for (const { playerId, id, health, position } of frame.enemies) {
      if (playerId === undefined || !id) continue;
      const key = JSON.stringify([playerId, id]);
      if (health && health.current <= 0) this.seen.delete(key);
      else this.seen.set(key, { playerId, id, position: { x: position.x, y: position.y }, lastSeenAt: capturedAt });
    }
  }

  get sightings(): readonly Sighting[] {
    return [...this.seen.values()];
  }
  clear() {
    this.seen.clear();
    this.time = undefined;
  }
}

export interface SquadPolicy {
  readonly defenseRadius?: number;
  readonly launchSize?: number;
  readonly retreatSize?: number;
  readonly rallyRadius?: number;
  readonly sortieMs?: number;
  readonly memoryMs?: number;
  /** Return undefined to use the host's default destination movement. */
  readonly route?: (unit: Unit, target: Point, frame: Snapshot) => PathStep | undefined;
  readonly selectTarget?: (unit: Unit, visible: readonly Enemy[]) => Enemy | undefined;
  readonly objective?: (frame: Snapshot, home: Point, history: readonly Sighting[]) => Point | undefined;
  readonly stopWhen?: (frame: Snapshot) => boolean;
}

function nearest(unit: Unit, targets: readonly Enemy[]) {
  let best: Enemy | undefined;
  for (const target of targets) {
    if (unit.kind === 'attack_dog' && target.targetKind !== 'infantry') continue;
    if (!best || distance(unit.position, target.position) < distance(unit.position, best.position)) best = target;
  }
  return best;
}

function objective(frame: Snapshot, home: Point, history: readonly Sighting[]) {
  const base = frame.buildings.find(b => b.ownership === 'enemy' && b.constructionYard && (b.health?.current ?? 1) > 0);
  if (base) return base.position;
  const recent = history.filter(s => distance(s.position, home) > 700).sort((a, b) => b.lastSeenAt - a.lastSeenAt)[0];
  return recent?.position ?? resourceView(frame).enemyStarts?.[0]?.start;
}

const teams = ['defense', 'assault', 'scout'] as const;
type Team = (typeof teams)[number];

/** One campaign per Bot. The manager owns membership, the policy only proposes actions. */
export class AlliedSquads implements Behavior {
  readonly memory: ContactMemory;
  private readonly rules: Required<SquadPolicy>;
  private active = false;
  private launchedAt?: number;
  private returning = false;
  private lastReport = '';
  private match?: string;
  private patrolIndex = 0;

  constructor(
    private readonly squads: SquadManager,
    policy: SquadPolicy = {},
    private readonly log?: (line: string) => void,
  ) {
    this.rules = {
      defenseRadius: 700,
      launchSize: 4,
      retreatSize: 1,
      rallyRadius: 240,
      sortieMs: 90000,
      memoryMs: 15000,
      route: () => undefined,
      selectTarget: nearest,
      objective,
      stopWhen: () => false,
      ...policy,
    };
    const { defenseRadius, launchSize, retreatSize, rallyRadius, sortieMs, memoryMs } = this.rules;
    if (
      ![defenseRadius, rallyRadius, sortieMs].every(n => Number.isFinite(n) && n > 0) ||
      !Number.isInteger(launchSize) ||
      launchSize > 6 ||
      !Number.isInteger(retreatSize) ||
      retreatSize < 0 ||
      retreatSize >= launchSize
    )
      throw new Error('无效的小队策略');
    this.memory = new ContactMemory(memoryMs);
  }

  stop() {
    if (this.active) for (const id of teams) this.squads.disband(id);
    this.active = false;
    this.memory.clear();
    this.launchedAt = undefined;
    this.returning = false;
    this.patrolIndex = 0;
    this.lastReport = '';
  }

  private start() {
    this.squads
      .create('defense', [
        { id: 'guard', kind: 'peacekeeper', count: 2 },
        { id: 'support', kind: 'javelin', count: 2 },
      ])
      .create('assault', [
        { id: 'lead', kind: 'peacekeeper', count: 4 },
        { id: 'support', kind: 'javelin', count: 2 },
      ])
      .create('scout', [{ id: 'observer', kind: 'attack_dog', count: 1 }]);
    this.active = true;
  }

  onStep(frame: Snapshot): Action[] {
    if (this.match !== frame.matchId) {
      // The manager already dropped its old graph at the match boundary.
      this.active = false;
      this.stop();
      this.match = frame.matchId;
    }
    if (this.rules.stopWhen(frame)) {
      this.stop();
      return [];
    }
    const home =
      frame.buildings.find(b => b.ownership === 'local' && b.constructionYard)?.position ??
      frame.yards[0]?.position ??
      frame.structures[0]?.position;
    if (!home) {
      this.stop();
      return [];
    }
    if (!this.active) this.start();
    this.memory.update(frame);
    for (const id of teams) this.squads.reinforce(id);
    const live = frame.units.filter(u => (u.health?.current ?? 1) > 0);
    const group = (id: Team) => live.filter(unit => this.squads.owner(unit.id) === id);
    const visible = frame.enemies.filter(e => (e.health?.current ?? 1) > 0);
    const threats = visible.filter(enemy => distance(home, enemy.position) <= this.rules.defenseRadius);
    const destination = this.rules.objective(frame, home, this.memory.sightings);
    const assault = group('assault');
    const together = assault.every(u => distance(u.position, home) <= this.rules.rallyRadius);
    const complete = frame.roster?.self.unitsComplete !== false;
    if (
      this.launchedAt !== undefined &&
      ((complete && assault.length <= this.rules.retreatSize) ||
        frame.capturedAt - this.launchedAt >= this.rules.sortieMs ||
        (!destination && !visible.length))
    ) {
      this.launchedAt = undefined;
      this.returning = true;
    }
    if (this.returning && complete && together) this.returning = false;
    if (
      !this.returning &&
      !threats.length &&
      this.launchedAt === undefined &&
      together &&
      complete &&
      assault.length >= this.rules.launchSize &&
      (destination || visible.length)
    )
      this.launchedAt = frame.capturedAt;
    const mission: Mission = threats.length
      ? 'defend'
      : this.returning
        ? 'retreat'
        : this.launchedAt === undefined
          ? 'rally'
          : 'attack';
    const actions: Action[] = [];
    const reports: string[] = [];
    const plan = (team: Team, task: Mission, point: Point, enemies: readonly Enemy[]) => {
      const members = group(team);
      reports.push(team + '/' + task + '=' + members.map(u => u.id).join(','));
      for (const unit of members) {
        if (!unit.available) continue;
        const selected = this.rules.selectTarget(unit, enemies);
        const target =
          selected &&
          enemies.find(
            enemy =>
              enemy === selected || (selected.id && enemy.id === selected.id && enemy.playerId === selected.playerId),
          );
        const action = this.order(frame, unit, task, point, target);
        if (!action) continue;
        const priority = task === 'retreat' ? 90 : task === 'defend' ? 80 : task === 'scout' ? 40 : 50;
        actions.push(propose(frame, team, action, { priority, source: team + '/' + task }));
      }
    };
    plan('defense', threats.length ? 'defend' : 'hold', home, threats);
    plan(
      'assault',
      mission,
      mission === 'attack' && destination ? destination : home,
      mission === 'attack' ? visible : mission === 'defend' ? threats : [],
    );
    const patrol = [{ x: home.x + 300, y: home.y }, { x: home.x + 300, y: home.y + 200 }, home];
    const scout = group('scout')[0];
    if (scout && distance(scout.position, patrol[this.patrolIndex]) < 90)
      this.patrolIndex = (this.patrolIndex + 1) % patrol.length;
    plan('scout', threats.length ? 'retreat' : 'scout', threats.length ? home : patrol[this.patrolIndex], []);
    const report = reports.join(' · ');
    if (report !== this.lastReport) {
      this.log?.(report);
      this.lastReport = report;
    }
    return actions;
  }

  private order(frame: Snapshot, unit: Unit, task: Mission, point: Point, target?: Enemy): Action | undefined {
    const unitId = unit.id;
    const direct = frame.capabilities.directAttack && (frame.source !== 'native' || unit.directAttack);
    if (direct && target?.id && target.playerId !== undefined) {
      const attack = {
        type: 'attack',
        targetType: 'unit',
        unitId,
        playerId: target.playerId,
        targetId: target.id,
      } as const;
      if (!unitActionReason(frame, attack)) {
        if (task === 'defend' && unit.stance === 'guard') return { type: 'set_stance', stance: 'hold_ground', unitId };
        return attack;
      }
    }
    if (!direct && (target || task === 'attack') && unit.stance && unit.stance !== 'aggressive') {
      return { type: 'set_stance', unitId, stance: 'aggressive' };
    }
    const range = unit.directAttack ? attackProfile(unit, target)?.orderRange : demoRange[unit.kind];
    if (target && (range === undefined || distance(unit.position, target.position) <= range)) return;
    const destination = target?.position ?? point;
    const hold = task === 'hold' || task === 'rally' || task === 'retreat';
    if (hold && distance(unit.position, destination) <= this.rules.rallyRadius) {
      if (unit.kind !== 'attack_dog' && unit.stance && unit.stance !== 'hold_ground')
        return { type: 'set_stance', stance: 'hold_ground', unitId };
      return;
    }
    return movementFor(frame, unit, destination, this.rules.route);
  }
}
