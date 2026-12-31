import { recordingLines } from '../../../../scripts/recording-lines.mjs';
import { isDeepStrictEqual } from 'node:util';
import { catalogVersion } from '../../../sdk/src/catalog';
import { validAction } from './actions';
import { BotProcess } from './process';
import { isBoundary, type Decision, type Recording, type Step } from './protocol';
import { Scheduler, type Arbitration } from './scheduler';

export interface ReplayFrame extends Decision {
  matchId: string;
  sequence: number;
  feedback: Step['results'];
  matchesRecording?: boolean;
  discarded?: string;
  recordedCandidates?: Arbitration['candidates'];
}

const replayIssues = {
  invalidRecord: '无效的回放记录',
  hostCatalogMismatch: '宿主的游戏数据与录制版本不一致，请使用录制时的数据包复算，或直接查看录制。',
  botCatalogMismatch: '机器人的游戏数据与录制版本不一致，请使用录制时的机器人版本复算，或直接查看录制。',
  mismatchedDiscard: '失效记录与决策帧不匹配',
  invalidArbitration: '无效的调度记录',
  missingArbitration: '决策帧缺少仲裁或失效记录',
  invalidReceipt: '无效的历史回执',
  invalidEnd: '无效的退局记录',
  invalidSnapshot: '无效的快照记录',
  missingBoundary: '切局前缺少对局边界',
  invalidAction: '策略返回无效的动作',
};
type ReplayIssue = keyof typeof replayIssues;

class InvalidRecording extends Error {
  constructor(readonly issue: ReplayIssue) {
    super(replayIssues[issue]);
  }
}

// Preserve the CLI's existing error text while allowing the desktop to
// translate validation failures separately from arbitrary script errors.
export class ReplayError extends Error {
  readonly issue?: ReplayIssue;
  readonly detail: string;
  constructor(
    readonly line: number,
    cause: unknown,
  ) {
    const detail = String(cause).slice(0, 300);
    super('回放第 ' + line + ' 行 · ' + detail);
    this.detail = detail;
    if (cause instanceof InvalidRecording) this.issue = cause.issue;
  }
}

// With no strategy, only read recorded decisions. Mid-match clips lack the worker's earlier state.
export async function replay(
  entry: string | undefined,
  file: string,
  output: (frame: ReplayFrame, snapshot: Step['snapshot']) => void,
  cwd?: string,
  maxBytes?: number,
) {
  let worker: BotProcess | undefined;
  let match: string | undefined;
  let scheduler = new Scheduler();
  let pending: { input: Step; result?: Decision } | undefined;
  async function finish(...args: Parameters<BotProcess['end']>) {
    if (!worker) return;
    const current = worker;
    worker = undefined;
    current.end(...args);
    try {
      await current.waitForEnd();
    } catch (error) {
      throw new Error('对局 ' + match + ' 清理失败 · ' + String(error));
    }
  }

  function emit(trace?: Arbitration, discarded?: string) {
    if (!pending) return;
    const { input, result } = pending;
    const { matchId, sequence } = input.snapshot;
    let matchesRecording: boolean | undefined;
    if (trace && result) {
      // Use the recorded host gates. Offline replay cannot submit or re-read the live world.
      const expected = trace.candidates;
      const rows = scheduler.choose(
        expected.map(c => c.action),
        expected.map(c => c.id),
        expected.map(c => c.blocked),
        trace.validatedAt,
      );
      matchesRecording =
        isDeepStrictEqual(
          result.actions,
          expected.map(c => c.action),
        ) && isDeepStrictEqual(rows, expected);
    }
    output(
      {
        matchId,
        sequence,
        ...(result ?? {
          type: 'decision',
          actions: [],
          logs: [],
          elapsedMs: trace && Number.isFinite(trace.elapsedMs) ? trace.elapsedMs : 0,
        }),
        feedback: input.results,
        matchesRecording,
        discarded,
        recordedCandidates: trace?.candidates,
      },
      input.snapshot,
    );
    pending = undefined;
  }
  let lineNumber = 0;
  try {
    for await (const line of recordingLines(file, maxBytes)) {
      lineNumber++;
      if (!line.trim()) continue;
      const step = JSON.parse(line) as Recording;
      if (!step || typeof step !== 'object') throw new InvalidRecording('invalidRecord');
      if ('type' in step && step.type === 'discarded') {
        if (
          typeof step.reason !== 'string' ||
          !pending ||
          step.matchId !== match ||
          step.sequence !== pending.input.snapshot.sequence
        ) {
          throw new InvalidRecording('mismatchedDiscard');
        }
        emit(undefined, step.reason);
        continue;
      }
      if ('type' in step && step.type === 'arbitration') {
        if (
          !pending ||
          step.trace?.matchId !== match ||
          step.trace.sequence !== pending.input.snapshot.sequence ||
          !Array.isArray(step.trace.candidates) ||
          step.trace.candidates.length > 128 ||
          step.trace.candidates.some(
            c =>
              !c ||
              typeof c.id !== 'string' ||
              typeof c.reason !== 'string' ||
              typeof c.selected !== 'boolean' ||
              !Number.isFinite(c.priority) ||
              !validAction(c.action) ||
              (c.blocked !== undefined && typeof c.blocked !== 'string'),
          )
        )
          throw new InvalidRecording('invalidArbitration');
        // Older scripts and recordings may not declare their bundled SDK data.
        if (worker?.catalogHash && step.botCatalogHash !== undefined && step.botCatalogHash !== worker.catalogHash)
          throw new InvalidRecording('botCatalogMismatch');
        emit(step.trace);
        continue;
      }
      if (pending) throw new InvalidRecording('missingArbitration');
      if (
        !Array.isArray(step.results) ||
        step.results.some(
          r =>
            !r ||
            typeof r.id !== 'string' ||
            !validAction(r.action) ||
            typeof r.status !== 'string' ||
            (r.reason !== undefined && typeof r.reason !== 'string') ||
            (r.sequence !== undefined && !Number.isSafeInteger(r.sequence)),
        )
      )
        throw new InvalidRecording('invalidReceipt');
      if ('type' in step) {
        if (!isBoundary(step, match)) {
          throw new InvalidRecording('invalidEnd');
        }
        if (step.type === 'match_end') await finish(step.results, step.reason);
        else await finish(step.results);
        match = undefined;
        continue;
      }
      if (
        !step.snapshot?.matchId ||
        typeof step.snapshot.matchId !== 'string' ||
        !Number.isSafeInteger(step.snapshot.sequence) ||
        !Array.isArray(step.snapshot.observedUnits) ||
        !Array.isArray(step.snapshot.buildings) ||
        step.snapshot.buildings.some(
          b => b?.structureReady !== undefined && (b.ownership !== 'local' || typeof b.structureReady !== 'boolean'),
        )
      )
        throw new InvalidRecording('invalidSnapshot');
      if (
        entry !== undefined &&
        step.catalogVersion !== undefined &&
        !isDeepStrictEqual(step.catalogVersion, catalogVersion)
      )
        throw new InvalidRecording('hostCatalogMismatch');
      if (match !== step.snapshot.matchId) {
        if (match) throw new InvalidRecording('missingBoundary');
        match = step.snapshot.matchId;
        scheduler = new Scheduler();
        if (entry !== undefined) worker = new BotProcess(entry, undefined, cwd);
      }
      if (!worker) {
        pending = { input: step };
        continue;
      }
      if (step.resetEvents) scheduler.resetTurns();
      for (const result of step.results) scheduler.feedback(result);
      const result = await worker.step(step);
      if (!result.actions.every(validAction)) throw new InvalidRecording('invalidAction');
      pending = { input: step, result };
    }
    if (pending) throw new InvalidRecording('missingArbitration');
    await finish();
  } catch (error) {
    // Retire the worker without hiding the original malformed input or Bot error.
    await finish().catch(() => {});
    throw new ReplayError(lineNumber, error);
  }
}
