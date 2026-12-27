import { canAfford } from '../../../../sdk/src/economy';
import type { CommandUpdate } from '../../command-history';
import type {
  AgentManager,
  ConstructionIntent,
  ConstructionKind,
  ConstructionYard,
  Intent,
  OpeningDecision,
  ReadyFrame,
  WorldPoint,
  WorldView,
} from '../contracts';
import { withinRadius } from '../spatial';

const PLACEMENT_TOLERANCE = 75;

export function buildingPlaced(world: WorldView, kind: ConstructionKind, position: WorldPoint): boolean {
  return (
    world.construction?.owned.some(
      building => building.kind === kind && withinRadius(building.position, position, PLACEMENT_TOLERANCE),
    ) === true
  );
}

export class BuildingManager implements AgentManager {
  readonly id = 'buildings';
  private observed?: WorldView['construction'];
  private readonly commands = new Map<
    string,
    Readonly<CommandUpdate & { action: ConstructionIntent['action']; sequence: number }>
  >();

  onSnapshot({ world }: ReadyFrame): void {
    this.observed = world.construction;
  }

  yards(): readonly ConstructionYard[] {
    return [...(this.observed?.yards.values() ?? [])];
  }

  lastCommand(yardId: string) {
    return this.commands.get(yardId);
  }

  record(intent: Intent, update: CommandUpdate): void {
    if (!('buildingId' in intent) || (intent.action.type !== 'build' && intent.action.type !== 'place')) return;
    this.commands.set(intent.buildingId, { ...update, action: intent.action, sequence: intent.sequence });
  }

  plan(world: WorldView, yard: ConstructionYard, kind: ConstructionKind, position: WorldPoint): OpeningDecision {
    const cost = yard.costs.get(kind);
    if (cost === undefined) return { state: 'waiting_for_yard', kind };
    const { matchId, sequence, production } = world;
    const buildingId = yard.id;
    if (yard.queue.some(item => item.kind === kind && item.ready)) {
      return {
        state: 'ready_to_place',
        kind,
        intent: { matchId, sequence, buildingId, action: { type: 'place', kind, position } },
      };
    }
    if (yard.queue.some(item => item.kind === kind)) return { state: 'building', kind };
    if (yard.queue.length) return { state: 'waiting_for_queue', kind };
    if (!production || !canAfford(production, cost)) {
      return { state: 'waiting_for_funds', kind };
    }
    return {
      state: 'ready_to_build',
      kind,
      intent: { matchId, sequence, buildingId, action: { type: 'build', kind } },
    };
  }
}
