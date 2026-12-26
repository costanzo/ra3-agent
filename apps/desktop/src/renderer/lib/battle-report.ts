import type { AgentStatus } from '../../agent-api';
import type { Feed, Snapshot, Status } from '../../feed';
import { unitObservationId, type NamedSquad, type UnitRosterView } from '../../unit-roster';
import { BuildingDamageTracker, type BuildingSite, maxSampleGapMs, scoutRadius } from './building-damage';

type Unit = Snapshot['units'][number];
type Building = NonNullable<Snapshot['buildings']>[number];

export interface BattleGroup {
  id: string;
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
  if (snapshot.freshness === 'stale') return '上次观测';
  if (!group.members.length) return '暂无位置';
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
        const labels = {
          move: '移动',
          attack: '攻击',
          hold_ground: '固守',
          set_stance: '切换姿态',
          set_mode: '切换模式',
          deploy: '展开',
          return_to_base: '返航',
        };
        return '计划' + labels[planned.action.type];
      }
    }
  }
  const stances = new Set(
    group.members.map(u => (u.containment ? undefined : (u.control?.stance ?? u.nativeControl?.stance))),
  );
  const stance = stances.size === 1 && group.members.length === group.count ? stances.values().next().value : undefined;
  if (stance && stance !== 'guard')
    return { aggressive: '侵略姿态', hold_fire: '停止开火', hold_ground: '坚守阵地' }[stance];
  if (!group.squad) return '未编组';
  if (agent?.matchId === snapshot.matchId && agent.mode === 'paused') return '已暂停';
  return group.members.every(u => u.containment) ? '驻防或搭乘' : '已编组';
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
    if (name !== group.unit) group.unit = '混合兵种';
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
  kind: '观测' | '生产' | '消灭' | '摧毁' | '建造' | '占领' | '损失' | '新增' | '减少' | '发现' | '电力';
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

type Report = (kind: BattleEvent['kind'], text: string, shortText?: string) => BattleEvent;
type ArrivalKind = '发现' | '新增' | '生产';
type Arrive = (kind: ArrivalKind, id: string, item: Unit | Building) => void;
type ArrivalBatch = { kind: ArrivalKind; started: number; eventId: string; names: Map<string, string> };
const arrivalWindowMs = 1000;

function arrivalText(kind: ArrivalKind, names: Map<string, string>) {
  const counts = new Map<string, number>();
  for (const name of names.values()) counts.set(name, (counts.get(name) ?? 0) + 1);
  const summary = [...counts].map(([name, count]) => (names.size === 1 ? name : `${name} ×${count}`)).join('、');
  if (kind === '发现') return { text: '发现敌方' + summary, shortText: '敌方' + summary };
  if (kind === '生产')
    return { text: names.size === 1 ? summary + '完成训练' : '训练完成，' + summary, shortText: summary };
  return { text: '我方新增' + summary, shortText: summary };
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
        arrive(trained ? '生产' : '新增', 'unit/' + id, unit);
      } else if ((previous.health?.current ?? 0) > 0 && unit.health?.current === 0) {
        report('损失', '我方' + displayName(unit));
      }
    }
    for (const [id, unit] of old) {
      if (id && !current.has(id) && unit.health?.current !== 0) report('减少', displayName(unit) + '移出我方名册');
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
        if (b.health?.current !== 0) report('减少', displayName(b) + '移出我方建筑列表');
        continue;
      }
      const head = next.production?.[0];
      if (b.production?.length === 0 && head) {
        const option = next.trainable?.find(o => o.typeId === head.typeId);
        const name = head.name ?? option?.name ?? head.typeId;
        report(option?.structure ? '建造' : '生产', displayName(b) + '新增订单「' + name + '」', name);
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
        if ((previous.health?.current ?? 0) > 0 && b.health?.current === 0) report('损失', '我方' + displayName(b));
      } else if (neutral.has(key)) report('占领', '我方占领' + displayName(b), displayName(b));
      else if (placed.delete(b.typeId)) report('建造', displayName(b) + '已建成');
      else arrive('新增', 'building/' + key, b);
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
    if (prior <= 0 && shortage > 0) report('电力', '电力不足，缺口 ' + shortage);
    if (prior > 0 && shortage <= 0) report('电力', '供电已恢复');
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
      if ((prior?.health?.current ?? 0) > 0) report(building ? '摧毁' : '消灭', '敌方' + displayName(enemy));
    } else if (!prior) arrive('发现', id, enemy);
  }
  for (const name of damage.check(now, buildings, site => scoutedEmptySite(after, site))) {
    report('摧毁', '敌方' + name);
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
    const report: Report = (kind, text, shortText) => {
      const event = { id: snapshot.sequence + '/' + events.length, time: elapsed, kind, text, shortText };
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
        batch = { kind, started: now, eventId: report(kind, '').id, names: new Map() };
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
      report(
        '观测',
        (this.sequence ? '恢复观测，' : '开始观测，') +
          '我方 ' +
          snapshot.unitCount +
          ' 个单位' +
          (snapshot.buildingCount != null ? '、' + snapshot.buildingCount + ' 座建筑' : ''),
      );
      visibleEnemies(snapshot)?.forEach(({ item, id }, index) => {
        if (item.health?.current !== 0) arrive('发现', id ?? 'initial/' + index, item);
      });
    }
    let recent = events.length ? [...events.reverse(), ...this.report.events].slice(0, 50) : this.report.events;
    if (updates.size) {
      recent = recent.map(event => {
        const batch = updates.get(event.id);
        return batch ? { ...event, ...arrivalText(batch.kind, batch.names) } : event;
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
