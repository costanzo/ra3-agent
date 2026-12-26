import {
  propose,
  unitActionReason,
  type Action,
  type CommandResult,
  type ManagerRegistry,
  type Point,
  type Snapshot,
  type Unit,
} from '@ra3-agent/sdk';
import { distance, rush } from '../../allied-infantry-rush/src/config';
import { Intelligence } from '../../allied-infantry-rush/src/intelligence';
import { Evasion } from '../../allied-infantry-rush/src/evasion';
import { Weapons } from '../../allied-infantry-rush/src/weapons';
import { scout } from '../../allied-infantry-rush/src/scout';
import { rankedEnemies } from '../../allied-infantry-rush/src/targeting';
import { orders } from '../../allied-infantry-rush/src/combat';
import { advance, ground, polar, underway } from '../../allied-infantry-rush/src/movement';
import { guardTowers, safeRoute, siegeGroup } from '../../allied-infantry-rush/src/towers';
import { Cover } from './cover';
import { alive, antiInfantry, armor, factory, tengu, warrior } from './threats';

function behind(frame: Snapshot, point: Point, home: Point, gap: number) {
  if (distance(point, home) < gap) return home;
  const angle = Math.atan2(home.y - point.y, home.x - point.x);
  for (const offset of [0, 0.35, -0.35, 0.7, -0.7]) {
    const p = polar(point, angle + offset, gap);
    if (ground(frame, p)) return p;
  }
  return home;
}

// Assign a front and rear line perpendicular to the approach, including distinct slots
// for reinforcements. A new soldier should not march to the exact center of the fight.
function slot(frame: Snapshot, anchor: Point, home: Point, unit: Unit, row: Unit[]) {
  const angle = Math.atan2(anchor.y - home.y, anchor.x - home.x);
  const i = row.indexOf(unit);
  const side = (i % 2 ? -1 : 1) * (Math.floor(i / 2) + 0.5) * 62;
  const center = polar(anchor, angle, unit.kind === 'peacekeeper' ? 52 : -52);
  for (const scale of [1, 0.65, 0.4]) {
    const pos = polar(center, angle + Math.PI / 2, side * scale);
    if (ground(frame, pos)) return pos;
  }
  return anchor;
}

export class Front {
  private readonly intel = new Intelligence();
  private readonly cover = new Cover();
  private readonly avoid = new Evasion();
  private readonly weapons = new Weapons();
  private readonly refused = new Set<string>();
  private home?: Point;
  private launched = false;
  private regroup?: Point;
  private quietSince?: number;
  private defensive = false;
  private depletedSince?: number;
  private readonly cooldown = new Map<string, number>();
  private now = 0;
  get regrouping() {
    return !!this.regroup;
  }

  constructor(
    private readonly managers: ManagerRegistry,
    private readonly log: (message: string) => void,
  ) {
    managers
      .get('squad')
      .create('scout', [{ id: 'dog', kind: 'attack_dog', count: 1 }])
      .create('front', [
        { id: 'screen', kind: 'peacekeeper', count: 12 },
        { id: 'missiles', kind: 'javelin', count: 12 },
      ]);
  }

  feedback(result: CommandResult) {
    const { action, status, retryable } = result;
    if (action.task?.id === 'sortie' || action.task?.id === 'recall') return;
    if (action.type === 'attack' && action.task?.retryOnRejection && status === 'rejected' && retryable) {
      this.cooldown.set([action.unitId, action.playerId, action.targetId].join('/'), this.now + 1400);
      return;
    }
    this.weapons.feedback(result);
    if (action.type === 'set_stance' && (status === 'rejected' || (status === 'skipped' && retryable === false)))
      this.refused.add(action.unitId + '/' + action.stance);
  }

  step(frame: Snapshot, supporting: boolean, covering?: Point): Action[] {
    this.now = frame.capturedAt;
    for (const [key, until] of this.cooldown) if (this.now >= until) this.cooldown.delete(key);
    const home = (this.home ??=
      frame.yards[0]?.position ??
      frame.buildings.find(b => b.ownership === 'local' && b.constructionYard)?.position ??
      frame.structures[0]?.position);
    if (!home) return [];
    const path = this.managers.get('path'),
      squads = this.managers.get('squad');
    squads.reinforce('scout');
    squads.reinforce('front');
    const live = frame.units.filter(u => alive(u) && !frame.manualUnits?.includes(u.id));
    const members = live.filter(u => squads.owner(u.id) === 'front');
    const info = this.intel.update(frame, home);
    const { towers } = info;
    const lead = (p: Point) => Math.min(...members.map(u => distance(u.position, p)), distance(home, p));
    const plant = frame.buildings
      .filter(factory)
      .filter(
        b => !towers.some(t => distance(t.position, b.position) < t.radius) && safeRoute(home, b.position, towers),
      )
      .sort((a, b) => lead(a.position) - lead(b.position))[0];
    const site = plant ?? info.building;
    const target = site?.position ?? info.destination;
    this.weapons.observe(frame, live, target);
    const contacts = frame.enemies.filter(e => !e.airborne && e.typeId !== '0x12E7D7A4' && e.typeId !== '0xCEDA61FD');
    const { moves, impacts } = this.avoid.step(
      { ...frame, enemies: contacts.filter(e => !antiInfantry(e)) },
      path,
      live,
      towers,
    );
    const enemies = rankedEnemies({ ...frame, enemies: contacts }, live, impacts);
    const actions: Action[] = [];
    const dog = live.find(u => squads.owner(u.id) === 'scout');
    if (dog?.available && !moves.has(dog.id)) {
      const plan = scout(frame, path, this.weapons, enemies, dog, plant?.position ?? info.scout);
      const watch = this.cover.scout(frame, path, dog, home, enemies, members, plan);
      const safe = guardTowers(frame, path, dog, watch, towers, undefined, this.weapons, this.refused);
      const order = this.avoid.guard(frame, path, dog, safe, towers);
      if (order) actions.push(order);
    }
    const aircraft = frame.enemies.filter(e => tengu(e) && e.airborne && alive(e) && e.targetKind === 'vehicle');
    const armorNear = enemies
      .filter(e => armor(e) && lead(e.position) < 460)
      .sort((a, b) => lead(a.position) - lead(b.position));
    const urgent = armorNear[0];
    const defense = enemies.some(
      e => (e.targetKind === 'infantry' || armor(e)) && distance(e.position, home) < rush.defenseRadius,
    );
    const screens = members.filter(u => u.kind === 'peacekeeper');
    const gunners = members.filter(u => u.kind === 'javelin');
    const ready = frame.roster?.self.unitsComplete !== false;
    if (
      !this.launched &&
      ready &&
      target &&
      !defense &&
      ((screens.length >= 5 && gunners.length >= 4) ||
        (!frame.producers.some(p => p.costs.javelin !== undefined) && !frame.yards.length && members.length))
    ) {
      this.launched = true;
      this.log('首队出发');
    }
    // Leave room for the rear rank when the leading soldier first crosses the 460-unit contact line.
    const here = (u: Unit) => !!urgent && distance(u.position, urgent.position) < 700;
    const healthy = gunners.filter(u => !u.health || u.health.current >= u.health.max * rush.tower.minHealth);
    const remaining = healthy.filter(here).length;
    // A withdrawal should not immediately turn into a fresh charge when the same
    // vehicles have only just moved beyond contact range. Wait for reinforcements.
    const swarm = this.regroup
      ? enemies.filter(e => armor(e) && antiInfantry(e) && distance(e.position, this.regroup!) < 800)
      : armorNear.filter(antiInfantry);
    const nearbyGunners = this.regroup
      ? healthy.filter(u => distance(u.position, this.regroup!) <= 300).length
      : remaining;
    const swarmed = swarm.length >= 2 && !supporting && nearbyGunners <= swarm.length * 2;
    const pressure = frame.enemies.filter(e => alive(e) && (armor(e) || tengu(e)) && lead(e.position) < 850);
    const overwhelmed = pressure.length >= 3 && healthy.length <= pressure.length * 2;
    const canRebuild = frame.producers.some(p => p.costs.javelin !== undefined);
    const depleted = this.launched && canRebuild && (healthy.length < 3 || screens.length < 2);
    if (depleted) this.depletedSince ??= this.now;
    else this.depletedSince = undefined;
    const prolongedLoss = this.depletedSince !== undefined && this.now - this.depletedSince >= 3000;
    if (this.launched && ready && !defense) {
      if (!this.defensive && (overwhelmed || prolongedLoss)) {
        const forward = urgent?.position ?? pressure[0]?.position ?? target ?? this.regroup;
        if (forward) {
          const heading = Math.atan2(forward.y - home.y, forward.x - home.x);
          this.regroup = [440, 365, 300, 225].map(r => polar(home, heading, r)).find(p => ground(frame, p)) ?? home;
          this.defensive = true;
          this.quietSince = undefined;
          this.log('前线兵力不足，退守基地外围补齐编队');
        }
      } else if (urgent && (remaining < 3 || swarmed) && !this.regroup) {
        const line = members.filter(here);
        const center = line.length
          ? {
              x: line.reduce((n, u) => n + u.position.x, 0) / line.length,
              y: line.reduce((n, u) => n + u.position.y, 0) / line.length,
            }
          : urgent.position;
        this.regroup = behind(frame, center, home, 350);
        this.log('撤到后方，等待步兵合流');
      }
    }
    if (this.regroup) {
      if (urgent || defense || overwhelmed) this.quietSince = undefined;
      else this.quietSince ??= frame.capturedAt;
      const together = (u: Unit) => distance(u.position, this.regroup!) <= 300;
      const rallied =
        screens.filter(together).length >= (this.defensive ? 4 : 3) &&
        healthy.filter(together).length >= (this.defensive ? 5 : 3);
      const quiet = this.quietSince !== undefined && frame.capturedAt - this.quietSince >= 6500;
      if (
        !defense &&
        ready &&
        ((rallied && !swarmed && (!urgent || remaining >= 3) && (!this.defensive || quiet)) || (quiet && !canRebuild))
      ) {
        this.regroup = undefined;
        this.defensive = false;
        this.quietSince = undefined;
        this.log('恢复推进');
      }
    }
    const advancing = this.launched && !defense && !this.regroup;
    const mission = defense ? 'defend' : advancing ? 'attack' : 'rally';
    // Formation places missiles another 70 units behind this point. Keep them
    // inside the 195-unit order range even against a stationary vehicle.
    const goal = defense
      ? home
      : (this.regroup ?? (advancing ? (urgent ? behind(frame, urgent.position, home, 80) : target) : home));
    const objective = advancing && !urgent ? site : undefined;
    const waitingForSiege =
      objective &&
      factory(objective) &&
      healthy.filter(u => distance(u.position, objective.position) < 420).length < 3 &&
      frame.producers.some(p => p.costs.javelin !== undefined);
    const assembly = defense ? undefined : this.regroup;
    const plans = new Map<string, Action>();
    if (goal && !assembly)
      for (const a of orders(
        frame,
        path,
        'front',
        members,
        home,
        mission,
        goal,
        objective,
        defense ? enemies.filter(e => distance(e.position, home) < rush.defenseRadius) : enemies,
        this.refused,
        this.weapons,
        towers,
      )) {
        if ('unitId' in a) plans.set(a.unitId, a);
      }
    const siege = advancing && !urgent ? siegeGroup(frame, towers, goal, members) : undefined;
    // Fire at the same weak vehicle if it is within each gunner's own attack range.
    // The Javelin can engage an airborne Tengu even though our bombers cannot.
    const vehicles = [...enemies.filter(armor), ...aircraft].sort(
      (a, b) =>
        Number(!!a.airborne) - Number(!!b.airborne) ||
        (a.health?.current ?? Infinity) - (b.health?.current ?? Infinity),
    );
    const infantry = enemies.filter(e => e.targetKind === 'infantry');
    for (const unit of members) {
      if (!unit.available || moves.has(unit.id)) continue;
      let plan = plans.get(unit.id);
      const move = (where: Point, task: string, priority: number) => {
        const a = advance(frame, path, unit, where);
        return a ? propose(frame, task, a, { priority }) : undefined;
      };
      if (assembly) {
        const post = slot(frame, assembly, home, unit, unit.kind === 'javelin' ? gunners : screens);
        const old = underway(unit);
        const settled = distance(unit.position, post) <= 45 && (!old || distance(old, post) <= 90);
        plan = settled ? undefined : move(post, 'regroup', 90);
        if (settled && unit.stance && unit.stance !== 'hold_ground' && !this.refused.has(unit.id + '/hold_ground'))
          plan = propose(
            frame,
            'regroup',
            { type: 'set_stance', unitId: unit.id, stance: 'hold_ground' },
            { priority: 86 },
          );
      } else if (advancing && unit.kind === 'javelin') {
        // Cancel an overrun even when the older long move was already acknowledged.
        const contact =
          urgent ?? enemies.find(e => e.targetKind === 'infantry' && distance(e.position, unit.position) < 380);
        const threat = contact?.position;
        if (threat && distance(threat, unit.position) < 480) {
          const gap = distance(threat, unit.position);
          const first = Math.min(...screens.map(u => distance(u.position, threat)));
          const old = underway(unit);
          if (first >= gap && plan?.type !== 'attack' && (old || gap < 220)) {
            const moveBack = behind(frame, threat, home, Math.min(500, Math.max(230, gap + 80)));
            plan = move(moveBack, 'screen', 92);
          }
        }
        if (
          waitingForSiege &&
          ((plan?.type === 'set_mode' && plan.alternate) || (plan?.type === 'attack' && plan.targetType === 'building'))
        )
          plan = undefined;
        if ((urgent || waitingForSiege) && unit.alternateMode) plan = this.weapons.order(frame, unit, false) ?? plan;
      }
      const gunner = unit.kind === 'javelin';
      const closeBlade = gunner && enemies.some(e => warrior(e) && distance(unit.position, e.position) < 85);
      if (!assembly || closeBlade)
        plan =
          this.cover.protect(
            frame,
            path,
            unit,
            home,
            enemies,
            this.weapons,
            gunners.indexOf(unit),
            plan,
            this.refused,
            covering,
          ) ?? (assembly ? plan : undefined);
      const targets = gunner ? vehicles : infantry;
      // Assembly and attack use the same fire discipline. Never cancel a legal volley
      // to close a formation gap. A blade at point blank range or a mine run still wins.
      if (!closeBlade) {
        for (const e of targets) {
          if (this.cooldown.has([unit.id, e.playerId, e.id].join('/'))) continue;
          const shot = this.weapons.attack(frame, unit, e);
          if (!shot) continue;
          const mode = this.weapons.order(frame, unit, false, true);
          plan = mode
            ? propose(frame, gunner ? 'break-lock' : 'lower-shield', mode, { priority: 99 })
            : propose(frame, gunner ? 'anti-armor' : 'intercept', shot, { priority: 99, retryOnRejection: true });
          break;
        }
      }
      if (plan?.type === 'attack' && this.cooldown.has([unit.id, plan.playerId, plan.targetId].join('/')))
        plan = undefined;
      const safe = guardTowers(frame, path, unit, plan, towers, siege, this.weapons, this.refused);
      const final = this.avoid.guard(frame, path, unit, safe, towers);
      if (
        final &&
        !(final.type === 'attack' && this.weapons.firingAt(final)) &&
        'unitId' in final &&
        !unitActionReason(frame, final)
      )
        actions.push(final);
    }
    return [...moves.values()].filter((move): move is Action => !!move).concat(actions);
  }
}
