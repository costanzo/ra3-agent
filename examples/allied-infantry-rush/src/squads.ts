import type { Action, CommandResult, ManagerRegistry, Point, Snapshot } from '@ra3-agent/sdk';
import { distance, harvester, rush } from './config';
import { Intelligence } from './intelligence';
import { orders } from './combat';
import { scout } from './scout';
import { Weapons } from './weapons';
import { Evasion } from './evasion';
import { guardTowers, siegeGroup } from './towers';
import { Cleanup } from './cleanup';

export class Assault {
  private readonly intel = new Intelligence();
  private readonly weapons = new Weapons();
  private readonly evasion = new Evasion();
  private readonly cleanup = new Cleanup();
  private readonly refusedStances = new Set<string>();
  private readonly waves = Array.from({ length: rush.waves }, (_, i) => ({ id: 'wave-' + (i + 1), launched: false }));
  private home?: Point;

  constructor(
    private readonly managers: ManagerRegistry,
    private readonly log: (message: string) => void,
  ) {
    const squads = managers.get('squad');
    squads.create('scout', [{ id: 'scout', kind: 'attack_dog', count: 1 }]);
    for (const { id } of this.waves)
      squads.create(id, [
        { id: 'front', kind: 'peacekeeper', count: rush.wave.peacekeeper },
        { id: 'rear', kind: 'javelin', count: rush.wave.javelin },
      ]);
  }

  feedback(result: CommandResult) {
    this.cleanup.feedback(result);
    this.weapons.feedback(result);
    const { action, status, retryable } = result;
    if (action.type === 'set_stance' && (status === 'rejected' || (status === 'skipped' && retryable === false))) {
      this.refusedStances.add(action.unitId + '/' + action.stance);
    }
  }

  step(frame: Snapshot, finished: boolean) {
    const actions: Action[] = [];
    const home = (this.home ??=
      frame.buildings.find(b => b.ownership === 'local' && b.constructionYard)?.position ??
      frame.yards[0]?.position ??
      frame.structures[0]?.position);
    if (!home) return actions;

    const squads = this.managers.get('squad'),
      path = this.managers.get('path');
    const { destination, building, towers, cleanup, scout: objective } = this.intel.update(frame, home, finished);
    this.cleanup.observe(frame, !!cleanup);
    const live = frame.units.filter(u => (u.health?.current ?? 1) > 0 && !frame.manualUnits?.includes(u.id));
    this.weapons.observe(frame, live, building ? destination : undefined);
    const escapes = this.evasion.step(frame, path, live, towers);
    const attackers: typeof live = [];
    squads.reinforce('scout');
    const dog = scout(
      frame,
      path,
      this.weapons,
      live.find(u => squads.owner(u.id) === 'scout'),
      objective,
    );
    if (dog) actions.push(dog);

    const enemies = frame.enemies
      .filter(e => (e.health?.current ?? 1) > 0)
      .map(e => (!e.targetKind && harvester(e) ? { ...e, targetKind: 'vehicle' as const } : e));
    const threats = enemies.filter(e => distance(e.position, home) <= rush.defenseRadius);
    for (const wave of this.waves) {
      const { id } = wave;
      // Never backfill a departed wave. Fresh recruits travel together.
      if (!wave.launched) squads.reinforce(id);
      const members = live.filter(u => squads.owner(u.id) === id);
      if (!members.length) continue;
      const full = members.length === rush.wave.peacekeeper + rush.wave.javelin;
      const ready = full && members.every(u => distance(u.position, home) <= rush.rallyRadius);
      if (
        !wave.launched &&
        destination &&
        frame.roster?.self.unitsComplete !== false &&
        (finished || (ready && !threats.length))
      ) {
        wave.launched = true;
        this.log(id + ' 出击 · ' + members.length + ' 人');
      }
      const mission = wave.launched ? 'attack' : threats.length ? 'defend' : 'rally';
      const goal = wave.launched ? destination : home;
      if (wave.launched) attackers.push(...members.filter(u => !escapes.has(u.id)));
      if (goal)
        actions.push(
          ...orders(
            frame,
            path,
            id,
            members,
            home,
            mission,
            goal,
            wave.launched ? building : undefined,
            wave.launched ? enemies : threats,
            this.refusedStances,
            this.weapons,
            towers,
          ),
        );
    }
    const gunners = attackers.some(
      u => u.kind === 'javelin' && cleanup && distance(u.position, cleanup.target.position) <= rush.defenseRadius,
    );
    const siege = siegeGroup(frame, towers, destination, attackers);
    const plans = new Map(actions.flatMap(a => ('unitId' in a ? [[a.unitId, a] as const] : [])));
    const guarded: Action[] = [];
    for (const u of live) {
      if (!u.available || escapes.has(u.id)) continue;
      const range = u.kind !== 'attack_dog' && rush.firingDistance[u.kind] + 15;
      const push =
        cleanup &&
        range &&
        attackers.includes(u) &&
        !this.weapons.underFire(u) &&
        (u.kind === 'javelin' || cleanup.combined || !gunners) &&
        !enemies.some(e => distance(e.position, u.position) <= range);
      const combat = push
        ? this.cleanup.order(frame, path, u, cleanup, towers, this.weapons, this.refusedStances)
        : guardTowers(frame, path, u, plans.get(u.id), towers, siege, this.weapons, this.refusedStances);
      const plan = this.evasion.guard(frame, path, u, combat, towers);
      if (plan?.type === 'attack' && this.weapons.firingAt(plan)) continue;
      if (plan && !(plan.type === 'move' && plan.target && this.cleanup.blockedPoint(u.id, plan.target)))
        guarded.push(plan);
    }
    // Aged routine proposals can tie even a priority-100 move in the shared command lane.
    const urgent = [...escapes.values()].filter((a): a is Action => !!a);
    return urgent.length
      ? [
          ...urgent,
          ...guarded.filter(
            a =>
              a.task?.id === 'tower-retreat' ||
              a.task?.id === 'under-fire' ||
              a.task?.id === 'avoid-mine-run' ||
              a.task?.id === 'anti-armor' ||
              (a.type === 'set_mode' && !a.alternate && live.some(u => u.id === a.unitId && u.kind === 'javelin')),
          ),
        ]
      : guarded;
  }
}
