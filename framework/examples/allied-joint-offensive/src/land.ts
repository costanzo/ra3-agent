import { attackOrderReason, draw, type Point, type Snapshot } from '@ra3-agent/sdk';
import { distance } from '../../allied-infantry-rush/src/config';
import { clearance, polar } from '../../allied-infantry-rush/src/movement';
import { type Tower } from '../../allied-infantry-rush/src/towers';
import { factory } from '../../allied-air-rush/src/threats';
import { flying, objective, sea, tank, type Fighter, type Target } from '../../allied-armored-push/src/targets';
import { center, Combat, count, heading, hp } from './combat';
import { passage, remaining, type Pace, type Route } from './routes';

export function screen(group: Fighter[]) {
  return count(group, 'peacekeeper') >= 2 && count(group, 'javelin') >= 3;
}
const healthy = (u: Fighter) => u.health && hp(u) >= 0.55;
const missiles = (army: Fighter[]) => army.filter(u => u.kind === 'javelin' && healthy(u));
const armor = (army: Fighter[]) => army.filter(u => u.kind === 'guardian' && u.health && hp(u) >= 0.35);
const ready = (f: Snapshot, group: Fighter[]) =>
  screen(group) &&
  missiles(group).length >= 2 &&
  armor(group).length >= 2 &&
  group.some(
    u =>
      u.kind === 'ifv' &&
      (!u.weaponMode || u.weaponMode === '导弹') &&
      !f.evacuations?.some(g => g.containerId === u.id && g.passengers.length > 0),
  );

function slot(f: Snapshot, u: Fighter, army: Fighter[], anchor: Point, angle: number) {
  const row = army.filter(v => v.kind === u.kind);
  const offset = (row.indexOf(u) - (row.length - 1) / 2) * 58;
  const depth = u.kind === 'ifv' ? 135 : u.kind === 'javelin' ? 95 : u.kind === 'peacekeeper' ? 35 : 0;
  // A formation offset across a cliff can send one missile trooper back down the eastern ramp.
  for (const width of [1, 0.65, 0.35]) {
    const point = polar(polar(anchor, angle, -depth * width), angle + Math.PI / 2, offset * width);
    if (passage(f, anchor, point, 'land')) return point;
  }
  return anchor;
}

function painter(f: Snapshot, orders: Combat, group: Fighter[], targets: Target[]) {
  const tanks = armor(group).filter(u => u.available);
  const active = f.vehicles?.find(u => u.kind === 'guardian' && u.alternateMode);
  if (active && !tanks.includes(active)) return;
  const guns = tanks.filter(u => !u.alternateMode).flatMap(u => orders.fire.choose(f, u, targets)?.target ?? []);
  for (const u of active ? [active] : tanks) {
    if (!orders.fire.switchable(u, true)) continue;
    const shared = guns.filter(t => 'ownership' in t || t.targetKind === 'vehicle');
    const mark = orders.fire.choose(f, u, shared, true);
    if (!mark || !attackOrderReason(f, { ...u, alternateMode: false }, mark.order)) continue;
    if (!u.alternateMode && orders.fire.choose(f, u, targets)) continue;
    return { unit: u, target: mark.target };
  }
}

export class Land {
  private stage = 0;
  private attack = false;
  private phase = '';
  private regroup = false;
  private descended = false;
  constructor(private readonly log: (line: string) => void) {}

  assess(f: Snapshot, r: Route, group: Fighter[], towers: Tower[], targets: Target[], pace: Pace, hold: boolean) {
    const last = r.land.length - 1,
      crest = r.land[last];
    const nearby = (goal: Point) => group.filter(u => distance(u.position, goal) <= 250);
    const atTop = nearby(crest);
    const blocked =
      towers.filter(t => clearance(crest, r.foot, t.position) < t.radius + 70).length >= 2 ||
      targets.filter(t => !('ownership' in t) && tank(t) && distance(t.position, r.foot) < 420).length >= 3;
    const weak = armor(group).length < 2 || missiles(group).length < 2;
    // A truncated local roster cannot prove losses or authorize a new push.
    const complete = f.roster?.self.unitsComplete !== false;
    if (hold) {
      this.stage = 0;
      this.attack = this.regroup = false;
    } else if (this.attack && ((complete && weak) || blocked)) {
      this.stage = last - 1;
      this.attack = false;
      this.regroup = true;
    } else if (!this.attack && complete) {
      // Infantry can secure our own crest. Beyond it, a tank still leaving the
      // factory cannot cover the next leg, even if the global roster is full.
      if (!this.regroup && this.stage > 1 && weak) {
        this.stage = 1;
        this.regroup = true;
      }
      const here = nearby(r.land[this.stage]);
      if (this.regroup && ready(f, here)) this.regroup = false;
      if (!this.regroup) {
        if (ready(f, atTop)) this.stage = last;
        else if (this.stage < last && (this.stage === 0 ? screen(here) : ready(f, here))) this.stage++;
      }
    }
    if (!this.attack) this.descended = false;
    const eta = (u: Fighter) =>
      pace.seconds(
        u.id,
        Math.max(0, remaining(u.position, r.land.slice(this.stage)) - 200),
        u.kind === 'javelin' || u.kind === 'peacekeeper' ? 42 : 72,
      );
    const arrivals = (kind: Fighter['kind'], n: number) =>
      group
        .filter(u => u.kind === kind)
        .map(eta)
        .sort((a, b) => a - b)[n - 1] ?? Infinity;
    const seconds =
      ready(f, group) && !blocked && !hold && !this.regroup && complete
        ? Math.max(arrivals('guardian', 2), arrivals('javelin', 3), arrivals('peacekeeper', 2), arrivals('ifv', 1))
        : Infinity;
    return {
      ready: !hold && complete && !blocked && !this.regroup && ready(f, atTop),
      seconds,
      blocked,
      attacking: this.attack,
    };
  }

  step(
    f: Snapshot,
    r: Route,
    group: Fighter[],
    targets: Target[],
    orders: Combat,
    release: boolean,
    hold: boolean,
    light: boolean,
  ) {
    if (release) this.attack = true;
    const crest = r.land.at(-1)!;
    const front = center(group, r.home);
    const exposed = objective(f, targets, front);
    const base = targets.find(t => 'ownership' in t && !sea(f, t));
    const armorAtMine = targets.some(t => !('ownership' in t) && tank(t) && distance(t.position, r.mine) < 380);
    const production = armorAtMine
      ? targets.find(t => 'ownership' in t && factory(t) && distance(t.position, r.foot) < 650)
      : undefined;
    const aim = production ?? exposed ?? base;
    if (this.attack && armor(group).some(u => distance(u.position, r.foot) < 220)) this.descended = true;
    const anchor = this.attack ? (this.descended ? (aim?.position ?? r.enemy) : r.foot) : r.land[this.stage];
    const phase = hold
      ? '坡脚警戒'
      : this.regroup
        ? '撤回高地补员'
        : this.attack
          ? '装甲下坡'
          : light
            ? '轻装守坡'
            : this.stage === r.land.length - 1
              ? '敌坡顶整队'
              : this.stage
                ? '高地推进'
                : '坡脚集结';
    if (this.phase !== phase) this.log((this.phase = phase));
    draw(f, { type: 'circle', center: anchor, radius: 250 });
    draw(f, { type: 'text', at: anchor, text: phase });
    const screenAtFront = missiles(group).filter(u => distance(u.position, front) < 380).length;
    const late = (u: Fighter) => this.attack && distance(u.position, r.home) < distance(crest, r.home) - 300;
    const wait = (u: Fighter) =>
      this.attack &&
      screenAtFront < 2 &&
      u.kind === 'guardian' &&
      distance(u.position, anchor) < distance(front, anchor);
    const charging = orders.crush.assign(group, targets, u => !hold && !this.regroup && !late(u) && !wait(u));
    const mark = painter(
      f,
      orders,
      group.filter(u => !charging.has(u)),
      targets.filter(t => !orders.stale(t)),
    );
    for (const u of group) {
      if (!u.available || charging.has(u)) continue;
      const fallback = this.regroup && distance(u.position, anchor) > 220;
      const paint = mark?.unit === u;
      if (!fallback && orders.weapon(u, paint)) continue;
      if (!fallback && orders.shoot(u, paint ? [mark.target] : targets, '正面集火')) continue;
      // New arrivals join behind the crest. An existing tank does not push on alone.
      const bearing = this.attack ? heading(crest, r.foot) : heading(r.land[this.stage - 1] ?? r.home, anchor);
      let point = slot(f, u, group, late(u) ? crest : wait(u) ? front : anchor, bearing);
      if (this.attack && this.descended && !late(u) && !wait(u)) {
        const close = targets.find(t => !('ownership' in t) && !flying(t) && distance(t.position, u.position) < 370);
        const goal = close?.position ?? anchor;
        const range = u.kind === 'javelin' ? 170 : u.kind === 'peacekeeper' ? 85 : 110;
        point = polar(goal, heading(goal, u.position), range);
      }
      const lead = !this.attack && !this.regroup && this.stage > 1 && u.kind === 'guardian';
      orders.walk(u, point, 'front', fallback ? 97 : lead ? 70 : 68, phase);
    }
  }
}
