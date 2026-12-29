import type { Contact, GroupCommand, GroupOrder, Point, Stance } from './index';
import type { Manager } from './managers';
import type { World, WorldUnit } from './world';
import { validGroup } from './unit-actions';

type Proposal = (GroupOrder & { unitId: string }) | undefined;

export interface ControlGroup {
  readonly number: number;
  readonly memberIds: readonly string[];
  moveTo(target: Point): Proposal;
  attackMove(target: Point): Proposal;
  attack(target: Contact & { readonly ownership?: string; readonly constructionYard?: boolean }): Proposal;
  stop(): Proposal;
  scatter(): Proposal;
  setStance(stance: Stance): Proposal;
}

/** Numbered selections belong to one match. They can overlap without claiming squad roles. */
export class GroupManager implements Manager {
  readonly id = 'groups';
  private matchId?: string;
  private readonly slots = new Map<number, { members: readonly string[]; group: ControlGroup }>();
  private readonly units = new Map<string, WorldUnit>();

  onFrame(world: World) {
    if (this.matchId !== world.game.matchId) this.onEnd();
    this.matchId = world.game.matchId;
    this.units.clear();
    for (const unit of world.self.units) {
      if (unit.controlId) this.units.set(unit.controlId, unit);
    }
    const manual = new Set(world.game.manualUnits);
    for (const [number, slot] of this.slots) {
      // An incomplete sample or a pending command must not silently shrink a selection.
      const remaining = slot.members.filter(id => {
        if (manual.has(id)) return false;
        const unit = this.units.get(id);
        return unit
          ? (unit.health?.current ?? unit.control?.health?.current ?? 1) > 0
          : world.self.unitsComplete !== true;
      });
      if (remaining.length < 2) this.remove(number);
      else if (remaining.length !== slot.members.length) slot.members = Object.freeze(remaining);
    }
  }

  create(number: number, unitIds: readonly string[]): ControlGroup | undefined {
    if (!Number.isInteger(number) || number < 0 || number > 9 || !Array.isArray(unitIds) || unitIds.length > 32) return;
    const [leader, ...members] = unitIds;
    if (!validGroup(leader, { type: 'group', members, order: { type: 'stop' } })) return;
    if (!unitIds.every(id => this.units.get(id)?.stop())) return;
    const propose = (order: GroupCommand): Proposal => {
      const slot = this.slots.get(number);
      if (!slot || slot.group !== group) return;
      const [id, ...others] = slot.members;
      if (!slot.members.every(key => this.units.get(key)?.available)) return;
      return this.units.get(id)?.group(others, order);
    };
    const group: ControlGroup = {
      number,
      get memberIds() {
        return slot.members;
      },
      moveTo: ({ x, y }) => propose({ type: 'move', target: { x, y } }),
      attackMove: ({ x, y }) => propose({ type: 'move', target: { x, y }, mode: 'attack' }),
      attack: target => {
        if (!target.id || target.playerId === undefined || (target.ownership && target.ownership !== 'enemy')) return;
        return propose({
          type: 'attack',
          targetId: target.id,
          playerId: target.playerId,
          targetType: 'constructionYard' in target ? 'building' : 'unit',
        });
      },
      stop: () => propose({ type: 'stop' }),
      scatter: () => propose({ type: 'scatter' }),
      setStance: stance => propose({ type: 'set_stance', stance }),
    };
    const slot = { group: Object.freeze(group), members: Object.freeze([...unitIds]) };
    this.slots.set(number, slot);
    return group;
  }

  get(number: number) {
    return this.slots.get(number)?.group;
  }

  remove(number: number) {
    return this.slots.delete(number);
  }

  onEnd() {
    this.matchId = undefined;
    this.slots.clear();
    this.units.clear();
  }
}
