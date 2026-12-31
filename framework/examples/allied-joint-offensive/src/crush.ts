import {
  arrivalRadius,
  crushMatchup,
  moveTo,
  unitDomain,
  unitProfile,
  type CommandResult,
  type Point,
  type Snapshot,
  type UnitContact,
} from '@ra3-agent/sdk';
import { alive, tank, type Fighter, type Target } from '../../allied-armored-push/src/targets';
import { distance } from '../../allied-infantry-rush/src/config';
import { clearance, polar } from '../../allied-infantry-rush/src/movement';
import { safeRoute, type Tower } from '../../allied-infantry-rush/src/towers';
import type { Combat } from './combat';
import { passage } from './routes';

const reach = 160;
const width = 16;
const beyond = arrivalRadius + 30;
const antiArmor = new Set(['JapanAntiVehicleInfantry', 'AlliedAntiVehicleInfantry', 'SovietAntiVehicleInfantry']);
const key = (t: UnitContact) => t.playerId + '/' + t.id;

function infantry(f: Snapshot, t: Target): t is UnitContact {
  if ('ownership' in t || t.targetKind !== 'infantry' || !t.health || !t.id || t.playerId === undefined) return false;
  if (t.playerId === f.roster?.self.id || f.roster?.allies?.some(a => a.id === t.playerId)) return false;
  const domain = unitDomain(t);
  const profile = unitProfile(t);
  return (
    (!domain || domain === 'ground') &&
    t.weaponMode !== '掘地' &&
    !!profile?.kindOf.includes('INFANTRY') &&
    profile.template !== 'JapanAntiVehicleInfantry_Ambush'
  );
}

// Exclude infantry behind the tank and beyond the intended contact point.
function inLane(from: Point, to: Point, p: Point, margin: number) {
  const dx = to.x - from.x,
    dy = to.y - from.y;
  const along = dx * (p.x - from.x) + dy * (p.y - from.y);
  return along > 0 && along <= dx * dx + dy * dy && clearance(from, to, p) <= margin;
}

function clear(f: Snapshot, u: Fighter, end: Point, towers: Tower[]) {
  const from = u.position;
  // A vehicle leaving the factory may already be inside its clearance margin.
  const blocks = (p: Point, margin: number) => clearance(from, end, p) < Math.min(margin, distance(from, p)) - 0.01;
  return (
    passage(f, from, end, 'land') &&
    safeRoute(from, end, towers) &&
    !f.buildings.some(b => alive(b) && blocks(b.position, 65)) &&
    !f.terrain?.landmarks?.oreNodes.some(p => blocks(p, 55)) &&
    !f.vehicles?.some(v => v.id !== u.id && alive(v) && blocks(v.position, 30)) &&
    !f.observedUnits.some(
      v =>
        v.ownership !== 'enemy' &&
        v.targetKind === 'vehicle' &&
        !v.contained &&
        !v.airborne &&
        v.controlId !== u.id &&
        alive(v) &&
        blocks(v.position, 30),
    ) &&
    !f.enemies.some(
      t =>
        alive(t) &&
        !t.airborne &&
        (tank(t) || unitProfile(t)?.family.includes('AntiVehicleVehicle') || t.typeId === '0xD741D327'
          ? clearance(from, end, t.position) < 180
          : t.targetKind === 'vehicle' && blocks(t.position, 35)),
    )
  );
}

type Run = { end: Point; remaining: number; progressAt: number; until: number; cancel?: boolean };

export class Crush {
  private readonly runs = new Map<string, Run>();
  private readonly retry = new Map<string, number>();
  private readonly refused = new Map<string, Point[]>();
  private readonly reserved = new Map<string, number>();
  private frame!: Snapshot;
  private towers?: Tower[];

  constructor(private readonly orders: Pick<Combat, 'send'>) {}

  feedback({ action, status, retryable, reason }: CommandResult, now: number) {
    const denied = status === 'rejected' || retryable === false;
    if (action.type === 'stop' && action.task?.id === 'joint-break-off') {
      if (status !== 'skipped' || denied) {
        this.runs.delete(action.unitId);
        this.retry.set(action.unitId, denied ? Infinity : now + 5000);
      }
      return;
    }
    if (action.type !== 'move' || action.task?.id !== 'joint-crush') return;
    const id = action.unitId;
    if (status === 'submitted' || status === 'confirmed') {
      // Confirmation means the tank started moving. It may still be several seconds from contact.
      this.retry.delete(id);
      if (!this.runs.has(id))
        this.runs.set(id, { end: action.target, remaining: Infinity, progressAt: now, until: now + 4500 });
    } else if (denied || status === 'unknown') {
      this.runs.delete(id);
      this.retry.set(id, now + 5000);
      // Repeating a permanently blocked proposal would also suppress the fallback shot.
      if (denied || reason === 'observation_timeout')
        this.refused.set(id, [...(this.refused.get(id) ?? []), action.target]);
    }
  }

  begin(f: Snapshot, towers?: Tower[]) {
    this.frame = f;
    this.towers = towers;
    for (const [id, time] of this.reserved) if (time < f.capturedAt) this.reserved.delete(id);
    for (const [id, time] of this.retry) if (time <= f.capturedAt) this.retry.delete(id);
    for (const [id, run] of this.runs)
      if (f.manualUnits?.includes(id) || f.capturedAt > run.until + 5000 || !f.vehicles?.some(v => v.id === id))
        this.runs.delete(id);
  }

  private maintain(u: Fighter, run: Run, fit: boolean, nearby: UnitContact[]) {
    const f = this.frame;
    const m = u.movement;
    const from = u.position;
    const left = distance(from, run.end);
    if (
      !m ||
      m.mode !== 'force' ||
      distance(m.target, run.end) >= 1 ||
      (m.state !== 'moving' && m.state !== 'submitted') ||
      left <= arrivalRadius
    ) {
      this.runs.delete(u.id);
      this.retry.set(u.id, f.capturedAt + (left <= beyond ? 2000 : 5000));
      return false;
    }
    if (left < run.remaining - 8) {
      run.remaining = left;
      run.progressAt = f.capturedAt;
    }
    const ahead = nearby.filter(t => inLane(from, run.end, t.position, width + 8));
    // Finish crossing even if the victim disappears on contact.
    if (
      !run.cancel &&
      fit &&
      (ahead.length || left <= beyond) &&
      f.capturedAt < run.until &&
      f.capturedAt - run.progressAt < 1500 &&
      this.towers &&
      clear(f, u, run.end, this.towers)
    ) {
      // Give the first tank room to clear a surviving target before another pass.
      for (const t of ahead) this.reserved.set(key(t), f.capturedAt + (distance(from, t.position) <= 40 ? 3000 : 0));
      return true;
    }
    // A stop may lose arbitration or the tank may still be awaiting confirmation.
    // Keep cancelling until a receipt or a changed movement releases this tank.
    run.cancel = true;
    if (u.available) this.orders.send({ type: 'stop', unitId: u.id }, 'break-off', 97, '中止碾压');
    return true;
  }

  assign(group: Fighter[], targets: Target[], allowed: (u: Fighter) => boolean = () => true) {
    const f = this.frame;
    const assigned = new Set<Fighter>();
    const options: { unit: Fighter; end: Point; hits: UnitContact[]; score: number }[] = [];
    const soldiers = targets.filter((t): t is UnitContact => infantry(f, t));
    for (const u of group) {
      if (u.kind !== 'guardian') continue;
      const from = u.position;
      const fit = allowed(u) && u.health.max > 0 && u.health.current >= u.health.max * 0.5 && !u.shrunk && !u.overWater;
      const nearby = fit
        ? soldiers.filter(t => distance(from, t.position) <= reach && crushMatchup(u, t)?.comparison === 'higher')
        : [];
      const run = this.runs.get(u.id);
      if (run) {
        if (this.maintain(u, run, fit, nearby)) assigned.add(u);
        continue;
      }
      if (!u.available || !this.towers || this.retry.has(u.id)) continue;
      for (const t of nearby) {
        const p = t.position;
        if (distance(from, p) < 1) continue;
        const angle = Math.atan2(p.y - from.y, p.x - from.x);
        const alignment = u.facing === undefined ? 0 : Math.cos(angle - u.facing);
        if (alignment < -0.25) continue;
        const end = polar(p, angle, beyond);
        if (
          this.refused.get(u.id)?.some(point => distance(point, end) <= arrivalRadius) ||
          !clear(f, u, end, this.towers)
        )
          continue;
        const hits = nearby.filter(v => inLane(from, p, v.position, width));
        const threats = hits.filter(v => antiArmor.has(unitProfile(v)?.family ?? '')).length;
        const score = hits.length * 200 + threats * 90 + alignment * 60 - distance(from, p);
        options.push({ unit: u, end, hits, score });
      }
    }
    for (const { unit, end, hits } of options.sort((a, b) => b.score - a.score)) {
      if (assigned.has(unit) || hits.some(t => this.reserved.has(key(t)))) continue;
      if (!this.orders.send(moveTo(unit, end, 'force'), 'crush', 98, '碾压步兵')) continue;
      assigned.add(unit);
      for (const t of hits) this.reserved.set(key(t), f.capturedAt);
    }
    return assigned;
  }
}
