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
import { alive, antiInfantry, armor, factory } from './threats';

function behind(frame: Snapshot, point: Point, home: Point, gap: number) {
  if (distance(point, home) < gap) return home;
  const angle = Math.atan2(home.y - point.y, home.x - point.x);
  for (const offset of [0, 0.35, -0.35, 0.7, -0.7]) {
    const p = polar(point, angle + offset, gap);
    if (ground(frame, p)) return p;
  }
  return home;
}

export class Front {
  private readonly intel = new Intelligence();
  private readonly avoid = new Evasion();
  private readonly weapons = new Weapons();
  private readonly refused = new Set<string>();
  private home?: Point;
  private launched = false;
  private regroup?: Point;
  private quietSince?: number;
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
    this.weapons.feedback(result);
    const { action, status, retryable } = result;
    if (action.type === 'set_stance' && (status === 'rejected' || (status === 'skipped' && retryable === false)))
      this.refused.add(action.unitId + '/' + action.stance);
  }

  step(frame: Snapshot, supporting: boolean): Action[] {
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
    const dog = scout(
      frame,
      path,
      this.weapons,
      enemies,
      live.find(u => squads.owner(u.id) === 'scout'),
      plant?.position ?? info.scout,
    );
    if (dog) actions.push(dog);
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
    if (this.launched && urgent && !defense && ready && (remaining < 3 || swarmed) && !this.regroup) {
      this.regroup = behind(frame, urgent.position, home, 620);
      this.log('撤到后方，等待步兵合流');
    }
    if (this.regroup) {
      if (urgent) this.quietSince = undefined;
      else this.quietSince ??= frame.capturedAt;
      const together = (u: Unit) => distance(u.position, this.regroup!) <= 300;
      const rallied = screens.filter(together).length >= 3 && healthy.filter(together).length >= 3;
      const quiet = this.quietSince !== undefined && frame.capturedAt - this.quietSince >= 6500;
      if (
        defense ||
        (ready &&
          ((rallied && !swarmed && (!urgent || remaining >= 3)) ||
            (quiet && !frame.producers.some(p => p.costs.javelin !== undefined))))
      ) {
        this.regroup = undefined;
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
    const plans = new Map<string, Action>();
    if (goal)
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
    const assembly = this.regroup;
    for (const unit of members) {
      if (!unit.available || moves.has(unit.id)) continue;
      let plan = plans.get(unit.id);
      const move = (where: Point, task: string, priority: number) => {
        const a = advance(frame, path, unit, where);
        return a ? propose(frame, task, a, { priority }) : undefined;
      };
      if (assembly) {
        const old = underway(unit);
        if (distance(unit.position, assembly) > 75 || (old && distance(old, assembly) > 140)) {
          const p = distance(unit.position, assembly) > 75 ? assembly : behind(frame, assembly, home, 95);
          plan = move(p, 'regroup', 96);
        } else plan = this.weapons.order(frame, unit, false);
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
