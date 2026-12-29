import { canTargetKamikaze } from '../../../framework/sdk/src/capabilities';
import { nativeId } from '../../../framework/sdk/src/deployment';
import type { NativeAbility, Snapshot } from './feed';

/** Use the current visible rows both when displaying choices and before manual takeover. */
export function abilityTargets(snapshot: Snapshot, actor: Snapshot['units'][number], ability?: NativeAbility) {
  if (ability?.target !== 'enemy_vehicle' && ability?.target !== 'infantry') return [];
  const infantry = ability.target === 'infantry';
  const enemies = snapshot.enemies?.flatMap(p => p.units.filter(u => u.localVisibility === 'visible')) ?? [];
  const candidates =
    infantry && ability.id === 'disguise'
      ? [...snapshot.units, ...(snapshot.allies?.flatMap(p => p.units) ?? []), ...enemies]
      : enemies;
  return candidates.filter(
    unit =>
      nativeId(unit.targetId?.toString()) &&
      unit.targetId !== actor.nativeId &&
      unit.observationId === String(unit.targetId) &&
      (unit.nativeId === undefined || unit.nativeId === unit.targetId) &&
      !unit.containment &&
      Number.isFinite(unit.health?.current) &&
      (unit.health?.current ?? 0) > 0 &&
      unit.targetKind === (infantry ? 'infantry' : 'vehicle') &&
      (ability.id !== 'kamikaze' || canTargetKamikaze(unit)),
  );
}
