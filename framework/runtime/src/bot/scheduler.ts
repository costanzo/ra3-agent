import type { Action, CommandResult, Snapshot } from '../../../sdk/src';

export interface Candidate {
  id: string;
  action: Action;
  priority: number;
  waited: number;
  score: number;
  retries: number;
  blocked?: string;
  selected: boolean;
  reason: string;
}

export interface Arbitration {
  matchId: string;
  sequence: number;
  validatedSequence: number;
  validatedAt: number;
  mode: Snapshot['mode'];
  elapsedMs: number;
  timings?: import('../../../sdk/src').Timing[];
  drawings?: import('../../../sdk/src').Drawing[];
  candidates: Candidate[];
}

/** Metadata never changes the actual command fingerprint. */
function commandKey(action: Action): string {
  switch (action.type) {
    case 'select_protocol':
    case 'activate_protocol':
      return JSON.stringify([action.type, action.protocolId]);
    case 'rally':
      return JSON.stringify([action.type, action.buildingId, action.target.x, action.target.y]);
    case 'stop':
    case 'scatter':
      return JSON.stringify([action.type, action.unitId]);
    case 'route':
      return JSON.stringify([action.type, action.unitId, action.mode, action.steps]);
    case 'group':
      return JSON.stringify([action.type, action.members, commandKey({ ...action.order, unitId: action.unitId })]);
    case 'formation':
      return JSON.stringify([
        action.type,
        action.unitId,
        action.members,
        action.target.x,
        action.target.y,
        action.columns,
        action.angle,
      ]);
    case 'move':
      return JSON.stringify([action.type, action.unitId, action.target.x, action.target.y, action.mode]);
    case 'set_stance':
      return JSON.stringify(['stance', action.unitId, action.stance]);
    case 'set_mode':
      return JSON.stringify(['mode', action.unitId, action.alternate]);
    case 'attack':
      return JSON.stringify([action.type, action.unitId, action.playerId, action.targetType, action.targetId]);
    case 'return_to_base':
    case 'evacuate':
    case 'deploy_core':
    case 'deploy':
      return JSON.stringify([action.type, action.unitId]);
    case 'use_ability':
      return JSON.stringify([action.type, action.unitId, action.abilityId, action.target]);
    case 'repair':
      return JSON.stringify([action.type, action.buildingId, action.enabled]);
    case 'pause':
    case 'resume':
    case 'cancel':
      return JSON.stringify([action.type, action.buildingId, action.itemId]);
    case 'sell':
    case 'upgrade_clearance':
      return JSON.stringify([action.type, action.buildingId]);
    case 'train':
      return JSON.stringify([action.type, action.buildingId, action.kind, action.count]);
    case 'build':
    case 'place': {
      const { x, y, z } = action.position;
      return JSON.stringify([action.type, action.buildingId, action.kind, x, y, z]);
    }
  }
}

function retryKey(action: Action) {
  return JSON.stringify([action.task?.id, commandKey(action)]);
}

function turnKey(action: Action) {
  if ('protocolId' in action) return JSON.stringify([action.task?.id, action.type, action.protocolId]);
  return JSON.stringify([
    action.task?.id,
    'unitId' in action ? 'unit' : 'building',
    'unitId' in action ? action.unitId : action.buildingId,
  ]);
}

const MAX_RETRIES = 2;
export const unitLaneBusy = '等待其他单位指令确认';

/** No command is queued across frames. Only freshly proposed, eligible tasks earn scheduling credit. */
export class Scheduler {
  private waits = new Map<string, number>();
  private readonly failures = new Map<string, { retries: number; stopped: boolean }>();

  resetTurns() {
    this.waits.clear();
  }

  /** Return the same retry decision that the Bot and the recording will receive. */
  feedback(result: CommandResult): CommandResult {
    if (result.status === 'skipped' && result.retryable === undefined) return result;
    const key = retryKey(result.action);
    const retries = this.failures.get(key)?.retries ?? 0;
    // These native orders end at submission. Only an explicitly opted-in Bot can
    // re-propose them after rejection. The host never replays a stale command.
    const { action, status, reason } = result;
    const optIn =
      action.task?.retryOnRejection &&
      (action.type === 'attack' ||
        action.type === 'return_to_base' ||
        (action.type === 'group' && action.order.type === 'attack'));
    const retry = optIn && status === 'rejected' && (reason === 'command_rejected' || reason === 'target_unavailable');
    if (retry && result.retryable === undefined) result = { ...result, retryable: true };
    if (result.retryable && retries >= MAX_RETRIES) result = { ...result, retryable: false };
    if (status === 'confirmed' || (optIn && status === 'submitted')) this.failures.delete(key);
    else if ((status === 'rejected' && !retry) || result.retryable === false)
      this.failures.set(key, { retries, stopped: true });
    else if (result.retryable) this.failures.set(key, { retries: retries + 1, stopped: false });
    return result;
  }

  choose(actions: readonly Action[], ids: readonly string[], blocked: readonly (string | undefined)[], now: number) {
    const candidates: Candidate[] = actions.map((action, index) => {
      const priority = action.task?.priority ?? 50;
      const waited = action.task ? (this.waits.get(turnKey(action)) ?? 0) : 0;
      const failure = this.failures.get(retryKey(action));
      const reason =
        action.task && action.task.expiresAt <= now
          ? '候选已过期'
          : failure?.stopped
            ? '已拒绝或重试次数用尽'
            : blocked[index];
      return {
        id: ids[index],
        action,
        priority,
        waited,
        retries: failure?.retries ?? 0,
        ...(blocked[index] ? { blocked: blocked[index] } : {}),
        score: Math.min(100, priority + 10 * waited),
        selected: false,
        reason: reason ?? '',
      };
    });
    // Stable sort preserves proposal order on ties, including plain arrays.
    const eligible = candidates.filter(row => !row.reason).sort((a, b) => b.score - a.score || b.waited - a.waited);
    const commands = new Set<string>();
    const waiting = new Map<string, number>();
    const winner = eligible[0];
    // A shared unit lane can be occupied for many samples while a move completes.
    // Preserve prior turns only for still-valid proposals. Busy frames earn no extra credit.
    for (const row of candidates) {
      if (row.reason === unitLaneBusy && row.waited && (!winner || turnKey(row.action) !== turnKey(winner.action))) {
        waiting.set(turnKey(row.action), row.waited);
      }
    }
    for (const row of eligible) {
      const key = commandKey(row.action);
      if (commands.has(key)) {
        row.reason = '重复指令';
        continue;
      }
      commands.add(key);
      const turn = turnKey(row.action);
      if (winner === row) {
        row.selected = true;
        row.reason = row.waited ? '等待补偿' : row.action.task ? '任务优先级' : '候选顺序';
      } else {
        row.reason = row.score === winner.score ? '同级轮转或顺序靠后' : '优先级较低';
        if (row.action.task && turn !== turnKey(winner.action)) waiting.set(turn, row.waited + 1);
      }
    }
    this.waits = waiting;
    return candidates;
  }
}
