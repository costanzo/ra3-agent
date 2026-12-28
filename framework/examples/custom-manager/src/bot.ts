import { Bot, EnemyManager, type ManagerRegistry, type Point, type Action } from '@ra3-agent/sdk';

// Keep the default queries but exclude defeated contacts still present in the demo.
class WatchManager extends EnemyManager {
  override nearby(point: Point, radius: number) {
    return super.nearby(point, radius).filter(unit => unit.healthPercentage !== 0);
  }
}

export default class WatchBot extends Bot {
  private managers!: ManagerRegistry;

  configureManagers(managers: ManagerRegistry) {
    managers.replace(new WatchManager());
    this.managers = managers;
  }

  onStep(): Action[] {
    const units = this.managers.get('unit');
    const enemies = this.managers.get('enemy');
    return units.available
      .filter(({ control }) => !!control.stance && control.stance !== 'hold_ground')
      .filter(unit => enemies.nearby(unit.position, 250).exists)
      .map(({ control }) => ({ type: 'set_stance', stance: 'hold_ground', unitId: control.id }));
  }
}
