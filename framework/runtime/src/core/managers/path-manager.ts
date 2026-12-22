import type { AgentManager, Position } from '../contracts';
import { nextStep, type PathLimit, type PathStep } from '../../../../sdk/src/navigation';
import type { MapManager } from './map-manager';

export class PathManager implements AgentManager {
  readonly id = 'path';

  constructor(private readonly map: MapManager) {}

  nextStep(from: Position, target: Position, limit?: PathLimit): PathStep {
    return nextStep(from, target, this.map.navigationGrid(), limit);
  }
}
