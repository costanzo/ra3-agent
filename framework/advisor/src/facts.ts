import type { AdvisorLanguage } from './engine';
import type { ReadyFrame } from '../../runtime/src/core/contracts';
import type { Contact, Snapshot } from '../../sdk/src';
import { queryType } from '../../sdk/src/catalog';
import { WorldDiffer } from '../../sdk/src/events';
import { composition, englishLabel, label, observation, zoneName } from './observations';

export interface BattleFacts {
  matchId: string;
  sequence: number;
  capturedAt: number;
  evidence: { id: string; text: string }[];
  alerts: { priority: 'critical' | 'high' | 'normal'; title: string; suggestion: string; evidence: string[] }[];
  pressure: string[];
  baseline: boolean;
}

export const RULES_VERSION = 'battle-rules-1';
const HISTORY_MS = 30_000;
const RADIUS = 500;
const PRESSURE_MS = 2_000;
const rank = { critical: 0, high: 1, normal: 2 };

// Only facts.evidence is sent to a model. Validation state and original IDs stay in this process.
interface Validation {
  generation: object;
  buildings: Map<string, string>;
  conditions: Map<string, string>;
}
const validation = new WeakMap<BattleFacts, Validation>();

export function buildingFor(facts: BattleFacts, zone: string) {
  return validation.get(facts)?.buildings.get(zone);
}

/** Recheck the cited conditions, not exact numbers. The caller separately checks TTL and live feed freshness. */
export function isCurrent(before: BattleFacts, now: BattleFacts, ids: readonly string[]): boolean {
  if (before.matchId !== now.matchId || before.sequence > now.sequence || before.capturedAt > now.capturedAt)
    return false;
  const a = validation.get(before);
  const b = validation.get(now);
  if (!a || !b || a.generation !== b.generation) return false;
  return ids.every(id => a.conditions.has(id) && a.conditions.get(id) === b.conditions.get(id));
}

interface Sample {
  at: number;
  credits?: number;
  margin?: number;
  queued?: number;
  own?: number;
  visible: number;
  hp: Map<string, number>;
}

function known(n?: number | null) {
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}

function change(a?: number, b?: number, unknown = '未知') {
  return a === undefined || b === undefined ? unknown : (b > a ? '+' : '') + Math.round(b - a);
}

function alive(unit: Contact) {
  return (known(unit.health?.current) ?? 0) > 0;
}

function presence(units: readonly Contact[]) {
  return [...new Set(units.map(u => label(u.typeId)))].sort().join(',');
}

export class BattleObserver {
  private readonly differ = new WorldDiffer();
  private generation = {};
  private readonly history: Sample[] = [];
  private readonly zones = new Map<string, { id: string; ordinal: number }>();
  private readonly counts = new Map<string, number>();
  private readonly underPressure = new Map<string, number>();
  private lastSight?: { at: number; units: Pick<Contact, 'typeId'>[] };
  private idleSince?: number;

  reset() {
    this.differ.reset();
    this.clearHistory();
  }

  private clearHistory() {
    this.generation = {};
    this.history.length = 0;
    this.zones.clear();
    this.counts.clear();
    this.underPressure.clear();
    this.lastSight = undefined;
    this.idleSince = undefined;
  }

  observe(
    input: Snapshot | ReadyFrame,
    resetEvents = false,
    language: AdvisorLanguage = 'zh-CN',
  ): BattleFacts | undefined {
    const english = language === 'en-US';
    const unknown = english ? 'unknown' : '未知';
    const nameFor = english ? englishLabel : label;
    if (resetEvents) this.reset();
    const world = observation(input);
    const { matchId, sequence, capturedAt } = world.game;
    const { state } = this.differ.update(world);
    if (state === 'ignored') return;
    const baseline = state === 'baseline';
    if (baseline) this.clearHistory();
    while (this.history.length && capturedAt - this.history[0].at > HISTORY_MS) this.history.shift();
    const first = this.history[0];
    const facts: BattleFacts = { matchId, sequence, capturedAt, baseline, evidence: [], alerts: [], pressure: [] };
    const meta: Validation = { generation: this.generation, buildings: new Map(), conditions: new Map() };
    validation.set(facts, meta);
    function add(id: string, text: string, condition: string) {
      facts.evidence.push({ id, text });
      meta.conditions.set(id, condition);
    }

    const { economy, production, units, buildings } = world.self;
    const credits = known(economy.credits);
    const generation = known(economy.power?.generated);
    const consumption = known(economy.power?.consumed);
    const margin = generation !== undefined && consumption !== undefined ? generation - consumption : undefined;
    const remaining = economy.complete ? known(economy.remainingQueueCost) : undefined;
    add(
      'funds',
      english
        ? `Credits ${credits ?? unknown}, remaining queue cost ${remaining ?? unknown}. Bot tasks, reserves and receipts unknown.`
        : `资金 ${credits ?? '未知'}，队列剩余费用 ${remaining ?? '未知'}。Bot 的任务、预留及回执未知`,
      credits === undefined ? '?' : credits < 500 ? 'low' : credits >= 3000 ? 'high' : 'mid',
    );
    add(
      'power',
      english
        ? margin === undefined
          ? 'Power unknown'
          : `Power generated ${generation}, used ${consumption}, surplus ${margin}`
        : margin === undefined
          ? '供电未知'
          : `发电 ${generation}，用电 ${consumption}，余量 ${margin}`,
      margin === undefined ? '?' : margin < 0 ? 'low' : 'ok',
    );
    if (margin !== undefined && margin < 0)
      facts.alerts.push({
        priority: 'high',
        title: english ? 'Low power' : '供电不足',
        suggestion: english
          ? 'Restore power before building more structures that consume it.'
          : '优先恢复供电，再扩充耗电建筑。',
        evidence: ['power'],
      });

    const { producers, yards } = production;
    const training = producers.flatMap(p => p.queue ?? []);
    const building = yards.flatMap(y => y.queue.map(q => label(q.kind) + (q.ready ? '待放置' : '')));
    const complete = economy.complete && producers.every(p => p.queue !== null);
    const queued = complete ? training.length : undefined;
    const idle = producers.filter(p => p.queue?.length === 0).length;
    const empty = complete && idle > 0 && idle === producers.length;
    this.idleSince = empty ? (this.idleSince ?? capturedAt) : undefined;
    const idleWindow = this.idleSince !== undefined && capturedAt - this.idleSince >= HISTORY_MS;
    const trainingText = training.length ? training.slice(0, 5).map(label).join('、') : complete ? '无' : '未知';
    const buildingText = building.length ? building.slice(0, 4).join('、') : yards.length ? '无' : '未知';
    add(
      'queue',
      english
        ? 'Training ' +
            (training.length ? training.slice(0, 5).map(nameFor).join(', ') : complete ? 'none' : unknown) +
            (complete ? '' : ' (partial)') +
            ', known idle queues ' +
            idle +
            (idleWindow ? ' (all idle for at least 30 s)' : '') +
            '. Construction ' +
            (building.length
              ? yards
                  .flatMap(y => y.queue.map(q => nameFor(q.kind) + (q.ready ? ' ready to place' : '')))
                  .slice(0, 4)
                  .join(', ')
              : yards.length
                ? 'none'
                : unknown)
        : `训练 ${trainingText}${complete ? '' : '（明细不全）'}，已知空训练队列 ${idle}` +
            (idleWindow ? '（全部空置至少 30 秒）' : '') +
            '。建造 ' +
            buildingText,
      [complete, idle, idleWindow, trainingText, buildingText].join('/'),
    );
    if (
      idleWindow &&
      !building.length &&
      credits !== undefined &&
      remaining !== undefined &&
      credits - remaining >= 3000 &&
      margin !== undefined &&
      margin >= 0
    ) {
      facts.alerts.push({
        priority: 'normal',
        title: english ? 'Training queues idle' : '训练队列持续空置',
        suggestion: english
          ? 'Check reserves and reinforcement plans. Resume training if affordable.'
          : '检查预留资金和补员计划，有余力时恢复训练。',
        evidence: ['queue', 'funds', 'power'],
      });
    }

    const own = units.items.filter(alive);
    const enemies = world.enemies.units.items.filter(alive);
    const ownUnknown = units.items.some(u => known(u.health?.current) === undefined) || !world.self.unitsComplete;
    const uncertain = world.enemies.units.items.filter(u => known(u.health?.current) === undefined).length;
    add(
      'army',
      english
        ? `Confirmed friendly units ${own.length}, ${composition(own, true) || 'none seen'}${ownUnknown ? ' (total unknown)' : ''}`
        : `己方可确认存活单位 ${own.length}，${composition(own) || '未见'}${ownUnknown ? '（总数未知）' : ''}`,
      ownUnknown + presence(own),
    );
    add(
      'enemy',
      english
        ? `Visible living enemies ${enemies.length}, ${composition(enemies, true) || 'none seen'}${uncertain ? ', unknown health ' + uncertain : ''}`
        : `当前可见存活敌军 ${enemies.length}，${composition(enemies) || '未见'}${uncertain ? '，另有生命未知 ' + uncertain : ''}`,
      presence(enemies) + '/' + uncertain,
    );
    if (enemies.length) this.lastSight = { at: capturedAt, units: enemies.map(({ typeId }) => ({ typeId })) };
    else if (this.lastSight && capturedAt - this.lastSight.at <= HISTORY_MS) {
      const age = Math.ceil((capturedAt - this.lastSight.at) / 1000);
      const last = composition(this.lastSight.units, english);
      add(
        'seen',
        english
          ? `Last seen ${age} s ago, ${last}. Current location unknown.`
          : `上次确认敌军在 ${age} 秒前，${last}。现在去向未知`,
        String(this.lastSight.at),
      );
    }

    const sample: Sample = {
      at: capturedAt,
      credits,
      margin,
      queued,
      own: ownUnknown ? undefined : own.length,
      visible: enemies.length,
      hp: new Map(),
    };
    if (first && capturedAt - first.at >= 1000) {
      const seconds = Math.round((capturedAt - first.at) / 1000);
      add(
        'trend',
        english
          ? `Net change over ${seconds} s, credits ${change(first.credits, credits, unknown)}, power surplus ${change(first.margin, margin, unknown)}, training orders ${change(first.queued, queued, unknown)}, friendly units ${change(first.own, sample.own, unknown)}, visible enemies ${change(first.visible, sample.visible, unknown)}. Changes do not imply casualties.`
          : `近 ${seconds} 秒净变化，资金 ${change(first.credits, credits)}，电力余量 ${change(first.margin, margin)}，` +
              `训练单 ${change(first.queued, queued)}，己方单位 ${change(first.own, sample.own)}，可见敌军 ${change(first.visible, sample.visible)}。数量变化不代表战损`,
        [credits === undefined, margin === undefined, queued === undefined, ownUnknown, enemies.length > 0].join('/'),
      );
    }

    const active = new Set<string>();
    let anonymous = 0;
    for (const b of buildings) {
      const kind = b.constructionYard ? 'construction_yard' : queryType(b.typeId);
      if (
        !kind ||
        !['construction_yard', 'refinery', 'barracks', 'war_factory'].includes(kind) ||
        (known(b.health?.current) ?? 1) <= 0
      )
        continue;
      // An anonymous building can be described now but it cannot accumulate pressure across frames.
      const key = kind + '/' + b.id;
      let zone = b.id ? this.zones.get(key) : undefined;
      if (!zone) {
        const count = this.counts.get(kind) ?? 0;
        if (b.id) {
          zone = { id: 'z' + (this.zones.size + 1), ordinal: count + 1 };
          this.zones.set(key, zone);
          this.counts.set(kind, zone.ordinal);
        } else {
          anonymous++;
          zone = { id: 'a' + anonymous, ordinal: 0 };
        }
      }
      const { id } = zone;
      if (b.id) meta.buildings.set(id, b.id);
      const nearby = enemies.filter(
        e => Math.hypot(e.position.x - b.position.x, e.position.y - b.position.y) <= RADIUS,
      );
      const threatened = nearby.length >= 3;
      const hp = b.healthPercentage === undefined ? undefined : Math.round(100 * b.healthPercentage);
      if (b.id && hp !== undefined) sample.hp.set(id, hp);
      const oldHp = b.id ? this.history.find(s => s.hp.has(id))?.hp.get(id) : undefined;
      const damaged = hp !== undefined && oldHp !== undefined && hp < oldHp;
      const low = hp !== undefined && hp <= 40;
      if (kind === 'refinery' && b.id && alive(b) && threatened) {
        active.add(id);
        const since = this.underPressure.get(id) ?? capturedAt;
        this.underPressure.set(id, since);
        if (capturedAt - since >= PRESSURE_MS) facts.pressure.push(id);
      }
      const name = zoneName(kind, zone.ordinal, b.position, world.self.mainBase?.position, english);
      const health = hp === undefined ? unknown : (oldHp !== undefined && oldHp !== hp ? oldHp + '%→' : '') + hp + '%';
      add(
        id,
        english
          ? `${name}, health ${health}, visible living enemies within ${RADIUS} units: ${nearby.length}${nearby.length ? ', ' + composition(nearby, true) : ''}${facts.pressure.includes(id) ? ', sustained pressure' : ''}`
          : `${name}，生命 ${health}，${RADIUS} 内可见存活敌军 ${nearby.length}` +
              (nearby.length ? '，' + composition(nearby) : '') +
              (facts.pressure.includes(id) ? '，已持续受压' : ''),
        [
          b.id ? kind : sequence,
          threatened,
          presence(nearby),
          low,
          hp === undefined,
          active.has(id) ? this.underPressure.get(id) : undefined,
        ].join('/'),
      );
      if (threatened || (damaged && (low || nearby.length)))
        facts.alerts.push({
          priority: damaged || low || facts.pressure.includes(id) ? 'critical' : 'high',
          title: english
            ? (threatened ? 'Enemies near ' : 'Health dropping at ') + name
            : name + (threatened ? '附近敌军集结' : '生命下降'),
          suggestion:
            kind === 'refinery'
              ? english
                ? 'Protect ore collectors and return routes until enemies withdraw.'
                : '优先保护矿车和返厂路线，敌军撤离后再恢复外出作战。'
              : kind === 'construction_yard'
                ? english
                  ? 'Check the construction yard and recall nearby defenders.'
                  : '检查建造场防线，优先调回附近守军。'
                : english
                  ? 'Protect production structures and move rally points to safety.'
                  : '保护生产建筑，将集结点移到安全一侧。',
          evidence: [id],
        });
    }
    for (const id of this.underPressure.keys()) if (!active.has(id)) this.underPressure.delete(id);
    facts.alerts.sort((a, b) => rank[a.priority] - rank[b.priority]);
    facts.alerts.splice(3);
    // One trend sample per half second bounds memory even under bursts. Pressure is checked on every frame.
    if (!first || capturedAt - this.history.at(-1)!.at >= 500) this.history.push(sample);
    return facts;
  }
}
