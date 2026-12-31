import { draw, gameObject, type CommandResult, type PathManager, type Point, type Snapshot } from '@ra3-agent/sdk';
import { distance, harvester } from '../../allied-infantry-rush/src/config';
import { Intelligence } from '../../allied-infantry-rush/src/intelligence';
import { polar } from '../../allied-infantry-rush/src/movement';
import { seaRank } from '../../allied-air-rush/src/threats';
import {
  alive,
  contacts,
  flying,
  sea,
  tank,
  water,
  type Fighter,
  type Target,
} from '../../allied-armored-push/src/targets';
import { base, Island, Pace } from './routes';
import { center, Combat, heading, hp, moving } from './combat';
import { Land, screen } from './land';
import { Flank } from './flank';

class Rendezvous {
  private waiting?: number;
  private opened = false;
  private expired = false;

  constructor(private readonly log: (line: string) => void) {}
  decide(
    now: number,
    land: { ready: boolean; seconds: number; attacking: boolean },
    flank: { ready: boolean; seconds: number },
    clearFront: boolean,
    clearBeach: boolean,
    lead: number,
  ) {
    if (!land.ready && !flank.ready) {
      this.waiting = undefined;
      this.opened = this.expired = false;
    } else this.waiting ??= now;
    const linked = (land.ready && flank.seconds <= 8) || (flank.ready && (land.attacking || land.seconds <= 8));
    const waitForRear = land.attacking || land.ready ? 0 : land.seconds;
    if (linked && !this.opened) {
      this.opened = true;
      this.log('两线预计相差不超过 8 秒，开始合击');
    }
    const waited = now - (this.waiting ?? now);
    const timeout = waited >= 15000;
    // A depleted column cannot give an ETA. A visible prospector may leave sight
    // again long before a replacement squad reaches the crest.
    const raid =
      flank.ready && !linked && clearBeach && (timeout || (!Number.isFinite(land.seconds) && waited >= 2000));
    if (timeout && !linked && !this.expired) {
      this.expired = true;
      this.log('会合超时，仅攻击暴露目标');
    }
    return {
      push: land.ready && (linked || (timeout && clearFront)),
      // The beach-to-mine leg is shorter than the tank descent. Keep the faster
      // pair offshore until their predicted first volleys are in the same window.
      land: raid || (flank.ready && linked && lead + waitForRear <= 4.5),
    };
  }
}

export class Director {
  private readonly island = new Island();
  private readonly intel = new Intelligence(true);
  private readonly pace = new Pace();
  private readonly repairing = new Set<string>();
  private readonly orders: Combat;
  private readonly land: Land;
  private readonly flank: Flank;
  private readonly timing: Rendezvous;
  private defense?: { position: Point; until: number };
  private origin?: Point;
  private mapName = '';
  private offshoreUntil = 0;
  private searched = false;
  private lastSea = false;

  constructor(private readonly log: (line: string) => void) {
    this.orders = new Combat(log);
    this.land = new Land(log);
    this.flank = new Flank(log);
    this.timing = new Rendezvous(log);
  }
  feedback(result: CommandResult) {
    this.orders.feedback(result);
  }

  private rotate(f: Snapshot, army: Fighter[], home: Point) {
    if (f.roster?.self.unitsComplete)
      for (const id of this.repairing) if (!f.vehicles?.some(u => u.id === id)) this.repairing.delete(id);
    const depot = f.structures.find(b => b.kind === 'war_factory')?.position ?? home;
    for (const u of army) {
      if (!['guardian', 'ifv', 'riptide'].includes(u.kind) || !u.health) continue;
      if (hp(u) < 0.35) this.repairing.add(u.id);
      else if (hp(u) >= 0.85 && this.repairing.delete(u.id) && u.stance === 'hold_ground')
        this.orders.send({ type: 'set_stance', unitId: u.id, stance: 'guard' }, 'rejoin', 80, '维修完毕归队');
      if (!this.repairing.has(u.id)) continue;
      this.flank.reset(u.id);
      if (distance(depot, u.position) > 155 || (moving(u) && distance(u.movement!.target, depot) > 185))
        this.orders.walk(
          u,
          polar(depot, heading(depot, home), 120),
          'service',
          100,
          '回厂维修',
          u.kind === 'riptide' ? 'both' : 'land',
        );
      else if (u.stance && u.stance !== 'hold_ground')
        this.orders.send({ type: 'set_stance', unitId: u.id, stance: 'hold_ground' }, 'service', 91, '留厂维修');
    }
    return army.filter(u => !this.repairing.has(u.id));
  }

  private guard(f: Snapshot, army: Fighter[], home: Point, targets: Target[]) {
    const sites = [home, ...f.structures.filter(b => b.kind === 'refinery').map(b => b.position)];
    const gap = (p: Point) => Math.min(...sites.map(s => distance(s, p)));
    const threats = f.enemies
      .filter(t => alive(t) && !harvester(t) && gap(t.position) <= 650)
      .sort((a, b) => gap(a.position) - gap(b.position));
    const threat = threats[0];
    if (threat) {
      if (!this.defense) this.log('基地或矿区遇袭，召回近处反制部队');
      this.defense = { position: threat.position, until: f.capturedAt + 4000 };
    } else if (this.defense && f.capturedAt >= this.defense.until) {
      this.log('矿区平静，恢复行军');
      this.defense = undefined;
    }
    if (!this.defense) return army;
    const point = this.defense.position;
    const local = targets.filter(t => gap(t.position) < 700 && !sea(f, t));
    const air = threat && (flying(threat) || threat.targetKind === 'aircraft');
    const infantry = threat?.targetKind === 'infantry';
    const guards = new Set<Fighter>();
    const closest = army.slice().sort((a, b) => distance(a.position, point) - distance(b.position, point));
    for (const kind of air
      ? ['ifv', 'javelin']
      : infantry
        ? ['riptide', 'peacekeeper', 'guardian']
        : ['guardian', 'javelin', 'riptide']) {
      const row = closest.filter(u => u.kind === kind && (!water(f, u.position) || distance(u.position, point) < 950));
      for (const u of row.slice(0, kind === 'riptide' ? 1 : 2)) guards.add(u);
    }
    const charging = this.orders.crush.assign([...guards], local);
    for (const u of guards) {
      this.flank.reset(u.id);
      if (
        !u.available ||
        charging.has(u) ||
        this.orders.weapon(u, false) ||
        this.orders.shoot(u, local, '护矿集火', 99)
      )
        continue;
      const distanceToKeep = u.kind === 'javelin' ? 190 : u.kind === 'ifv' ? 145 : 95;
      this.orders.walk(
        u,
        polar(point, heading(point, home), distanceToKeep),
        'guard',
        99,
        '矿区协防',
        u.kind === 'riptide' ? 'both' : 'land',
      );
    }
    return army.filter(u => !guards.has(u));
  }

  step(f: Snapshot, light: boolean, path?: PathManager) {
    const r = this.island.identify(f);
    const label = r?.name ?? '未确认无限岛出生位，只运营与自卫';
    if (label !== this.mapName) this.log((this.mapName = label));
    this.origin = base(f) ?? this.origin ?? f.structures[0]?.position;
    const home = this.origin ?? r?.home ?? f.units[0]?.position;
    // Capturing the neutral observation post doesn't turn it into a firing
    // emplacement or a base to clear. Keep it in the map for pathfinding.
    const targets = home
      ? contacts(f, home).filter(
          t => !('ownership' in t) || gameObject(t.typeId)?.template !== 'ObservationPostTechStructure',
        )
      : [];
    const info = r && home ? this.intel.update(f, home) : undefined;
    const actions = this.orders.begin(f, targets, path, info?.towers);
    if (!home) return { actions, defending: false, naval: false };
    for (const id of f.manualUnits ?? []) this.flank.reset(id);
    const all: Fighter[] = [...f.units, ...(f.vehicles ?? [])].filter(u => alive(u) && !f.manualUnits?.includes(u.id));
    const army = this.guard(f, this.rotate(f, all, home), home, targets);
    const defending = !!this.defense;
    const group = army.filter(u => u.kind !== 'riptide' && u.kind !== 'attack_dog');
    const front = center(group, home);
    if (!r || !info) {
      for (const u of army) if (u.available) this.orders.shoot(u, targets, '原地自卫');
      return {
        actions,
        defending,
        naval: false,
        support: { home, front, defending: true, preferFlank: false, naval: false },
      };
    }
    const dog = army.find(u => u.kind === 'attack_dog' && u.available);
    if (dog) {
      const danger = f.enemies.find(t => alive(t) && distance(t.position, dog.position) < 180);
      const scout = danger ? polar(dog.position, heading(danger.position, dog.position), 245) : (info.scout ?? r.foot);
      if (!water(f, scout)) this.orders.walk(dog, scout, 'scout', 64, '警犬探坡');
    }
    const shore = targets.filter(t => sea(f, t));
    const land = targets.filter(t => !sea(f, t));
    if (shore.length) this.offshoreUntil = f.capturedAt + 30000;
    const buildings = land.filter(t => 'ownership' in t);
    if (buildings.length) this.searched = false;
    else if (group.some(u => distance(u.position, r.enemy) < 285)) this.searched = true;
    const naval = this.searched || this.offshoreUntil > f.capturedAt;
    const cleanup = naval && !buildings.length && (this.searched || shore.some(t => 'ownership' in t));
    if (cleanup !== this.lastSea) {
      this.log(cleanup ? '转查中部海矿与敌后海域' : '恢复陆路侦察');
      this.lastSea = cleanup;
    }
    const cars = army.filter(u => u.kind === 'riptide');
    this.pace.sample(f, army);
    const armorStarted = light || group.some(u => u.kind === 'guardian');
    const launch =
      cleanup || this.flank.offshorePair(cars) || (!defending && screen(group) && cars.length >= 2 && armorStarted);
    const foot = this.land.assess(f, r, group, info.towers, land, this.pace, defending || cleanup);
    const seaTeam = this.flank.assess(f, r, cars, this.pace, launch);
    const exposed = (point: Point) =>
      !info.towers.some(t => distance(t.position, point) < t.radius + 120) &&
      !land.some(t => !('ownership' in t) && tank(t) && distance(t.position, point) < 450) &&
      land.some(t => !flying(t) && distance(t.position, point) < 540);
    const frontGoal = land.find(t => !flying(t) && distance(t.position, r.foot) < 470)?.position ?? r.mine;
    const firstShot = (units: Fighter[], goal: Point, speed: number) =>
      Math.min(...units.map(u => this.pace.seconds(u.id, Math.max(0, distance(u.position, goal) - 150), speed)));
    const lead =
      firstShot(
        group.filter(u => u.kind === 'guardian'),
        frontGoal,
        65,
      ) - firstShot(cars, r.mine, 85);
    // A dog revealing the enemy yard does not establish an exposed refinery.
    const mineVisible = land.some(
      t => distance(t.position, r.mine) < 260 && ('ownership' in t ? seaRank(t) === 0 : harvester(t)),
    );
    const release = this.timing.decide(
      f.capturedAt,
      foot,
      seaTeam,
      exposed(r.foot),
      mineVisible && exposed(r.mine) && f.roster?.self.unitsComplete !== false && cars.every(u => hp(u) >= 0.55),
      lead,
    );
    draw(f, { type: 'path', points: [home, ...r.land, r.foot, r.enemy] });
    this.land.step(f, r, group, land, this.orders, release.push, defending || cleanup, light);
    const defendedBeach = info.towers.some(
      t => distance(t.position, r.mine) < t.radius + 100 || distance(t.position, r.sea[5]) < t.radius + 100,
    );
    const wing = this.flank.step(f, r, cars, targets, this.orders, {
      launch,
      release: release.land,
      cleanup,
      defendedBeach,
    });
    return { actions, defending, naval, coast: r, support: { home, front, defending, naval, ...wing } };
  }
}
