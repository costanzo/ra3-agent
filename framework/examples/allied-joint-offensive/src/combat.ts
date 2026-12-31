import {
  draw,
  moveTo,
  propose,
  unitActionReason,
  validDestination,
  type Action,
  type Actor,
  type CommandResult,
  type PathManager,
  type Point,
  type Snapshot,
  type UnitAction,
} from '@ra3-agent/sdk';
import { distance } from '../../allied-infantry-rush/src/config';
import { polar } from '../../allied-infantry-rush/src/movement';
import type { Tower } from '../../allied-infantry-rush/src/towers';
import { FireControl, type Fighter, type Target } from '../../allied-armored-push/src/targets';
import { Crush } from './crush';
import { dry, passage } from './routes';

export const hp = (u: Fighter | Actor) => (u.health && u.health.max > 0 ? u.health.current / u.health.max : 1);
export const heading = (from: Point, to: Point) => Math.atan2(to.y - from.y, to.x - from.x);
export const count = (army: Fighter[], kind: Fighter['kind']) => army.filter(u => u.kind === kind).length;
export const center = (army: Fighter[], fallback: Point) =>
  army.length
    ? {
        x: army.reduce((s, u) => s + u.position.x, 0) / army.length,
        y: army.reduce((s, u) => s + u.position.y, 0) / army.length,
      }
    : fallback;
export const stuck = (u: Fighter | Actor) => u.movement?.state === 'failed' || u.movement?.state === 'stuck';
export const moving = (u: Fighter | Actor) => u.movement?.state === 'moving' || u.movement?.state === 'submitted';
const key = (t: Target) => [t.playerId, 'ownership' in t ? 'building' : 'unit', t.id].join('/');

export class Combat {
  readonly fire = new FireControl();
  readonly crush = new Crush(this);
  private readonly modeReady = new Map<string, number>();
  private focused = new Map<string, { since: number; low: number; retry: number }>();
  private clock = 0;
  private feedbackAt = new Map<string, number>();
  private claimed = new Set<string>();
  private orders: Action[] = [];
  private frame!: Snapshot;
  private path?: PathManager;

  constructor(private readonly log: (line: string) => void) {}
  begin(frame: Snapshot, targets: Target[], path?: PathManager, towers?: Tower[]) {
    this.frame = frame;
    this.path = path;
    this.clock = frame.capturedAt;
    this.orders = [];
    this.claimed.clear();
    this.fire.begin(frame);
    this.crush.begin(frame, towers);
    for (const [id, at] of this.modeReady) if (at <= this.clock) this.modeReady.delete(id);
    for (const [id, watch] of this.focused) {
      const t = targets.find(t => key(t) === id);
      if (!t?.health) {
        this.focused.delete(id);
        continue;
      }
      if (t.health.current < watch.low) {
        if (watch.low !== Infinity) this.log('观察到目标掉血 · ' + id);
        watch.low = t.health.current;
        watch.since = this.clock;
        watch.retry = 0;
      } else if (this.clock - watch.since >= 12000) {
        watch.retry = this.clock + 3500;
        watch.since = watch.retry;
        this.log('目标持续未掉血，调整射位 · ' + id);
      }
    }
    return this.orders;
  }

  feedback(result: CommandResult) {
    const { action, sequence, status } = result;
    if (!('unitId' in action) || !action.task?.id.startsWith('joint-')) return;
    if (sequence !== undefined) {
      if (sequence < (this.feedbackAt.get(action.unitId) ?? -1)) return;
      this.feedbackAt.set(action.unitId, sequence);
    }
    this.fire.feedback(result);
    this.crush.feedback(result, this.clock);
    // ToggleTargetPainter has a two-second reload. An early reversal can permanently lose that order.
    if (
      action.type === 'set_mode' &&
      action.task.id === 'joint-weapon' &&
      (status === 'submitted' || status === 'confirmed')
    )
      this.modeReady.set(action.unitId, this.clock + 2200);
    if (action.type === 'attack' && status === 'submitted') {
      const id = [action.playerId, action.targetType, action.targetId].join('/');
      if (!this.focused.has(id)) {
        this.focused.set(id, { since: this.clock, low: Infinity, retry: 0 });
        this.log('已提交集火 · ' + id);
      }
    }
  }

  stale(target: Target) {
    return (this.focused.get(key(target))?.retry ?? 0) > this.clock;
  }

  weapon(u: Fighter, paint: boolean) {
    return (
      u.kind === 'guardian' &&
      u.alternateMode !== paint &&
      !this.modeReady.has(u.id) &&
      this.fire.switchable(u, paint) &&
      this.send({ type: 'set_mode', unitId: u.id, alternate: paint }, 'weapon', 94, paint ? '后车指示' : '恢复主炮')
    );
  }

  send(action: UnitAction, id: string, priority: number, source: string) {
    if (this.claimed.has(action.unitId) || unitActionReason(this.frame, action)) return false;
    this.claimed.add(action.unitId);
    this.orders.push(
      propose(this.frame, 'joint-' + id, action, {
        priority,
        source,
        ...(action.type === 'attack' && { retryOnRejection: true }),
      }),
    );
    return true;
  }

  shoot(u: Fighter, targets: Target[], source: string, priority = 92) {
    const shot = this.fire.choose(
      this.frame,
      u,
      targets.filter(
        t =>
          !this.stale(t) &&
          !(u.kind === 'guardian' && u.alternateMode && !('ownership' in t) && t.targetKind === 'infantry'),
      ),
    );
    if (!shot) return false;
    draw(this.frame, { type: 'line', from: u.position, to: shot.target.position });
    return !!this.fire.active(shot.order) || this.send(shot.order, 'focus', priority, source);
  }

  walk(
    u: Fighter | Actor,
    goal: Point,
    id: string,
    priority: number,
    source: string,
    domain: 'land' | 'sea' | 'both' = 'land',
  ) {
    if (!u.available || this.claimed.has(u.id)) return;
    const f = this.frame;
    const valid = (p: Point) =>
      validDestination(f, p) &&
      (!stuck(u) || distance(u.movement!.target, p) > 45) &&
      (domain === 'both' || (domain === 'land' ? dry(f, p) : passage(f, u.position, p, 'water')));
    let point = goal;
    if (!valid(goal)) {
      const other = Array.from({ length: 8 }, (_, i) => polar(goal, (i * Math.PI) / 4, 70)).find(valid);
      if (!other) return;
      point = other;
    }
    if (moving(u) && distance(u.movement!.target, point) < 55) return;
    // Let the engine follow a clear segment. Only re-query static routing when a turn is necessary.
    if (domain === 'land' && this.path && (stuck(u) || !passage(f, u.position, point, 'land'))) {
      if (moving(u) && distance(u.movement!.target, point) < distance(u.position, point)) return;
      const step = this.path.nextGroundStep(u.position, point);
      if (step.state === 'move' && valid(step.target)) point = step.target;
    }
    this.send(moveTo(u, point), id, priority, source);
  }
}
