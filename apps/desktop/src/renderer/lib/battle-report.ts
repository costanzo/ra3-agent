import { callsign, gameName } from '../../i18n/game';
import { tr, type MessageKey } from '../../i18n';
import { orders } from '../../i18n/orders';
import type { AgentStatus } from '../../agent-api';
import type { Feed, Snapshot, Status } from '../../feed';
import { unitObservationId, type NamedSquad, type UnitRosterView } from '../../unit-roster';
import { BuildingDamageTracker, type BuildingSite, maxSampleGapMs, scoutRadius } from './building-damage';

type Unit = Snapshot['units'][number];
type Building = NonNullable<Snapshot['buildings']>[number];

export interface BattleGroup {
  id: string;
  slot?: number;
  name: string;
  task: string;
  unit: string;
  count: number;
  members: Unit[];
  memberIds: string[];
  position?: Unit['position'];
  squad?: NamedSquad;
}

function displayName(item: Pick<Unit, 'name' | 'typeId'>) {
  return item.name === '?' ? item.typeId : item.name;
}

function groupTask(group: BattleGroup, snapshot: Snapshot, agent?: AgentStatus) {
  if (snapshot.freshness === 'stale') return tr('feed.lastObserved');
  if (!group.members.length) return tr('feed.noPosition');
  if (agent?.matchId === snapshot.matchId && agent.canObserve && agent.mode !== 'paused') {
    const trace = agent.bot?.trace;
    if (
      trace?.matchId === snapshot.matchId &&
      trace.mode === agent.mode &&
      trace.validatedSequence <= snapshot.sequence &&
      Math.abs(Date.parse(snapshot.capturedAt) - trace.validatedAt) < 2500
    ) {
      const planned = trace.candidates.find(
        ({ selected, action }) =>
          selected &&
          'unitId' in action &&
          group.members.some(unit => (unit.control?.instanceId ?? unit.nativeId?.toString()) === action.unitId),
      );
      if (planned && 'unitId' in planned.action) {
        return tr('orders.plannedAction', { action: orders().unitActionLabels[planned.action.type] });
      }
    }
  }
  const stances = new Set(
    group.members.map(u => (u.containment ? undefined : (u.control?.stance ?? u.nativeControl?.stance))),
  );
  const stance = stances.size === 1 && group.members.length === group.count ? stances.values().next().value : undefined;
  if (stance && stance !== 'guard')
    return {
      aggressive: tr('common.aggressiveStance'),
      hold_fire: tr('common.holdFire'),
      hold_ground: tr('common.holdGround'),
    }[stance];
  if (!group.squad) return tr('feed.ungrouped');
  if (agent?.matchId === snapshot.matchId && agent.mode === 'paused') return tr('common.paused');
  return group.members.every(u => u.containment) ? tr('feed.inTransportOrGarrison') : tr('feed.grouped');
}

// Named squads are authoritative. The other rows group observations for display only.
export function battleGroups(snapshot: Snapshot | null, roster?: UnitRosterView, agent?: AgentStatus): BattleGroup[] {
  if (!snapshot) return [];
  const groups = new Map<string, BattleGroup>();
  const assignments = new Map<string, NamedSquad>();
  if (roster?.matchId === snapshot.matchId && (roster.fresh || snapshot.freshness === 'stale')) {
    for (const squad of roster.squads) for (const id of squad.memberIds) assignments.set(id, squad);
  }
  const seen = new Set<string>();
  function add(name: string, id?: string, unit?: Unit) {
    if (id && seen.has(id)) return;
    const controlId = unit?.control?.instanceId ?? unit?.nativeId?.toString();
    const squad = id ? (assignments.get(id) ?? (controlId ? assignments.get(controlId) : undefined)) : undefined;
    // Land and naval variants share their displayed name in the unit roster.
    const key = squad ? 'squad/' + squad.id : 'type/' + name;
    let group = groups.get(key);
    if (!group) {
      group = { id: key, name: squad?.name ?? name, task: '', unit: name, count: 0, members: [], memberIds: [], squad };
      groups.set(key, group);
    }
    if (name !== group.unit) group.unit = tr('common.mixedUnits');
    group.count++;
    if (unit) group.members.push(unit);
    if (id) {
      seen.add(id);
      group.memberIds.push(id);
    }
  }
  for (const unit of snapshot.units) add(displayName(unit), unitObservationId(unit), unit);
  if (snapshot.units.length < snapshot.unitCount) {
    for (const unit of snapshot.unitRoster ?? []) add(displayName(unit), unit.observationId);
  }
  for (const group of groups.values()) {
    // Resolve display names after membership and stable group keys have been established.
    const first = group.members[0];
    const typeId = first && displayName(first) === group.unit ? first.typeId : undefined;
    group.name = group.squad ? callsign(group.name) : gameName(group.name, typeId);
    group.unit = gameName(group.unit, typeId);
    group.task = groupTask(group, snapshot, agent);
    const positions = group.members.map(u => u.position).filter(p => p && [p.x, p.y, p.z].every(Number.isFinite));
    if (positions.length) {
      const mean = (key: keyof Unit['position']) => positions.reduce((sum, p) => sum + p[key], 0) / positions.length;
      group.position = { x: mean('x'), y: mean('y'), z: mean('z') };
    }
  }
  return [...groups.values()].sort((a, b) => Number(!!b.squad) - Number(!!a.squad) || a.id.localeCompare(b.id));
}

export interface BattleEvent {
  id: string;
  time: number;
  kind:
    | 'observation'
    | 'production'
    | 'eliminated'
    | 'destroyed'
    | 'build'
    | 'captured'
    | 'lost'
    | 'added'
    | 'removed'
    | 'spotted'
    | 'power';
  text: string;
  // The broadcast already shows the event kind.
  shortText?: string;
}

export interface BattleReport {
  elapsed: number;
  netCredits: number | null;
  windowSeconds: number;
  events: BattleEvent[];
}

export const emptyReport: BattleReport = { elapsed: 0, netCredits: null, windowSeconds: 0, events: [] };

type EventMessage = { key: MessageKey; values?: Record<string, string | number>; buildings?: number };
type Report = (kind: BattleEvent['kind'], message: EventMessage, shortName?: string) => BattleEvent;

function eventText({ key, values = {}, buildings }: EventMessage) {
  const args = Object.fromEntries(
    Object.entries(values).map(([field, value]) => [field, typeof value === 'string' ? gameName(value) : value]),
  );
  return tr(key, args) + (buildings === undefined ? '' : tr('feed.buildings', { count: buildings }));
}
type ArrivalKind = 'spotted' | 'added' | 'production';
type Arrive = (kind: ArrivalKind, id: string, item: Unit | Building) => void;
type ArrivalBatch = { kind: ArrivalKind; started: number; eventId: string; names: Map<string, string> };
const arrivalWindowMs = 1000;

function arrivalEvent(event: BattleEvent, batch: ArrivalBatch): BattleEvent {
  const { kind, names } = batch;
  const counts = new Map<string, number>();
  for (const name of names.values()) counts.set(name, (counts.get(name) ?? 0) + 1);
  const single = names.size === 1;
  const summary = () =>
    [...counts].map(([name, count]) => gameName(name) + (single ? '' : ' ×' + count)).join(tr('common.listSeparator'));
  const key =
    kind === 'spotted'
      ? 'feed.spottedTargets'
      : kind === 'added'
        ? 'feed.additions'
        : single
          ? 'feed.trainingOne'
          : 'feed.trainingMany';
  // Keep only this poll's counts. Later observations may extend the batch.
  return {
    id: event.id,
    time: event.time,
    kind,
    get text() {
      return tr(key, { name: summary() });
    },
    get shortText() {
      return kind === 'spotted' ? tr('feed.hostile', { name: summary() }) : summary();
    },
  };
}

function buildingId(b: Building) {
  return b.typeId + '/' + (b.instanceId ?? [b.position.x, b.position.y].join('/'));
}

function visibleEnemies(snapshot: Snapshot) {
  return snapshot.enemies?.flatMap(({ playerId, units, buildings }) =>
    [
      ...units.filter(u => u.localVisibility === 'visible' && !u.containment),
      ...(buildings ?? []).filter(b => b.localVisibility === 'visible'),
    ].map(item => ({ item, playerId, id: enemyId(item, playerId) })),
  );
}

function enemyId(row: Unit | Building, playerId: number) {
  if ('production' in row) return playerId + '/building/' + buildingId(row);
  const id = unitObservationId(row);
  if (id) return playerId + '/unit/' + row.typeId + '/' + id;
}

function healthPercent(item: Unit | Building) {
  const hp = item.health;
  return hp && hp.max > 0 ? (100 * hp.current) / hp.max : null;
}

function unitChanges(before: Snapshot, after: Snapshot, source: Status['source'], report: Report, arrive: Arrive) {
  const complete = (s: Snapshot) => s.units.length === s.unitCount && s.units.every(unitObservationId);
  if (complete(before) && complete(after)) {
    const old = new Map(before.units.map(u => [unitObservationId(u), u]));
    const current = new Set(after.units.map(unitObservationId));
    for (const unit of after.units) {
      const id = unitObservationId(unit);
      if (!id) continue;
      const previous = old.get(id);
      if (!previous) {
        // Only the demo source has an explicit completed-training identity.
        const trained = source === 'demo' && /^trained-\d+$/.test(unit.control?.instanceId ?? '');
        arrive(trained ? 'production' : 'added', 'unit/' + id, unit);
      } else if ((previous.health?.current ?? 0) > 0 && unit.health?.current === 0) {
        report('lost', { key: 'feed.friendly', values: { name: displayName(unit) } });
      }
    }
    for (const [id, unit] of old) {
      if (id && !current.has(id) && unit.health?.current !== 0)
        report('removed', { key: 'feed.removedUnit', values: { name: displayName(unit) } });
    }
  }
}

function buildingChanges(before: Snapshot, after: Snapshot, report: Report, arrive: Arrive) {
  if (
    before.buildings &&
    after.buildings &&
    before.buildings.length === before.buildingCount &&
    after.buildings.length === after.buildingCount
  ) {
    const old = new Map(before.buildings.map(b => [buildingId(b), b]));
    const current = new Map(after.buildings.map(b => [buildingId(b), b]));
    const neutral = new Set(before.mapBuildings?.map(buildingId));
    const placed = new Set<string>();
    for (const [key, b] of old) {
      const next = current.get(key);
      if (!next) {
        if (b.health?.current !== 0)
          report('removed', { key: 'feed.removedBuilding', values: { name: displayName(b) } });
        continue;
      }
      const head = next.production?.[0];
      if (b.production?.length === 0 && head) {
        const option = next.trainable?.find(o => o.typeId === head.typeId);
        const name = head.name ?? option?.name ?? head.typeId;
        report(
          option?.structure ? 'build' : 'production',
          { key: 'feed.newProduction', values: { building: displayName(b), product: name } },
          name,
        );
      }
      for (const item of b.production ?? []) {
        if (
          item.state === 'ready_to_place' &&
          next.production &&
          !next.production.some(q => q.typeId === item.typeId && q.state === 'ready_to_place')
        )
          placed.add(item.typeId);
      }
    }
    for (const [key, b] of current) {
      const previous = old.get(key);
      if (previous) {
        if ((previous.health?.current ?? 0) > 0 && b.health?.current === 0)
          report('lost', { key: 'feed.friendly', values: { name: displayName(b) } });
      } else if (neutral.has(key))
        report('captured', { key: 'feed.capturedBuilding', values: { name: displayName(b) } }, displayName(b));
      else if (placed.delete(b.typeId))
        report('build', { key: 'feed.builtStructure', values: { name: displayName(b) } });
      else arrive('added', 'building/' + key, b);
    }
  }
}

function scoutedEmptySite(snapshot: Snapshot, site: BuildingSite) {
  const enemy = snapshot.enemies?.find(e => e.playerId === site.owner);
  if (!enemy?.buildings || enemy.buildingCount !== enemy.buildings.length) return false;
  // A hidden or unidentified building can veto confirmation, never trigger it.
  if (enemy.buildings.some(b => !b.instanceId || b.instanceId === site.id)) return false;
  const occupied = (b: Building) => b.instanceId === site.id || (b.position.x === site.x && b.position.y === site.y);
  if (
    snapshot.buildings?.some(occupied) ||
    snapshot.mapBuildings?.some(occupied) ||
    snapshot.allies?.some(a => a.buildings?.some(occupied)) ||
    snapshot.enemies?.some(e => e.buildings?.some(b => b.localVisibility === 'visible' && occupied(b)))
  )
    return false;
  return snapshot.units.some(
    u =>
      !u.containment &&
      (u.health?.current ?? 0) > 0 &&
      Math.hypot(u.position.x - site.x, u.position.y - site.y) <= scoutRadius,
  );
}

function changes(
  before: Snapshot,
  after: Snapshot,
  source: Status['source'],
  report: Report,
  arrive: Arrive,
  damage: BuildingDamageTracker<string>,
) {
  const oldPower = before.player.power;
  const power = after.player.power;
  if (oldPower && power) {
    const shortage = power.consumed - power.generated;
    const prior = oldPower.consumed - oldPower.generated;
    if (prior <= 0 && shortage > 0) report('power', { key: 'feed.shortage', values: { shortage } });
    if (prior > 0 && shortage <= 0) report('power', { key: 'feed.powerRestored' });
  }
  unitChanges(before, after, source, report, arrive);
  buildingChanges(before, after, report, arrive);
  const previous = visibleEnemies(before);
  const visible = visibleEnemies(after);
  if (!previous || !visible) return damage.reset();
  const now = Date.parse(after.capturedAt);
  const old = new Map(previous.map(e => [e.id, e.item]));
  const buildings = new Set<string>();
  for (const { item: enemy, playerId, id } of visible) {
    if (!id) continue;
    const prior = old.get(id);
    const building = 'production' in enemy;
    if (building && enemy.instanceId) {
      buildings.add(id);
      damage.observe(
        id,
        { ...enemy.position, name: displayName(enemy), id: enemy.instanceId, owner: playerId },
        now,
        prior ? healthPercent(prior) : null,
        healthPercent(enemy),
      );
    }
    if (enemy.health?.current === 0) {
      if ((prior?.health?.current ?? 0) > 0)
        report(building ? 'destroyed' : 'eliminated', { key: 'feed.hostile', values: { name: displayName(enemy) } });
    } else if (!prior) arrive('spotted', id, enemy);
  }
  for (const name of damage.check(now, buildings, site => scoutedEmptySite(after, site))) {
    report('destroyed', { key: 'feed.hostile', values: { name } });
  }
}

export class BattleReportTracker {
  private match?: string;
  private player?: number;
  private start = 0;
  private sequence = 0;
  private previous?: Snapshot;
  private readonly damage = new BuildingDamageTracker<string>();
  private batches = new Map<ArrivalKind, ArrivalBatch>();
  private credits: { time: number; value: number }[] = [];
  private report = emptyReport;

  receive(feed: Feed): BattleReport {
    if (feed.connection !== 'connected' || feed.status.gamePhase !== 'in_match' || !feed.status.matchId) {
      this.match = undefined;
      this.previous = undefined;
      this.batches.clear();
      this.credits = [];
      this.report = emptyReport;
      return this.report;
    }
    const { snapshot, status } = feed;
    const active = status.source + '/' + status.matchId;
    const player = snapshot?.matchId === status.matchId ? snapshot.player.id : status.localPlayerId;
    if (this.match !== active || (player !== undefined && this.player !== undefined && player !== this.player)) {
      this.match = active;
      this.player = player;
      this.report = emptyReport;
      this.previous = undefined;
      this.sequence = 0;
      this.credits = [];
    }
    this.player = player ?? this.player;
    if (
      !snapshot ||
      snapshot.matchId !== status.matchId ||
      snapshot.freshness !== 'fresh' ||
      status.snapshotState !== 'fresh' ||
      !Number.isFinite(Date.parse(snapshot.capturedAt))
    ) {
      this.previous = undefined;
      this.credits = [];
      return this.report;
    }
    if (snapshot.sequence <= this.sequence) return this.report;
    const now = Date.parse(snapshot.capturedAt);
    if (!this.sequence) this.start = now;
    const elapsed = Math.max(this.report.elapsed, Math.floor((now - this.start) / 1000));
    const events: BattleEvent[] = [];
    const report: Report = (kind, message, shortName) => {
      const event = {
        id: snapshot.sequence + '/' + events.length,
        time: elapsed,
        kind,
        get text() {
          return eventText(message);
        },
        get shortText() {
          return shortName && gameName(shortName);
        },
      };
      events.push(event);
      return event;
    };
    // Keep the first row's time and identity while nearby polls fill in the rest of the group.
    const updates = new Map<string, ArrivalBatch>();
    for (const [kind, batch] of this.batches) {
      if (now - batch.started >= arrivalWindowMs || !this.report.events.some(event => event.id === batch.eventId)) {
        this.batches.delete(kind);
      }
    }
    const arrive: Arrive = (kind, id, item) => {
      let batch = this.batches.get(kind);
      if (!batch) {
        batch = { kind, started: now, eventId: report(kind, { key: 'feed.observe' }).id, names: new Map() };
        this.batches.set(kind, batch);
      }
      if (batch.names.has(id)) return;
      batch.names.set(id, displayName(item));
      updates.set(batch.eventId, batch);
    };
    const gap = this.previous ? now - Date.parse(this.previous.capturedAt) : Infinity;
    if (gap < 0 || gap > maxSampleGapMs) this.damage.reset();
    // Match the SDK's continuity boundary. Never infer production or losses across an outage.
    if (this.previous && gap >= 0 && gap < 2500)
      changes(this.previous, snapshot, status.source, report, arrive, this.damage);
    else {
      this.credits = [];
      this.batches.clear();
      report('observation', {
        key: this.sequence ? 'feed.resume' : 'feed.start',
        values: { count: snapshot.unitCount },
        buildings: snapshot.buildingCount ?? undefined,
      });
      visibleEnemies(snapshot)?.forEach(({ item, id }, index) => {
        if (item.health?.current !== 0) arrive('spotted', id ?? 'initial/' + index, item);
      });
    }
    let recent = events.length ? [...events.reverse(), ...this.report.events].slice(0, 50) : this.report.events;
    if (updates.size) {
      recent = recent.map(event => {
        const batch = updates.get(event.id);
        return batch ? arrivalEvent(event, batch) : event;
      });
    }
    this.sequence = snapshot.sequence;
    this.previous = snapshot;
    while (this.credits.length && now - this.credits[0].time > 60_000) this.credits.shift();
    const value = snapshot.player.credits;
    if (value === null || !Number.isFinite(value)) this.credits = [];
    else if (!this.credits.length || now - this.credits.at(-1)!.time >= 500) this.credits.push({ time: now, value });
    const first = this.credits[0];
    const windowSeconds = first && now - first.time >= 1000 ? Math.floor((now - first.time) / 1000) : 0;
    this.report = {
      elapsed,
      windowSeconds,
      netCredits: windowSeconds && value !== null ? value - first.value : null,
      events: recent,
    };
    return this.report;
  }
}
