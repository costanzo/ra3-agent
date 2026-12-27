import type { Action, Point, Snapshot, Unit, UnitKind } from './index';
import type { Manager } from './managers';
import type { World } from './world';
import { propose } from './action-manager';
import type { PathStep } from './navigation';
import { movementFor } from './unit-actions';

export interface SquadRole {
  readonly id: string;
  readonly kind: UnitKind;
  readonly count: number;
}

export interface SquadMember {
  readonly unitId: string;
  readonly role: string;
}

interface Squad {
  roles: readonly SquadRole[];
  members: Map<string, string>;
  destination?: Point;
  retreating: boolean;
}

export type SquadRoute = (unit: Unit, target: Point, frame: Snapshot) => PathStep;

export class SquadManager implements Manager {
  readonly id = 'squad';
  private readonly squads = new Map<string, Squad>();
  private readonly owners = new Map<string, string>();
  private readonly released = new Set<string>();
  private readonly available = new Map<string, Unit>();
  private world?: World;

  onFrame(world: World) {
    if (this.world && this.world.game.matchId !== world.game.matchId) this.onEnd();
    this.world = world;
    this.available.clear();
    const local = new Map<string, Unit>();
    for (const unit of world.self.units) {
      // Keep legacy infantry squads isolated from vehicles and other actors.
      if (
        !unit.control ||
        (unit.control.kind !== 'peacekeeper' && unit.control.kind !== 'javelin' && unit.control.kind !== 'attack_dog')
      )
        continue;
      local.set(unit.control.id, unit.control);
      if (unit.available && (unit.control.health?.current ?? 1) > 0) this.available.set(unit.control.id, unit.control);
    }
    const manual = new Set(world.game.manualUnits);
    for (const [unitId, squad] of this.owners) {
      const unit = local.get(unitId);
      const group = this.require(squad);
      const role = group.roles.find(r => r.id === group.members.get(unitId));
      if (
        manual.has(unitId) ||
        (unit?.health?.current ?? 1) <= 0 ||
        (unit && unit.kind !== role?.kind) ||
        (!unit && world.self.unitsComplete === true)
      ) {
        group.members.delete(unitId);
        this.owners.delete(unitId);
      }
    }
  }

  create(id: string, roles: readonly SquadRole[]) {
    if (
      !id.trim() ||
      id.length > 90 ||
      this.squads.has(id) ||
      !roles.length ||
      new Set(roles.map(role => role.id)).size !== roles.length ||
      roles.some(role => !role.id.trim() || !Number.isSafeInteger(role.count) || role.count < 1 || role.count > 128)
    ) {
      throw new Error('无效的小队或角色 ' + id);
    }
    this.squads.set(id, { roles: roles.map(role => ({ ...role })), members: new Map(), retreating: false });
    return this;
  }

  members(id: string): readonly SquadMember[] {
    return [...this.require(id).members].map(([unitId, role]) => ({ unitId, role }));
  }

  owner(unitId: string) {
    return this.owners.get(unitId);
  }

  get memberships() {
    return [...this.squads].map(([id, squad]) => ({ id, memberIds: [...squad.members.keys()] }));
  }

  assign(id: string, roleId: string, unitId: string): boolean {
    const squad = this.require(id);
    const role = squad.roles.find(item => item.id === roleId);
    if (
      !role ||
      this.owners.has(unitId) ||
      this.released.has(unitId) ||
      this.world?.game.manualUnits?.includes(unitId) ||
      [...squad.members.values()].filter(value => value === roleId).length >= role.count
    )
      return false;
    const unit = this.available.get(unitId);
    if (!unit || unit.kind !== role.kind || (unit.health?.current ?? 1) <= 0) return false;
    squad.members.set(unitId, roleId);
    this.owners.set(unitId, id);
    return true;
  }

  reinforce(id: string) {
    const squad = this.require(id);
    for (const role of squad.roles) {
      let missing = role.count - [...squad.members.values()].filter(value => value === role.id).length;
      for (const unit of this.available.values()) {
        if (!missing) break;
        if (unit.kind === role.kind && this.assign(id, role.id, unit.id)) missing--;
      }
    }
    return this.members(id);
  }

  release(id: string, unitId: string) {
    if (!this.require(id).members.delete(unitId)) return false;
    this.owners.delete(unitId);
    this.released.add(unitId);
    return true;
  }

  /** Return an explicitly released unit to the recruitment pool. Host takeovers still apply. */
  allowRecruitment(unitId: string) {
    this.released.delete(unitId);
  }

  rally(id: string, point: Point) {
    this.setDestination(id, point, false);
  }
  retreat(id: string, point: Point) {
    this.setDestination(id, point, true);
  }

  disband(id: string) {
    const squad = this.require(id);
    for (const unitId of squad.members.keys()) this.owners.delete(unitId);
    this.squads.delete(id);
  }

  onEnd() {
    this.squads.clear();
    this.owners.clear();
    this.released.clear();
    this.available.clear();
    this.world = undefined;
  }

  moveTo(id: string, target: Point, frame: Snapshot): Action[] {
    this.rally(id, target);
    return this.movement(id, frame);
  }

  movement(id: string, frame: Snapshot, route?: SquadRoute): Action[] {
    const squad = this.require(id);
    if (!squad.destination || this.world?.game.matchId !== frame.matchId || this.world.game.sequence !== frame.sequence)
      return [];
    const result: Action[] = [];
    for (const unit of frame.units) {
      if (!squad.members.has(unit.id) || !unit.available || (unit.health?.current ?? 1) <= 0) continue;
      const action = movementFor(frame, unit, squad.destination, route);
      if (action) result.push(propose(frame, id, action, { priority: squad.retreating ? 90 : 52 }));
    }
    return result;
  }

  private require(id: string) {
    const squad = this.squads.get(id);
    if (!squad) throw new Error('小队不存在 ' + id);
    return squad;
  }

  private setDestination(id: string, point: Point, retreating: boolean) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new Error('无效的小队目的地');
    const squad = this.require(id);
    squad.destination = { x: point.x, y: point.y };
    squad.retreating = retreating;
  }
}
