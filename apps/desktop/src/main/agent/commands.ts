import { controllableUnit, type Direction, type InfantryKind, type Soldier, type WorldView } from './world';

type MoveAction = { type: 'move'; direction: Direction };
export type Action = MoveAction | { type: 'hold_ground' };

export interface SquadIntent {
  matchId: string;
  sequence: number;
  unitId: string;
  action: Action;
  reason: 'rally' | 'holding' | 'retreat';
}

export interface TrainIntent {
  matchId: string;
  sequence: number;
  buildingId: string;
  action: { type: 'train'; kind: InfantryKind };
}

export interface ScoutIntent {
  matchId: string;
  sequence: number;
  unitId: string;
  action: MoveAction;
  reason: 'scout_patrol' | 'scout_return';
}

export type Intent = SquadIntent | TrainIntent | ScoutIntent;
export type CommandLane = 'squad' | 'production' | 'scout';

export function commandLane(intent: Intent): CommandLane {
  if ('buildingId' in intent) return 'production';
  return intent.reason === 'scout_patrol' || intent.reason === 'scout_return' ? 'scout' : 'squad';
}

export type Submission =
  | { kind: 'submitted'; sequence?: number }
  | { kind: 'busy' | 'rejected' | 'unavailable' | 'unknown' };

const MINIMUM_PROGRESS = 40;
const OBSERVATION_TIMEOUT_MS = 3500;

export interface PendingCommand {
  intent: Intent;
  confirms: (world: WorldView) => boolean;
  receipt?: { result: Submission; receivedAt: number };
}

export function trackCommand(intent: Intent, world: WorldView): PendingCommand | undefined {
  if ('buildingId' in intent) {
    const before = world.production?.producers.get(intent.buildingId)?.queue;
    if (before?.length !== 0) return;
    const { buildingId, action } = intent;
    return { intent, confirms: next => next.production?.producers.get(buildingId)?.queue?.includes(action.kind) === true };
  }

  const before = controllableUnit(world, intent.unitId);
  if (!before) return;
  return {
    intent,
    confirms: next => {
      const unit = controllableUnit(next, intent.unitId);
      return !!unit && tookEffect(intent.action, before, unit);
    },
  };
}

export function observedEffect(command: PendingCommand, world: WorldView | null, now: number) {
  const { intent, receipt } = command;
  if (!receipt) return;
  const { result } = receipt;
  if (result.kind !== 'submitted' && result.kind !== 'unknown') return;
  const minSequence = result.kind === 'submitted' ? result.sequence ?? 0 : 0;
  if (world && world.matchId === intent.matchId && world.sequence > intent.sequence && world.sequence >= minSequence
    && command.confirms(world)) return 'observed';
  if (now - receipt.receivedAt >= OBSERVATION_TIMEOUT_MS) return 'unknown';
}

function tookEffect(action: Action, before: Soldier, unit: Soldier): boolean {
  if (action.type === 'hold_ground') return unit.stance === 'hold_ground';
  const dx = unit.position.x - before.position.x;
  const dy = unit.position.y - before.position.y;
  switch (action.direction) {
    case 'up': return dy >= MINIMUM_PROGRESS;
    case 'down': return -dy >= MINIMUM_PROGRESS;
    case 'left': return -dx >= MINIMUM_PROGRESS;
    case 'right': return dx >= MINIMUM_PROGRESS;
  }
}

export class CommandGate {
  private inFlight?: Promise<unknown>;
  private manualWaiting = false;

  agent(run: () => Promise<Submission>): Promise<Submission> | undefined {
    if (!this.inFlight && !this.manualWaiting) return this.start(run);
  }

  async manual<T>(run: () => Promise<T>, busy: T, takeOver?: () => void): Promise<T> {
    if (this.manualWaiting) return busy;
    this.manualWaiting = true;
    try {
      takeOver?.();
      await this.inFlight;
      return await this.start(run);
    } finally {
      this.manualWaiting = false;
    }
  }

  private start<T>(run: () => Promise<T>): Promise<T> {
    const result = Promise.resolve().then(run);
    const done = result.then(() => undefined, () => undefined);
    this.inFlight = done;
    void done.then(() => {
      if (this.inFlight === done) this.inFlight = undefined;
    });
    return result;
  }
}
