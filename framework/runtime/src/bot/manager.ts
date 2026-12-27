import { basename } from 'node:path';
import { unitActionReason, type Action, type CommandResult, type Snapshot } from '../../../sdk/src';
import type { CommandUpdate } from '../command-history';
import {
  controllableUnit,
  hasBotControls,
  type AgentManager,
  type BotStatus,
  type FrameContext,
  type Intent,
  type ReadyFrame,
  type SessionBoundary,
  type StrategyProfile,
} from '../core/contracts';
import { describe, snapshotForBot, toIntent, validAction } from './actions';
import { BotProcess } from './process';
import { evacuationIds } from '../core/evacuation';
import { Scheduler, unitLaneBusy } from './scheduler';
import type { Decision, Recording, Step } from './protocol';

interface Evaluation {
  source: Snapshot;
  work: Promise<Decision>;
  invalidReason?: string;
}

interface Proposal {
  action: Action;
  id: string;
  sequence: number;
  last?: CommandResult['status'];
}

const transient = new Set([
  'input_busy',
  'queue_changed',
  'queue_full',
  'snapshot_changed',
  'snapshot_unavailable',
  'snapshot_stale',
  'disconnected',
]);

function validDecision(decision: Decision) {
  return decision.actions.length <= 128 && decision.actions.every(validAction);
}

export class BotManager implements AgentManager {
  readonly id = 'external-bot';
  readonly status: BotStatus;
  private evaluation?: Evaluation;
  private next?: Intent;
  private claimed?: string;
  private readonly proposals = new WeakMap<Intent, Proposal>();
  private readonly scheduler = new Scheduler();
  private readonly manual = new Set<string>();
  private readonly results: CommandResult[] = [];
  private counter = 0;
  private resetEvents = false;
  private recordedMatch?: string;
  private sentTerrain?: Snapshot['terrain'];
  private recording?: Snapshot;
  private ended = false;
  private squads: NonNullable<Decision['squads']> = [];

  squadMemberships() {
    return this.squads;
  }

  constructor(
    name: string,
    private readonly process: Pick<BotProcess, 'step' | 'end'>,
    private readonly record?: (step: Recording) => void,
  ) {
    this.status = { name, actions: [], skipped: [], logs: [] };
  }

  canControl(frame: ReadyFrame) {
    return !this.status.error && hasBotControls(frame);
  }

  onInvalidate(reason = '对局或快照失效') {
    this.squads = [];
    this.resetEvents = true;
    this.scheduler.resetTurns();
    this.invalidateDecision(reason);
  }

  private discard(reason: string) {
    if (!this.recording) return;
    const { matchId, sequence } = this.recording;
    this.recording = undefined;
    this.record?.({ type: 'discarded', matchId, sequence, reason });
  }

  private invalidateDecision(reason: string) {
    this.status.manualPlacement = undefined;
    this.status.trace = undefined;
    this.discard(reason);
    if (this.evaluation) this.evaluation.invalidReason ??= reason;
    this.next = undefined;
    this.status.actions = [];
    this.status.skipped = [];
  }

  onEnd(boundary?: SessionBoundary) {
    if (this.ended) return;
    this.ended = true;
    const results = this.results.splice(0);
    const end = boundary?.type === 'match_end' ? boundary : undefined;
    this.process.end(results, !!end, end?.reason);
    if (boundary && this.recordedMatch) this.record?.({ ...boundary, matchId: this.recordedMatch, results });
  }
  onBuildingTakeOver(id: string) {
    this.manual.add(id);
    this.invalidateDecision('建筑已接管');
  }
  onTakeOver(unitId: string) {
    this.squads = this.squads
      .map(group => ({
        id: group.id,
        memberIds: group.memberIds.filter(id => id !== unitId),
      }))
      .filter(group => group.memberIds.length);
    this.invalidateDecision('单位已接管');
  }
  candidate() {
    return this.next;
  }

  onFrame(context: FrameContext) {
    if (this.claimed) context.units.release(this.claimed);
    this.claimed = undefined;
    this.next = undefined;
    if (this.status.error) return;
    const preview =
      this.evaluation?.source.mode === 'observe' && this.evaluation.invalidReason && context.mode === 'control'
        ? this.evaluation.work
        : undefined;
    if (!this.evaluation || preview) {
      const snapshot = snapshotForBot(context, context.blockedTargets ?? new Set(), this.manual);
      const step: Step = { snapshot, results: this.results.splice(0), resetEvents: this.resetEvents || undefined };
      if (snapshot.terrain && snapshot.terrain === this.sentTerrain) {
        step.snapshot = { ...snapshot, terrain: undefined };
        step.reuseTerrain = true;
      }
      this.sentTerrain = snapshot.terrain;
      this.resetEvents = false;
      // Keep the first controllable input even if the previous preview is still running.
      const work = (preview ?? Promise.resolve()).then(() => {
        if (this.ended) throw new Error('Bot 已结束');
        this.record?.(step);
        this.recordedMatch = snapshot.matchId;
        if (this.record) {
          this.recording = snapshot;
          if (evaluation.invalidReason) this.discard(evaluation.invalidReason);
        }
        return this.process.step(step);
      });
      const evaluation: Evaluation = { source: snapshot, work };
      this.evaluation = evaluation;
      const clear = () => {
        if (this.evaluation === evaluation) this.evaluation = undefined;
      };
      // A cancelled frame never reaches defer's accept callback. Its live Bot
      // still needs to release proposals that were never sent to the game.
      void work.then(decision => {
        clear();
        if (this.ended || !evaluation.invalidReason || snapshot.mode !== 'control') return;
        if (!validDecision(decision)) return;
        for (const action of decision.actions) {
          const id = this.nextId(snapshot.matchId);
          this.report({ id, action, sequence: snapshot.sequence }, 'skipped', evaluation.invalidReason);
        }
      }, clear);
    }

    // Every new snapshot supersedes the previous subscriber. Only one worker call runs.
    const evaluation = this.evaluation;
    context.defer(
      evaluation.work,
      decision => {
        if (!evaluation.invalidReason) this.accept(decision, evaluation.source, context);
      },
      error => this.fault(String(error)),
    );
  }

  private fault(message: string) {
    this.status.manualPlacement = undefined;
    this.squads = [];
    this.discard(message);
    this.status.error = message;
    this.status.actions = [];
    this.process.end();
  }

  private accept(decision: Decision, source: Snapshot, context: FrameContext) {
    if (!validDecision(decision)) return this.fault('Bot 返回了无效的动作');
    this.status.elapsedMs = decision.elapsedMs;
    this.status.sequence = source.sequence;
    this.status.actions = [];
    this.status.skipped = [];
    if (decision.logs.length) this.status.logs = [...this.status.logs, ...decision.logs].slice(-8);
    const { world } = context.frame;
    // A worker response may arrive after the player has already placed the item.
    const handoff = decision.manualPlacement;
    const construction = world.construction;
    this.status.manualPlacement = undefined;
    if (
      handoff &&
      construction?.complete &&
      context.mode === 'control' &&
      context.frame.canBuild &&
      world.capturedAt - source.capturedAt <= 1000 &&
      !this.manual.has(handoff.buildingId) &&
      construction.yards.get(handoff.buildingId)?.queue.some(q => q.ready && q.kind && q.kind === handoff.kind)
    ) {
      const count = construction.owned.filter(b => b.kind === handoff.kind).length;
      if (count === source.structures.filter(b => b.kind === handoff.kind).length) {
        this.status.manualPlacement = { kind: handoff.kind, number: count + 1 };
      }
    }
    const reserved = context.units.reserved();
    const taken = new Set(reserved);
    this.squads = [];
    if (Array.isArray(decision.squads) && world.capturedAt - source.capturedAt <= 1000) {
      const ids = new Set<string>();
      for (const squad of decision.squads.slice(0, 128)) {
        if (
          !squad ||
          typeof squad.id !== 'string' ||
          !squad.id.trim() ||
          squad.id.length > 90 ||
          ids.has(squad.id) ||
          !Array.isArray(squad.memberIds)
        )
          continue;
        ids.add(squad.id);
        const memberIds = squad.memberIds.filter(id => {
          const unit = controllableUnit(world, id);
          if (taken.has(id) || !unit || (unit.health?.current ?? 1) <= 0) return false;
          taken.add(id);
          return true;
        });
        if (memberIds.length) this.squads.push({ id: squad.id, memberIds });
      }
    }
    const ids = decision.actions.map(() => this.nextId(source.matchId));
    const intents = decision.actions.map(action =>
      toIntent(action, source, context.frame, action.task?.source ?? this.status.name),
    );
    const blocked = decision.actions.map((action, i) => {
      const intent = intents[i];
      if (world.capturedAt - source.capturedAt > 1000) return '决策已过期';
      if (intent?.action.type === 'evacuate') {
        const group = intent.action;
        const ids = evacuationIds(group);
        if (this.manual.has(group.containerId) || ids.some(id => reserved.has(id) || context.manualUnits?.has(id)))
          return '已被接管';
        if (
          context.blockedTargets?.has('evacuation:' + group.containerId) ||
          ids.some(id => context.blockedTargets?.has('unit:' + id))
        )
          return '通道待确认或已停用';
      }
      if (
        'unitId' in action ? reserved.has(action.unitId) : 'buildingId' in action && this.manual.has(action.buildingId)
      )
        return '已被接管';
      const target = 'unitId' in action ? 'unit:' + action.unitId : 'buildingId' in action ? 'production' : 'protocol';
      if (context.blockedTargets?.has(target)) return '通道待确认或已停用';
      if (!intent && 'unitId' in action) {
        const before = unitActionReason(source, action);
        if (before) return before;
        if (action.type === 'attack')
          return context.frame.directAttack ? 'target_unavailable' : 'direct_attack_unsupported';
      }
      if (!intent && action.type === 'train') {
        const reason = world.production?.producers.get(action.buildingId)?.disabled?.get(action.kind);
        if (reason) return reason;
      }
      if (!intent && action.type === 'build') {
        const reason = world.construction?.yards.get(action.buildingId)?.disabledReasons?.get(action.kind);
        if (reason) return reason;
      }
      if (!intent) return '快照、对象或预算不满足条件';
      if (!context.canSubmit(intent)) return 'unitId' in intent ? unitLaneBusy : '通道不可用';
    });
    const candidates = this.scheduler.choose(decision.actions, ids, blocked, world.capturedAt);
    const trace = {
      matchId: source.matchId,
      sequence: source.sequence,
      mode: context.mode,
      timings: decision.timings,
      drawings: decision.drawings,
      validatedSequence: world.sequence,
      validatedAt: world.capturedAt,
      elapsedMs: decision.elapsedMs,
      candidates,
    };
    this.status.trace = trace;
    this.recording = undefined;
    this.record?.({ type: 'arbitration', trace });
    for (const [i, row] of candidates.entries()) {
      const { id, action } = row;
      const proposal: Proposal = { id, action, sequence: source.sequence };
      const intent = intents[i];
      if (!row.selected || !intent) {
        this.skip(proposal, row.reason, context.mode);
      } else if (context.mode === 'control' && 'unitId' in intent && !context.units.claim(intent.unitId)) {
        this.skip(proposal, '单位已被接管', context.mode);
      } else {
        if (context.mode === 'control' && 'unitId' in intent) this.claimed = intent.unitId;
        this.status.actions.push(describe(action));
        this.proposals.set(intent, proposal);
        this.next = intent;
      }
    }
  }

  private nextId(matchId: string) {
    return matchId + '/' + ++this.counter;
  }

  private report(proposal: Proposal, status: CommandResult['status'], reason?: string, retryable?: boolean) {
    const { id, action, sequence } = proposal;
    const result = this.scheduler.feedback({ id, action, sequence, status, reason, retryable });
    this.results.push(result);
    if (status !== 'skipped' || result.retryable !== undefined) {
      this.status.feedback = [...(this.status.feedback ?? []), result].slice(-32);
    }
  }

  private skip(proposal: Proposal, reason: string, mode: Snapshot['mode']) {
    this.status.skipped.push(describe(proposal.action) + ' · ' + reason);
    if (mode === 'control') this.report(proposal, 'skipped', reason);
  }

  onSkipped(intent: Intent) {
    const proposal = this.proposals.get(intent);
    if (!proposal) return;
    this.next = undefined;
    this.proposals.delete(intent);
    this.status.actions = [];
    this.status.skipped.push(describe(proposal.action) + ' · 发送通道忙');
    this.report(proposal, 'skipped', 'input_busy', true);
  }

  onCommand(intent: Intent, update: CommandUpdate) {
    const proposal = this.proposals.get(intent);
    if (!proposal || update.state === 'queued' || update.state === 'sending') return;
    const status = update.state === 'not_sent' ? 'skipped' : update.state;
    const timedOut = status === 'unknown' && update.reason === 'observation_timeout';
    if (!timedOut && (proposal.last === status || (proposal.last === 'unknown' && status !== 'confirmed'))) return;
    proposal.last = status;
    if (timedOut || (status !== 'submitted' && status !== 'unknown')) this.proposals.delete(intent);
    const retryable = update.state === 'not_sent' ? transient.has(update.reason ?? '') : undefined;
    this.report(proposal, status, update.reason, retryable);
  }
}

export function externalProfile(
  entry: string,
  record?: (step: Recording) => void,
  options?: { name: string; cwd: string; onCleanup?: (done: Promise<void>) => void },
): StrategyProfile {
  return {
    id: 'external-bot',
    version: 1,
    create() {
      const manager = new BotManager(
        options?.name ?? basename(entry),
        new BotProcess(entry, undefined, options?.cwd, options?.onCleanup),
        record,
      );
      return { managers: [manager], bot: manager.status };
    },
  };
}
