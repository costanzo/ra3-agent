import { metadataBanner } from '../../scripts/bot-metadata.mjs';
import { apiVersion, gameObject, type Snapshot } from '../../sdk/src';
import type { Recording, Step } from '../../runtime/src/bot/protocol';
import type { MatchMap } from '../../runtime/src/feed';

export function flatTerrain(width: number, height: number, step = 100): MatchMap['terrain'] {
  const columns = Math.ceil(width / step) + 1;
  const rows = Math.ceil(height / step) + 1;
  return {
    name: 'flat',
    width,
    height,
    step,
    columns,
    rows,
    waterHeight: 0,
    elevations: Array(columns * rows).fill(10),
  };
}

export const botBanner =
  metadataBanner({
    id: 'test',
    name: 'Test',
    version: '1.0.0',
    description: 'Worker fixture',
    apiVersion,
  }) + '\n';

export function recorded(step: Step): Recording[] {
  const { matchId, sequence, capturedAt, mode } = step.snapshot;
  return [
    step,
    {
      type: 'arbitration',
      trace: {
        matchId,
        sequence,
        validatedAt: capturedAt,
        validatedSequence: sequence,
        mode,
        elapsedMs: 0,
        candidates: [],
      },
    },
  ];
}

export function observedEnemies<T extends Snapshot['enemies'][number]>(enemies: readonly T[]) {
  return enemies.map(enemy => ({ ...enemy, ownership: 'enemy' as const, contained: false }));
}

// Supply both sides of the bridge contract when simulating controllable units.
export function battleSnapshot(frame: Omit<Snapshot, 'observedUnits'>): Snapshot {
  const units = [...frame.units, ...(frame.vehicles ?? []), ...(frame.aircraft ?? [])];
  return {
    ...frame,
    observedUnits: [
      ...units.map(unit => ({
        id: unit.id,
        controlId: unit.id,
        typeId: unit.kind,
        position: unit.position,
        health: unit.health,
        playerId: frame.roster?.self.id,
        ownership: 'local' as const,
        contained: false,
        weaponMode:
          'alternateMode' in unit && unit.alternateMode !== undefined
            ? gameObject(unit.kind)?.mode?.[unit.alternateMode ? 'alternate' : 'normal']
            : unit.weaponMode,
      })),
      ...observedEnemies(frame.enemies),
    ],
  };
}
