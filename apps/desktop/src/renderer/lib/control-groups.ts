import { gameName } from '../../i18n/game';
import { tr } from '../../i18n';
import type { Snapshot } from '../../feed';
import { unitObservationId } from '../../unit-roster';
import { controlMember, type Member } from './field-order';
import type { BattleGroup } from './battle-report';

export type Selection = { slot?: number; actors: Member[] };
export type Selections = { current: Selection; saved: Map<number, Member[]> };

export function availableMembers(snapshot: Snapshot | null, native: boolean) {
  const result = new Map<string, Member>();
  for (const unit of snapshot?.units ?? []) {
    const member = controlMember(unit, native);
    if (member) result.set(member.id, member);
  }
  return result;
}

export function matchesMember(actor: Member, available: Map<string, Member>) {
  const current = available.get(actor.id);
  return current?.handle === actor.handle && current.typeId === actor.typeId;
}

// Keep missing details through a truncated sample. A destroyed unit or a
// replacement with a different control handle must never inherit a selection.
export function refreshSelections(state: Selections, snapshot: Snapshot, available: Map<string, Member>): Selections {
  const known = new Map(snapshot.units.map(u => [unitObservationId(u), u]));
  const complete = snapshot.unitCount === snapshot.units.length;
  function retain(actors: Member[]) {
    const next = actors.filter(actor => {
      const unit = known.get(actor.id);
      if (!unit) return !complete;
      return (
        (unit.health?.current ?? 1) > 0 &&
        unit.typeId === actor.typeId &&
        (!available.has(actor.id) || matchesMember(actor, available))
      );
    });
    return next.length === actors.length ? actors : next;
  }
  let saved = state.saved;
  for (const [slot, actors] of state.saved) {
    const live = retain(actors);
    if (live === actors) continue;
    if (saved === state.saved) saved = new Map(saved);
    if (live.length) saved.set(slot, live);
    else saved.delete(slot);
  }
  const current = state.current;
  const actors = retain(current.actors);
  if (saved === state.saved && current.actors === actors) return state;
  return { saved, current: { slot: actors.length ? current.slot : undefined, actors } };
}

export function selectionGroup({ slot, actors }: Selection, snapshot: Snapshot | null): BattleGroup | undefined {
  if (!actors.length || !snapshot) return;
  const ids = actors.map(a => a.id);
  const members = snapshot.units.filter(u => ids.includes(unitObservationId(u) ?? ''));
  return {
    id: 'manual/' + (slot ?? 'current'),
    slot,
    name: slot === undefined ? tr('groups.selection') : tr('groups.slot', { slot }),
    task: tr('common.manualGroups'),
    count: actors.length,
    memberIds: ids,
    members,
    unit:
      new Set(members.map(u => u.typeId)).size === 1
        ? gameName(members[0].name, members[0].typeId)
        : tr('common.mixedUnits'),
  };
}

export type ScreenPoint = { x: number; y: number };
export function inBox(start: ScreenPoint, end: ScreenPoint, p: ScreenPoint) {
  return (
    p.x >= Math.min(start.x, end.x) &&
    p.x <= Math.max(start.x, end.x) &&
    p.y >= Math.min(start.y, end.y) &&
    p.y <= Math.max(start.y, end.y)
  );
}
