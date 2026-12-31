import { gameName } from '../../i18n/game';
import { tr } from '../../i18n';
import type { Action } from '../../../../../framework/sdk/src';
import { orders } from '../../i18n/orders';
import { queryType, gameObject, isStructure } from '../../../../../framework/sdk/src/catalog';
import type { ReplayBattle, ReplayObject, ReplayPosition, ReplaySample } from '../../replay-battle';
import type { BattleEvent } from './battle-report';
import { BuildingDamageTracker, maxSampleGapMs, scoutRadius } from './building-damage';

const names = new Map(
  Object.entries({
    construction_yard: 'replay.constructionYard',
    GuardianTank: 'replay.guardianTank',
    ApolloFighter: 'replay.apolloFighter',
    TsunamiTank: 'replay.tsunamiTank',
    ImperialWarrior: 'replay.imperialWarrior',
    MechaTengu: 'replay.mechaTengu',
    HammerTank: 'replay.hammerTank',
    SovietWarFactory: 'replay.sovietWarFactory',
    JapanConstructionYard: 'replay.empireConstructionYard',
  } as const),
);

export function replayName(type: string) {
  const entry = gameObject(type);
  if (entry && !type.startsWith('0x'))
    return gameName(entry.name, type).replace(/^盟军(?=发电厂|工程师|矿石精炼厂)/, '');
  const key = names.get(type) ?? names.get(queryType(type) ?? '');
  return entry ? gameName(entry.name, type) : key ? tr(key) : type;
}

// Hit-test the current projection so a moving or vanished unit can't leave a stale label.
export function nearestMarker<T extends { x: number; y: number }>(
  markers: T[],
  pointer: { x: number; y: number } | undefined,
  radius: number,
) {
  if (!pointer) return;
  let nearest: T | undefined;
  let distance = radius * radius;
  for (const marker of markers) {
    const d = (marker.x - pointer.x) ** 2 + (marker.y - pointer.y) ** 2;
    if (d <= distance) {
      distance = d;
      nearest = marker;
    }
  }
  return nearest;
}

export function replayAction(action: Action) {
  if (action.type === 'move' && action.target) {
    const { x, y } = action.target;
    return action.unitId + ' ' + tr('replay.moveTo') + Math.round(x) + ', ' + Math.round(y) + ')';
  }
  return orders().describe(action);
}

// Binary search works in both directions and never shows a future observation.
export function sampleAt(samples: ReplaySample[], time: number) {
  let low = 0,
    high = samples.length;
  while (low + 1 < high) {
    const mid = (low + high) >>> 1;
    if (samples[mid].time <= time) low = mid;
    else high = mid;
  }
  return low;
}

export function orderPoints(battle: ReplayBattle, sample: ReplaySample, action: Action) {
  const find = (test: (o: ReplayObject) => boolean) => {
    const p = sample.positions.find(([key]) => test(battle.objects[key]));
    if (p) return { x: p[1], y: p[2], object: battle.objects[p[0]] };
  };
  const from = find(
    o =>
      o.side === 'local' &&
      ('unitId' in action
        ? !o.building && (o.controlId ?? o.id) === action.unitId
        : 'buildingId' in action && o.building && o.id === action.buildingId),
  );
  const target =
    action.type === 'attack'
      ? find(
          o =>
            o.side === 'enemy' &&
            o.id === action.targetId &&
            o.player === action.playerId &&
            o.building === (action.targetType === 'building'),
        )
      : undefined;
  const to = action.type === 'move' ? action.target : 'position' in action ? action.position : target;
  return { from, to, target };
}

export type ReplayNotice = BattleEvent & { index: number };
export function replayNews(battle: ReplayBattle) {
  const updates: ReplayNotice[][] = [];
  const damage = new BuildingDamageTracker<number>();
  let previous = new Map<number, ReplayPosition>();
  let recent: ReplayNotice[] = [];
  const groups = new Map<BattleEvent['kind'], { start: number; names: Map<string, number>; id: string }>();
  for (const [index, sample] of battle.samples.entries()) {
    const prior = battle.samples[index - 1];
    const continuous = prior && !sample.breakBefore;
    if (!continuous || sample.time - prior.time > maxSampleGapMs) damage.reset();
    const current = new Map(sample.positions.map(p => [p[0], p]));
    const changes = new Set<BattleEvent['kind']>();
    const note = (kind: BattleEvent['kind'], text: string, id = index + '/' + kind) => {
      recent = [{ id, kind, text, index, time: sample.time / 1000 }, ...recent.filter(n => n.id !== id)].slice(0, 50);
    };
    const group = (kind: BattleEvent['kind'], name: string) => {
      let batch = groups.get(kind);
      if (!batch || sample.time - batch.start >= 1000) {
        batch = { start: sample.time, names: new Map(), id: index + '/' + kind };
        groups.set(kind, batch);
      }
      batch.names.set(name, (batch.names.get(name) ?? 0) + 1);
      changes.add(kind);
    };
    if (!continuous) {
      groups.clear();
      note('observation', index ? tr('replay.observationResumed') : tr('replay.observationStarted'));
    } else {
      if (sample.power !== undefined && prior.power !== undefined && sample.power < 0 !== prior.power < 0)
        note('power', sample.power < 0 ? tr('replay.lowPower') : tr('replay.powerRestored'));
      for (const order of sample.orders ?? []) {
        const building = isStructure(order);
        group(building ? 'build' : 'production', replayName(order));
      }
      if (!sample.incomplete && !prior.incomplete) {
        for (const [key, p] of previous) {
          const obj = battle.objects[key];
          if (obj.side === 'local' && obj.id && p[3] !== 0 && !current.has(key))
            group('removed', replayName(obj.type) || (obj.building ? tr('common.buildings') : tr('common.unitsLabel')));
        }
      }
    }
    for (const [key, p] of current) {
      const obj = battle.objects[key];
      if (obj.side !== 'local' && obj.side !== 'enemy') continue;
      const name = replayName(obj.type) || (obj.building ? tr('common.buildings') : tr('common.unitsLabel'));
      const before = continuous ? previous.get(key) : undefined;
      if (obj.side === 'enemy' && obj.building && obj.id) {
        damage.observe(key, { x: p[1], y: p[2], id: obj.id, name }, sample.time, before?.[3] ?? null, p[3]);
      }
      if (p[3] === 0) {
        if ((obj.id || obj.building) && (before?.[3] ?? 0) > 0)
          group(obj.side === 'local' ? 'lost' : obj.building ? 'destroyed' : 'eliminated', name);
      } else if (!before) {
        if (obj.side === 'enemy') group('spotted', name);
        else if (continuous && !sample.incomplete && !prior.incomplete) {
          const captured =
            obj.building &&
            obj.id &&
            prior.positions.some(([key]) => {
              const old = battle.objects[key];
              return old.building && old.side === 'neutral' && old.id === obj.id && old.type === obj.type;
            });
          group(captured ? 'captured' : obj.produced ? 'production' : 'added', name);
        }
      }
    }
    const destroyed = damage.check(sample.time, current, site => {
      if (sample.incomplete) return false;
      let scouted = false;
      for (const [key, x, y, hp] of sample.positions) {
        const obj = battle.objects[key];
        if (obj.building) {
          if (obj.id === site.id || (x === site.x && y === site.y)) return false;
        } else if (obj.side === 'local' && hp && Math.hypot(x - site.x, y - site.y) <= scoutRadius) {
          scouted = true;
        }
      }
      return scouted;
    });
    for (const name of destroyed) group('destroyed', name);
    for (const kind of changes) {
      const batch = groups.get(kind)!;
      const text = [...batch.names]
        .map(([name, n]) => (n > 1 ? name + ' ×' + n : name))
        .join(tr('common.listSeparator'));
      const side =
        kind === 'spotted' || kind === 'eliminated' || kind === 'destroyed'
          ? tr('feed.hostile', { name: text })
          : kind === 'lost'
            ? tr('feed.friendly', { name: text })
            : text;
      note(kind, side, batch.id);
    }
    // Each version contains only the arrivals known at that instant, even after seeking backward.
    updates.push(recent);
    previous = current;
  }
  return updates;
}
