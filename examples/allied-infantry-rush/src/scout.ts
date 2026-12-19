import { propose, type PathManager, type Point, type Snapshot, type Unit } from '@ra3-agent/sdk';
import { advance } from './movement';
import { distance } from './config';
import type { Weapons } from './weapons';

export function scout(frame: Snapshot, path: PathManager, weapons: Weapons, dog?: Unit, point?: Point) {
  if (!dog?.available) return;
  if (frame.source === 'native' && dog.directAttack) {
    const nearby = frame.enemies
      .filter(e => e.targetKind === 'infantry')
      .sort((a, b) => distance(a.position, dog.position) - distance(b.position, dog.position));
    for (const enemy of nearby) {
      const attack = weapons.attack(frame, dog, enemy);
      if (attack) return propose(frame, 'scout', attack, { priority: 82 });
    }
  }
  if (!point || distance(dog.position, point) < 100) return;
  const move = advance(frame, path, dog, point);
  if (move) return propose(frame, 'scout', move, { priority: 75 });
}
