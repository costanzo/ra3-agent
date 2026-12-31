import { draw, type Point, type Snapshot } from '@ra3-agent/sdk';
import { distance, harvester } from '../../allied-infantry-rush/src/config';
import { polar } from '../../allied-infantry-rush/src/movement';
import { seaRank } from '../../allied-air-rush/src/threats';
import { sea, tank, water, type Fighter, type Target } from '../../allied-armored-push/src/targets';
import { center, Combat, heading, stuck } from './combat';
import { crossing, remaining, type Pace, type Route } from './routes';
import { docks, Fleet } from './fleet';

function value(t: Target) {
  return 'ownership' in t ? seaRank(t) + 1 : harvester(t) ? 0 : 4;
}
const rank = (a: Target, b: Target) => value(a) - value(b);

export class Flank {
  private readonly progress = new Map<string, number>();
  private readonly blocked: Point[] = [];
  private path?: Point[];
  private checked = false;
  private phase = '';
  private landing = false;
  private readonly fleet = new Fleet();
  private readonly exits = new Map<string, Point>();

  constructor(private readonly log: (line: string) => void) {}
  // The home screen gates departure only. Once both cars pass the outer
  // turn, let this pair finish its approach while the land column regroups.
  offshorePair(cars: Fighter[]) {
    return cars.length >= 2 && cars.every(u => (this.progress.get(u.id) ?? 0) >= 3);
  }

  reset(id: string) {
    this.progress.delete(id);
    this.exits.delete(id);
    this.fleet.reset(id);
  }

  assess(f: Snapshot, r: Route, cars: Fighter[], pace: Pace, launch: boolean) {
    for (const u of cars) {
      if (!stuck(u) || !this.path?.some(p => distance(p, u.movement!.target) < 50)) continue;
      if (this.blocked.every(p => distance(p, u.movement!.target) > 45)) {
        this.blocked.push(u.movement!.target);
        this.checked = false;
      }
    }
    if (!this.checked || this.path?.some(p => f.buildings.some(s => distance(s.position, p) < 90))) {
      this.path = crossing(f, r, this.blocked);
      this.checked = true;
    }
    const path = this.path;
    if (!path || !launch || cars.length < 2) this.landing = false;
    if (!path) return { ready: false, seconds: Infinity };
    draw(f, { type: 'path', points: path });
    const yards = docks(f);
    const eta = cars.map(u => {
      const wet = water(f, u.position);
      // A shipyard reinforcement joins the outer lane abeam of the yard.
      // Going back to the original ramp would send it the wrong way.
      if (wet && !this.progress.has(u.id) && yards.some(p => distance(u.position, p) < 360))
        this.exits.set(u.id, { x: u.position.x, y: path[2].y });
      let stage = this.progress.get(u.id) ?? (wet ? 2 : 0);
      if (!wet && stage < 5 && stage > 1) {
        stage = 0;
        this.exits.delete(u.id);
      }
      const exit = this.exits.get(u.id);
      const route = exit ? path.map((p, i) => (i === 2 ? exit : p)) : path;
      if (
        stage < path.length &&
        (stage !== 2 || launch) &&
        distance(u.position, route[stage]) < (stage === 0 || stage === 5 ? 78 : 105) &&
        wet === (stage > 0 && stage < 5)
      )
        stage++;
      this.progress.set(u.id, stage);
      return stage >= 5 ? 0 : pace.seconds(u.id, remaining(u.position, route.slice(stage, 5)), 95);
    });
    const ready = launch && cars.length >= 2 && eta.every(t => t === 0);
    return { ready, seconds: launch && cars.length >= 2 ? Math.max(...eta) : Infinity };
  }

  step(
    f: Snapshot,
    r: Route,
    cars: Fighter[],
    targets: Target[],
    orders: Combat,
    plan: { launch: boolean; release: boolean; cleanup: boolean; defendedBeach: boolean },
  ) {
    const { launch, release, cleanup, defendedBeach } = plan;
    const path = this.path;
    const offshore = targets.filter(t => sea(f, t)).sort(rank);
    const fleet = this.fleet.step(f, r, cars, offshore, orders, launch);
    const team = center(cars, r.home);
    const atShore = cars.some(u => (this.progress.get(u.id) ?? 0) >= 5);
    const danger =
      defendedBeach || targets.some(t => !('ownership' in t) && tank(t) && distance(t.position, team) < 410);
    if (danger || cleanup) this.landing = false;
    else if (release) this.landing = true;
    const together = cars.every(u => (this.progress.get(u.id) ?? 0) >= 2);
    const phase = cleanup
      ? '海上收尾'
      : !path
        ? '岸口受阻'
        : !launch
          ? '激流护矿'
          : this.landing && !danger
            ? '登陆袭矿'
            : atShore
              ? '敌岸待机'
              : together
                ? '外海绕行'
                : '入海会合';
    if (cars.length && phase !== this.phase) this.log((this.phase = phase));
    for (const u of cars) {
      if (!u.available) continue;
      const stage = this.progress.get(u.id) ?? 0;
      const wet = water(f, u.position);
      const visible = targets.filter(t => distance(t.position, u.position) < 400).sort(rank);
      const retreat = atShore && (danger || cars.length < 2 || cleanup) && stage >= 5;
      if (
        !retreat &&
        (orders.shoot(
          u,
          visible.filter(t => value(t) <= 1),
          '截击矿车与矿场',
        ) ||
          orders.shoot(u, visible, '激流突袭'))
      )
        continue;
      if (cleanup && wet) {
        fleet.join(u);
        continue;
      }
      if (path && retreat) {
        if (distance(u.position, path[4]) > 80) orders.walk(u, path[4], 'withdraw', 97, '撤回外海', 'both');
        else this.progress.set(u.id, 5);
        continue;
      }
      const exit = this.exits.get(u.id);
      if (wet && stage === 2 && exit) {
        fleet.sail(u, exit, '船坞激流驶向外海', 71);
        continue;
      }
      if (!path || !launch) {
        if (!wet && stage < 5) {
          const scout = path && cars.indexOf(u) > 0;
          const watch = polar(r.home, heading(r.home, r.land[0]), 240);
          orders.walk(u, scout ? path[0] : watch, 'screen', 70, scout ? '侦察近岸' : '护矿警戒');
        } else if (path && stage < 3) orders.walk(u, path[1], 'screen', 70, '近岸警戒', 'sea');
        continue;
      }
      if (stage === 2 && !together && cars.length >= 2) continue;
      if (stage >= 5 && !this.landing) continue;
      if (stage < path.length) {
        orders.walk(
          u,
          path[stage],
          'flank',
          71,
          phase,
          stage === 0 ? 'land' : stage === 1 || stage === 5 ? 'both' : 'sea',
        );
      } else {
        const prey = visible.find(t => value(t) < 3);
        const point = prey ? polar(prey.position, heading(prey.position, u.position), 105) : r.stand;
        orders.walk(u, point, 'raid', 73, '侦察侧矿', 'both');
      }
    }
    if (fleet.engaged && fleet.anchor && !atShore) return { flank: fleet.anchor.position, preferFlank: true };
    return {
      flank: cars.length ? team : undefined,
      preferFlank: atShore || cars.some(u => targets.some(t => distance(t.position, u.position) < 260)),
    };
  }
}
