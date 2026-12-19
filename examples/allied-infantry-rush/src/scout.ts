import { propose, type PathManager, type Point, type Snapshot, type Unit } from '@ra3-agent/sdk';
import { advance } from './movement';
import { distance } from './config';

export function scout(frame: Snapshot, path: PathManager, dog?: Unit, point?: Point) {
  if (!dog?.available || !point || distance(dog.position, point) < 100) return;
  const move = advance(frame, path, dog, point);
  if (move) return propose(frame, 'scout', move, { priority: 75 });
}
