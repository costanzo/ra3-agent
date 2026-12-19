import type { Faction, Feed, Snapshot } from '../feed';
import {
  namedUnitLabel,
  unitObservationId,
  type NamedOrderTarget,
  type NamedSquad,
  type NamedUnit,
  type UnitAvailability,
  type UnitControlIdentity,
  type UnitRosterView,
} from '../unit-roster';
import { normalizeCallsign, spokenNumber, squadNames, unitNames } from './roster-names';

type Unit = Snapshot['units'][number];
type ObservedUnit = {
  id: string;
  ownerId: number;
  faction?: Faction;
  typeName: string;
  availability: UnitAvailability;
  detailed: boolean;
  control?: UnitControlIdentity;
};
type NamedIdentity = { kind: 'unit' | 'squad'; id: string };
type UnitEntry = { label: NamedUnit; control?: UnitControlIdentity };

function controlIdentity(
  unit: Unit,
  source: 'native' | 'demo',
  nativeAvailable: boolean,
): UnitControlIdentity | undefined {
  if (source === 'demo') return unit.control ? { instanceId: unit.control.instanceId } : undefined;
  if (nativeAvailable && unit.nativeId !== undefined) return { nativeId: unit.nativeId };
}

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
      const control = local && !unit.containment ? controlIdentity(unit, source, nativeAvailable) : undefined;
      const availability = control ? 'ready' : local && unit.containment ? 'contained' : 'read_only';
      units.set(id, {
        id,
        ownerId,
        faction: unit.faction ?? units.get(id)?.faction ?? sample.player.faction,
        typeName: unit.name,
        availability,
        detailed: true,
        control,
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
  private readonly units = new Map<string, UnitEntry>();
  private readonly squads = new Map<string, NamedSquad>();
  private activeSquads?: ReadonlySet<string>;
  private readonly callsigns = new Map<string, NamedIdentity>();
  private readonly unitCounters = new Map<Faction, number>();
  private readonly squadCounters = new Map<Faction, number>();

  constructor(private readonly onChange: (view: UnitRosterView) => void) {}

  get view(): UnitRosterView {
    return {
      matchId: this.matchId,
      fresh: this.fresh,
      units: Array.from(this.units.values(), entry => entry.label),
      squads: [...this.squads.values()].filter(squad => !this.activeSquads || this.activeSquads.has(squad.id)),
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
      this.activeSquads = undefined;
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

  syncSquad(matchId: string | null, id: string, memberIds: readonly string[]): void {
    if (!matchId || matchId !== this.matchId) return;
    if (this.updateSquad(id, memberIds)) this.publish();
  }

  syncSquads(matchId: string, squads: readonly { id: string; memberIds: readonly string[] }[]): void {
    if (matchId !== this.matchId) return;
    const active = new Set(squads.map(squad => squad.id));
    let changed = this.activeSquads?.size !== active.size;
    for (const squad of this.squads.values()) {
      if (!active.has(squad.id)) changed = this.updateSquad(squad.id, []) || changed;
    }
    for (const { id, memberIds } of squads) {
      changed = this.updateSquad(id, memberIds) || !this.activeSquads?.has(id) || changed;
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
      } while (!this.reserve([name], { kind: 'squad', id }));
      this.squadCounters.set(faction, number);
      this.squads.set(id, { id, name, faction, memberIds: [...memberIds], membershipVersion: 1 });
    }
    return true;
  }

  labelForUnit(matchId: string, id: string): string | undefined {
    if (matchId !== this.matchId) return;
    const entry = this.units.get(id);
    if (entry) return namedUnitLabel(entry.label);
  }

  resolve(matchId: string, name: string, currentSequence?: number): NamedOrderTarget {
    if (matchId !== this.matchId) return { ok: false, reason: 'match_changed' };
    if (!this.fresh || currentSequence !== this.sequence) return { ok: false, reason: 'snapshot_unavailable' };
    const target = this.callsigns.get(normalizeCallsign(name));
    if (!target) return { ok: false, reason: 'unknown_name' };
    if (target.kind === 'unit') {
      const entry = this.units.get(target.id);
      if (!entry || entry.label.availability === 'unobserved') return { ok: false, reason: 'unit_unavailable' };
      if (entry.label.availability === 'contained') return { ok: false, reason: 'unit_contained' };
      if (!entry.control) return { ok: false, reason: 'not_controllable' };
      return { ok: true, kind: 'unit', matchId, sequence: this.sequence, unit: entry.label, control: entry.control };
    }
    const squad = this.squads.get(target.id);
    if (!squad) return { ok: false, reason: 'unknown_name' };
    const members = [];
    const skipped: string[] = [];
    for (const id of squad.memberIds) {
      const entry = this.units.get(id);
      if (entry?.label.availability === 'ready' && entry.control)
        members.push({ unit: entry.label, control: entry.control });
      else skipped.push(id);
    }
    if (!members.length) return { ok: false, reason: 'no_available_members' };
    return { ok: true, kind: 'squad', matchId, sequence: this.sequence, squad, members, skipped };
  }

  private updateUnits(observed: ReadonlyMap<string, ObservedUnit>): boolean {
    let changed = false;
    for (const [id, entry] of this.units) {
      if (observed.has(id)) continue;
      if (!entry.label.present) continue;
      this.units.set(id, { label: { ...entry.label, availability: 'unobserved', detailed: false, present: false } });
      changed = true;
    }
    for (const unit of observed.values()) {
      const previous = this.units.get(unit.id);
      const faction = previous?.label.faction ?? unit.faction;
      if (!faction) continue;
      const label: NamedUnit = {
        id: unit.id,
        ownerId: unit.ownerId,
        faction,
        name: previous?.label.name ?? this.allocateUnitName(unit.id, faction),
        typeName: unit.typeName,
        availability: unit.availability,
        detailed: unit.detailed,
        present: true,
      };
      if (!previous || !labelsEqual(previous.label, label)) changed = true;
      this.units.set(unit.id, { label, control: unit.control });
    }
    return changed;
  }

  private allocateUnitName(id: string, faction: Faction): string {
    const pool = unitNames[faction];
    let index = this.unitCounters.get(faction) ?? 0;
    while (true) {
      const [name, spoken] = pool[index % pool.length];
      const round = 1 + Math.floor(index++ / pool.length);
      const display = round === 1 ? name : `${name}${spokenNumber(round)}号`;
      const alias = round === 1 ? spoken : `${spoken}${round}`;
      if (this.reserve([display, alias], { kind: 'unit', id })) {
        this.unitCounters.set(faction, index);
        return display;
      }
    }
  }

  private reserve(names: readonly string[], entry: NamedIdentity): boolean {
    const normalized = names.map(normalizeCallsign);
    if (normalized.some(name => this.callsigns.has(name))) return false;
    for (const name of normalized) this.callsigns.set(name, entry);
    return true;
  }

  private publish(): void {
    this.onChange(this.view);
  }
}
