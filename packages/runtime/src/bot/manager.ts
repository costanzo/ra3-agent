import { basename } from 'node:path';
import type { Action, CommandResult, Snapshot } from '../../../sdk/src';
import type { CommandUpdate } from '../command-history';
import type { AgentManager, BotStatus, FrameContext, Intent, ReadyFrame, StrategyProfile } from '../core/contracts';
import { describe, snapshotForBot, toIntent, validAction } from './actions';
import { BotProcess } from './process';
import type { Decision, Step } from './protocol';

interface Evaluation {
  source: Snapshot;
  work: Promise<Decision>;
  invalid: boolean;
}

interface Proposal {
  action: Action;
  id: string;
}

export class BotManager implements AgentManager {
  readonly id = 'external-bot';
  readonly status: BotStatus;
  private evaluation?: Evaluation;
  private next?: Intent;
  private claimed?: string;
  private readonly proposals = new WeakMap<Intent, Proposal>();
  private readonly blocked = new Set<string>();
  private readonly manual = new Set<string>();
  private readonly results: CommandResult[] = [];
  private counter = 0;

  constructor(name: string, private readonly process: Pick<BotProcess, 'step' | 'end'>,
    private readonly record?: (step: Step) => void) {
    this.status = { name, actions: [], skipped: [], logs: [] };
  }

  canControl(frame: ReadyFrame) {
    return !this.status.error && (frame.canControl || frame.canTrain || frame.canBuild);
  }

  onInvalidate() {
    if (this.evaluation) this.evaluation.invalid = true;
    this.next = undefined;
    this.status.actions = [];
    this.status.skipped = [];
  }

  onEnd() { this.process.end(this.results.splice(0)); }
  onBuildingTakeOver(id: string) {
    this.manual.add(id);
    this.onInvalidate();
  }
  onTakeOver() { this.onInvalidate(); }
  candidate() { return this.next; }

  onFrame(context: FrameContext) {
    if (this.claimed) context.units.release(this.claimed);
    this.claimed = undefined;
    this.next = undefined;
    if (this.status.error) return;
    if (!this.evaluation) {
      const snapshot = snapshotForBot(context, this.blocked, this.manual);
      const step = { snapshot, results: this.results.splice(0) };
      const work = Promise.resolve().then(() => {
        this.record?.(step);
        return this.process.step(step);
      });
      const evaluation = { source: snapshot, work, invalid: false };
      this.evaluation = evaluation;
      const clear = () => { if (this.evaluation === evaluation) this.evaluation = undefined; };
      void work.then(clear, clear);
    }

    // Every new snapshot supersedes the previous subscriber. Only one worker call runs.
    const evaluation = this.evaluation;
    context.defer(evaluation.work, decision => {
      if (!evaluation.invalid) this.accept(decision, evaluation.source, context);
    }, error => this.fault(String(error)));
  }

  private fault(message: string) {
    this.status.error = message;
    this.status.actions = [];
    this.process.end();
  }

  private accept(decision: Decision, source: Snapshot, context: FrameContext) {
    if (!decision.actions.every(validAction)) return this.fault('Bot 返回了无效的动作');
    this.status.elapsedMs = decision.elapsedMs;
    this.status.sequence = source.sequence;
    this.status.actions = [];
    this.status.skipped = [];
    if (decision.logs.length) this.status.logs = [...this.status.logs, ...decision.logs].slice(-8);
    for (const action of decision.actions) {
      const proposal = { id: source.matchId + '/' + ++this.counter, action };
      const intent = toIntent(action, source, context.frame, this.status.name);
      const target = 'unitId' in action ? action.unitId : 'production';
      if (!intent || this.blocked.has(target) || !context.canSubmit(intent)
        || ('unitId' in action && context.units.reserved().has(action.unitId))) {
        this.skip(proposal, '当前不可用', context.mode);
      } else if (this.next) {
        this.skip(proposal, '优先级较低', context.mode);
      } else if (context.mode === 'control' && 'unitId' in action && !context.units.claim(action.unitId)) {
        this.skip(proposal, '单位已被接管', context.mode);
      } else {
        if (context.mode === 'control' && 'unitId' in intent) this.claimed = intent.unitId;
        this.status.actions.push(describe(action));
        this.proposals.set(intent, proposal);
        this.next = intent;
      }
    }
  }

  private skip(proposal: Proposal, reason: string, mode: Snapshot['mode']) {
    this.status.skipped.push(describe(proposal.action) + ' · ' + reason);
    if (mode === 'control') this.results.push({ ...proposal, status: 'skipped', reason });
  }

  onSkipped(intent: Intent) {
    this.status.actions = [];
    const proposal = this.proposals.get(intent);
    if (proposal) this.skip(proposal, '发送通道忙', 'control');
  }

  onCommand(intent: Intent, update: CommandUpdate) {
    const proposal = this.proposals.get(intent);
    if (!proposal) return;
    const target = 'unitId' in intent ? intent.unitId : 'production';
    if (update.state === 'sending') {
      this.blocked.add(target);
      return;
    }
    if (update.state === 'queued') return;
    const status = update.state === 'not_sent' ? 'skipped' : update.state;
    if (status !== 'submitted' && status !== 'unknown') this.blocked.delete(target);
    this.results.push({ ...proposal, status, reason: update.reason });
  }
}

export function externalProfile(entry: string, record?: (step: Step) => void,
  options?: { name: string; cwd: string }): StrategyProfile {
  return {
    id: 'external-bot', version: 1,
    create() {
      const manager = new BotManager(options?.name ?? basename(entry), new BotProcess(entry, undefined, options?.cwd), record);
      return { managers: [manager], bot: manager.status };
    },
  };
}
