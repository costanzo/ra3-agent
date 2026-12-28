import type { Faction, Feed, Snapshot } from '../feed';
import {
  namedUnitLabel,
  unitObservationId,
  type NamedSquad,
  type NamedUnit,
  type UnitAvailability,
  type UnitRosterView,
} from '../unit-roster';
import { normalizeCallsign, spokenNumber, squadNames, unitNames } from './roster-names';

type ObservedUnit = {
  id: string;
  ownerId: number;
  faction?: Faction;
  typeName: string;
  availability: UnitAvailability;
  detailed: boolean;
};

function captureUnits(
  snapshot: Snapshot,
  source: 'native' | 'demo',
  nativeAvailable: boolean,
): Map<string, ObservedUnit> {
  const units = new Map<string, ObservedUnit>();
  const friendly = [snapshot, ...(snapshot.allies ?? [])];
  for (const sample of friendly) {
    const ownerId = sample.player.id;
    for (const identity of sample.unitRoster ?? []) {
      const id = identity.observationId;
      units.set(id, {
        id,
        ownerId,
        faction: identity.faction,
        typeName: identity.name,
        availability: 'unobserved',
        detailed: false,
      });
    }
    for (const unit of sample.units) {
      const id = unitObservationId(unit);
      if (!id) continue;
      const local = ownerId === snapshot.player.id;
      const controlled = local && (source === 'demo' ? !!unit.control : nativeAvailable && unit.nativeId !== undefined);
      const availability = local && unit.containment ? 'contained' : controlled ? 'ready' : 'read_only';
      units.set(id, {
        id,
        ownerId,
        faction: unit.faction ?? units.get(id)?.faction ?? sample.player.faction,
        typeName: unit.name,
        availability,
        detailed: true,
      });
    }
  }
  for (const enemy of snapshot.enemies ?? []) {
    for (const unit of enemy.units) {
      const id = unitObservationId(unit);
      if (!id || unit.localVisibility !== 'visible' || units.has(id)) continue;
      units.set(id, {
        id,
        ownerId: enemy.playerId,
        faction: unit.faction ?? enemy.faction,
        typeName: unit.name,
        availability: 'read_only',
        detailed: true,
      });
    }
  }
  return units;
}

function labelsEqual(a: NamedUnit, b: NamedUnit): boolean {
  return (
    a.ownerId === b.ownerId &&
    a.typeName === b.typeName &&
    a.availability === b.availability &&
    a.detailed === b.detailed &&
    a.present === b.present
  );
}

export class MatchRoster {
  private matchId: string | null = null;
  private sequence = 0;
  private fresh = false;
  private playerFaction?: Faction;
  private readonly units = new Map<string, NamedUnit>();
  private readonly squads = new Map<string, NamedSquad>();
  private activeSquads = new Set<string>();
  private readonly callsigns = new Set<string>();
  private readonly unitCounters = new Map<Faction, number>();
  private readonly squadCounters = new Map<Faction, number>();

  constructor(private readonly onChange: (view: UnitRosterView) => void) {}

  get view(): UnitRosterView {
    return {
      matchId: this.matchId,
      fresh: this.fresh,
      units: [...this.units.values()],
      squads: [...this.squads.values()].filter(squad => this.activeSquads.has(squad.id)),
    };
  }

  receive(feed: Feed, usable: boolean, nativeAvailable: boolean): void {
    if (feed.connection !== 'connected') {
      if (this.fresh) {
        this.fresh = false;
        this.publish();
      }
      return;
    }
    const { status, snapshot } = feed;
    const matchId = status.gamePhase === 'in_match' ? status.matchId : null;
    let changed = matchId !== this.matchId;
    if (changed) {
      this.matchId = matchId;
      this.sequence = 0;
      this.fresh = false;
      this.playerFaction = undefined;
      this.units.clear();
      this.squads.clear();
      this.activeSquads.clear();
      this.callsigns.clear();
      this.unitCounters.clear();
      this.squadCounters.clear();
    }
    const useSnapshot = usable && snapshot?.matchId === matchId && snapshot.sequence >= this.sequence;
    if (useSnapshot !== this.fresh) changed = true;
    this.fresh = useSnapshot;
    if (useSnapshot && snapshot.sequence > this.sequence) {
      this.sequence = snapshot.sequence;
      this.playerFaction = snapshot.player.faction ?? this.playerFaction;
      const observed = captureUnits(snapshot, status.source, nativeAvailable && status.buildSupport === 'supported');
      changed = this.updateUnits(observed) || changed;
    }
    if (changed) this.publish();
  }

  syncSquads(matchId: string, squads: readonly { id: string; memberIds: readonly string[] }[]): void {
    if (matchId !== this.matchId) return;
    const active = new Set(squads.map(squad => squad.id));
    let changed = this.activeSquads.size !== active.size;
    for (const squad of this.squads.values()) {
      if (!active.has(squad.id)) changed = this.updateSquad(squad.id, []) || changed;
    }
    for (const { id, memberIds } of squads) {
      changed = this.updateSquad(id, memberIds) || !this.activeSquads.has(id) || changed;
    }
    this.activeSquads = active;
    if (changed) this.publish();
  }

  private updateSquad(id: string, memberIds: readonly string[]): boolean {
    const previous = this.squads.get(id);
    if (previous) {
      if (
        previous.memberIds.length === memberIds.length &&
        previous.memberIds.every((member, index) => member === memberIds[index])
      )
        return false;
      this.squads.set(id, {
        ...previous,
        memberIds: [...memberIds],
        membershipVersion: previous.membershipVersion + 1,
      });
    } else {
      const faction = this.playerFaction;
      if (!faction || !memberIds.length) return false;
      const pool = squadNames[faction];
      let number = this.squadCounters.get(faction) ?? 0;
      let name: string;
      do {
        const prefix = pool[number % pool.length];
        name = `${prefix}${spokenNumber(++number)}队`;
      } while (!this.reserve([name]));
      this.squadCounters.set(faction, number);
      this.squads.set(id, { id, name, faction, memberIds: [...memberIds], membershipVersion: 1 });
    }
    return true;
  }

  labelForUnit(matchId: string, id: string): string | undefined {
    if (matchId !== this.matchId) return;
    const entry = this.units.get(id);
    if (entry) return namedUnitLabel(entry);
  }

  private updateUnits(observed: ReadonlyMap<string, ObservedUnit>): boolean {
    let changed = false;
    for (const [id, entry] of this.units) {
      if (observed.has(id)) continue;
      if (!entry.present) continue;
      this.units.set(id, { ...entry, availability: 'unobserved', detailed: false, present: false });
      changed = true;
    }
    for (const unit of observed.values()) {
      const previous = this.units.get(unit.id);
      const faction = previous?.faction ?? unit.faction;
      if (!faction) continue;
      const label: NamedUnit = {
        id: unit.id,
        ownerId: unit.ownerId,
        faction,
        name: previous?.name ?? this.allocateUnitName(faction),
        typeName: unit.typeName,
        availability: unit.availability,
        detailed: unit.detailed,
        present: true,
      };
      if (!previous || !labelsEqual(previous, label)) changed = true;
      this.units.set(unit.id, label);
    }
    return changed;
  }

  private allocateUnitName(faction: Faction): string {
    const pool = unitNames[faction];
    let index = this.unitCounters.get(faction) ?? 0;
    while (true) {
      const [name, spoken] = pool[index % pool.length];
      const round = 1 + Math.floor(index++ / pool.length);
      const display = round === 1 ? name : `${name}${spokenNumber(round)}号`;
      const alias = round === 1 ? spoken : `${spoken}${round}`;
      if (this.reserve([display, alias])) {
        this.unitCounters.set(faction, index);
        return display;
      }
    }
  }

  private reserve(names: readonly string[]): boolean {
    const normalized = names.map(normalizeCallsign);
    if (normalized.some(name => this.callsigns.has(name))) return false;
    for (const name of normalized) this.callsigns.add(name);
    return true;
  }

  private publish(): void {
    this.onChange(this.view);
  }
}
