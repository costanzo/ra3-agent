import { metadataBanner } from '../../scripts/bot-metadata.mjs';
import { apiVersion, gameObject, type Snapshot } from '../../sdk/src';
import type { Recording, Step } from '../../runtime/src/bot/protocol';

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
