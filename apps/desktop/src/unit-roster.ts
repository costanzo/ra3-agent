import type { Faction, Snapshot } from './feed';

export type UnitAvailability = 'ready' | 'contained' | 'read_only' | 'unobserved';

export interface NamedUnit {
  readonly id: string;
  readonly ownerId: number;
  readonly faction: Faction;
  readonly name: string;
  readonly typeName: string;
  readonly availability: UnitAvailability;
  readonly detailed: boolean;
  readonly present: boolean;
}

export interface NamedSquad {
  readonly id: string;
  readonly name: string;
  readonly faction: Faction;
  readonly memberIds: readonly string[];
  readonly membershipVersion: number;
}

export interface UnitRosterView {
  readonly matchId: string | null;
  readonly fresh: boolean;
  readonly units: readonly NamedUnit[];
  readonly squads: readonly NamedSquad[];
}

export function unitObservationId(unit: Snapshot['units'][number]): string | undefined {
  return unit.observationId ?? unit.nativeId?.toString() ?? unit.control?.instanceId;
}

export function namedUnitLabel(unit: Pick<NamedUnit, 'name' | 'typeName'>): string {
  return `${unit.name} · ${unit.typeName}`;
}

export const unitRosterChannels = {
  get: 'ra3:unit-roster:get',
  changed: 'ra3:unit-roster:changed',
} as const;
