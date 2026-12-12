import { Bot, createWorld, type Behavior, type Snapshot, type Action } from '@ra3-agent/sdk';

class WatchManager implements Behavior {
  onStep(snapshot: Snapshot): Action[] {
    const world = createWorld(snapshot);
    return world.self.units.available
      .filter(({ control }) => !!control.stance && control.stance !== 'hold_ground')
      .filter(unit => world.enemies.units.withinDistance(unit, 250).exists)
      .map(({ control }) => ({ type: 'hold_ground', unitId: control.id }));
  }
}

export default class WatchBot extends Bot {
  private readonly watch = new WatchManager();

  onStep(snapshot: Snapshot) {
    return this.watch.onStep(snapshot);
  }
}
