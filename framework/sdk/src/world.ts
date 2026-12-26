import type { Contact, Health, PlayerInfo, Point, Snapshot, Unit } from './index';
import type { ProtocolView } from './protocols';
import { Collection } from './collection';
import { queryType } from './catalog';
import { moveTo } from './unit-actions';

export type Position = Point;
type Observation = Readonly<Snapshot['observedUnits'][number]>;
type Ownership = Observation['ownership'];

export type WorldUnit = Observation & {
  readonly healthPercentage?: number;
} & (
    | { readonly available: true; readonly control: Unit; moveTo(target: Point): ReturnType<typeof moveTo> }
    | { readonly available: false; readonly control?: Unit }
  );

export type Building = Readonly<Snapshot['buildings'][number]> & {
  readonly available: boolean;
  readonly healthPercentage?: number;
};

interface Objects {
  readonly units: Collection<WorldUnit>;
  readonly buildings: Collection<Building>;
}

export interface Player extends Objects, Omit<PlayerInfo, 'id'> {
  readonly id?: number;
  readonly ownership: Ownership;
  readonly mainBase?: Building;
}

export interface PlayerGroup extends Objects {
  readonly players: readonly Player[];
  readonly rosterKnown: boolean;
}

export interface World {
  readonly game: Pick<
    Snapshot,
    'source' | 'matchId' | 'sequence' | 'capturedAt' | 'mode' | 'capabilities' | 'manualUnits'
  >;
  readonly self: Player &
    ProtocolView & {
      readonly economy: Snapshot['economy'];
      readonly production: Pick<Snapshot, 'producers' | 'yards' | 'structures' | 'constructionComplete'>;
    };
  readonly allies: PlayerGroup;
  readonly enemies: PlayerGroup;
  readonly neutral: {
    readonly buildings: Collection<Building>;
    readonly buildingCount?: number;
    readonly buildingsComplete?: boolean;
  };
  readonly map: Pick<Snapshot, 'navigationGrid' | 'terrain'>;
  player(id: number): Player | undefined;
}

function healthPercentage(health?: Health) {
  if (!health || !Number.isFinite(health.max) || health.max <= 0 || !Number.isFinite(health.current)) return;
  return Math.max(0, Math.min(1, health.current / health.max));
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}

function worldUnits(snapshot: Snapshot): WorldUnit[] {
  const handles = new Map(snapshot.units.map(unit => [unit.id, unit]));
  const rows = [...snapshot.observedUnits];
  // The two enemy lists describe the same contacts, including contacts without IDs.
  if (!rows.some(row => row.ownership === 'enemy')) {
    for (const enemy of snapshot.enemies) rows.push({ ...enemy, ownership: 'enemy', contained: false });
  }
  if (!rows.some(row => row.ownership === 'local')) {
    for (const unit of snapshot.units)
      rows.push({
        ownership: 'local',
        playerId: snapshot.roster?.self.id,
        contained: false,
        id: unit.id,
        controlId: unit.id,
        position: unit.position,
        health: unit.health,
        typeId: unit.kind,
      });
  }
  return rows.map((row): WorldUnit => {
    // Pre-roster recordings only had the observation ID and type to match on.
    const id = row.controlId ?? (!snapshot.roster ? row.id : undefined);
    const candidate = row.ownership === 'local' && !row.contained && id ? handles.get(id) : undefined;
    const control = candidate && (row.controlId || queryType(row.typeId) === candidate.kind) ? candidate : undefined;
    const unit = { ...row, controlId: control?.id, healthPercentage: healthPercentage(row.health) };
    if (!control?.available || !snapshot.capabilities.canControl) {
      return Object.freeze({ ...unit, available: false as const, control });
    }
    const available = {
      ...unit,
      available: true as const,
      control,
      moveTo: (target: Point) => moveTo(control, target),
    };
    Object.defineProperty(available, 'moveTo', { enumerable: false });
    return Object.freeze(available);
  });
}

function makePlayer(ownership: Ownership, details: Partial<PlayerInfo>, objects: Objects): Player {
  const bases = objects.buildings.filter(item => item.constructionYard);
  return Object.freeze({ ...details, ownership, ...objects, mainBase: bases.count === 1 ? bases.first : undefined });
}

function makeGroup(
  ownership: 'ally' | 'enemy',
  roster: readonly PlayerInfo[] | null | undefined,
  units: Collection<WorldUnit>,
  buildings: Collection<Building>,
): PlayerGroup {
  const details = new Map(roster?.map(info => [info.id, info]));
  for (const { playerId } of [...units, ...buildings]) {
    if (playerId !== undefined && !details.has(playerId)) details.set(playerId, { id: playerId });
  }
  const players = Array.from(details.values(), info =>
    makePlayer(ownership, info, {
      units: units.filter(item => item.playerId === info.id),
      buildings: buildings.filter(item => item.playerId === info.id),
    }),
  );
  return Object.freeze({ units, buildings, players: Object.freeze(players), rosterKnown: roster != null });
}

// The worker freezes the full terrain once per match. Never share mutable caller-owned inputs.
function staticTerrain(t: Snapshot['terrain']) {
  if (!t || !Object.isFrozen(t) || !Object.isFrozen(t.elevations)) return false;
  const data = t.landmarks;
  return (
    !data ||
    (Object.isFrozen(data) &&
      [data.starts, data.oreNodes].every(rows => Object.isFrozen(rows) && rows.every(Object.isFrozen)))
  );
}

/** A read-only view built in the Bot process. No state survives across snapshots. */
export function createWorld(input: Snapshot): World {
  const snapshot = staticTerrain(input.terrain)
    ? freeze({ ...structuredClone({ ...input, terrain: undefined }), terrain: input.terrain })
    : freeze(structuredClone(input));
  const {
    roster,
    matchId,
    sequence,
    capturedAt,
    mode,
    capabilities,
    navigationGrid,
    economy,
    producers,
    yards,
    structures,
  } = snapshot;
  const units = new Collection(worldUnits(snapshot));
  const available = new Set(
    [
      ...producers.filter(item => capabilities.canTrain && item.available),
      ...yards.filter(item => capabilities.canBuild && item.available),
    ].map(item => item.id),
  );
  const buildings = new Collection<Building>(
    snapshot.buildings.map(item =>
      Object.freeze({
        ...item,
        healthPercentage: healthPercentage(item.health),
        available: item.ownership === 'local' && !!item.id && available.has(item.id),
      }),
    ),
  );
  const local = {
    units: units.filter(item => item.ownership === 'local'),
    buildings: buildings.filter(item => item.ownership === 'local'),
  };
  const localInfo = roster?.self ?? { id: local.units.first?.playerId ?? local.buildings.first?.playerId };
  const self = Object.freeze({
    ...makePlayer('local', localInfo, local),
    economy,
    protocolPoints: snapshot.protocolPoints,
    protocols: snapshot.protocols,
    selectableProtocols: snapshot.selectableProtocols,
    production: Object.freeze({ producers, yards, structures, constructionComplete: snapshot.constructionComplete }),
  });
  const allies = makeGroup(
    'ally',
    roster?.allies,
    units.filter(u => u.ownership === 'ally'),
    buildings.filter(b => b.ownership === 'ally'),
  );
  const enemies = makeGroup(
    'enemy',
    roster?.enemies,
    units.filter(u => u.ownership === 'enemy'),
    buildings.filter(b => b.ownership === 'enemy'),
  );
  const players = new Map([self, ...allies.players, ...enemies.players].map(player => [player.id, player]));
  return Object.freeze({
    game: Object.freeze({
      source: snapshot.source,
      matchId,
      sequence,
      capturedAt,
      mode,
      capabilities,
      manualUnits: snapshot.manualUnits,
    }),
    self,
    allies,
    enemies,
    neutral: Object.freeze({
      buildings: buildings.filter(item => item.ownership === 'neutral'),
      buildingCount: roster?.neutralBuildingCount,
      buildingsComplete: roster?.neutralBuildingsComplete,
    }),
    map: Object.freeze({ navigationGrid, terrain: snapshot.terrain }),
    player: (id: number) => players.get(id),
  });
}
