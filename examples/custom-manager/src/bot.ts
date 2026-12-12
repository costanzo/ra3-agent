import { Bot, type Behavior, type Snapshot, type Action, nearby } from '@ra3-agent/sdk';

class WatchManager implements Behavior {
  onStep(world: Snapshot): Action[] {
    return world.units
      .filter(unit => unit.available && unit.stance && unit.stance !== 'hold_ground')
      .filter(unit => nearby(world.enemies, unit.position, 250).length > 0)
      .map(unit => ({ type: 'hold_ground', unitId: unit.id }));
  }
}

export default class WatchBot extends Bot {
  private readonly watch = new WatchManager();

  onStep(snapshot: Snapshot) {
    return this.watch.onStep(snapshot);
  }
}
