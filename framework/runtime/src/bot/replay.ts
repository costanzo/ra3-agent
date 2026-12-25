import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { isDeepStrictEqual } from 'node:util';
import { validAction } from './actions';
import { BotProcess } from './process';
import type { Decision, Recording, Step } from './protocol';
import { Scheduler, type Arbitration } from './scheduler';

export interface ReplayFrame extends Decision {
  matchId: string;
  sequence: number;
  feedback: Step['results'];
  matchesRecording?: boolean;
  discarded?: string;
  recordedCandidates?: Arbitration['candidates'];
}

// With no strategy, only read recorded decisions. Mid-match clips lack the worker's earlier state.
export async function replay(
  entry: string | undefined,
  file: string,
  output: (frame: ReplayFrame, snapshot: Step['snapshot']) => void,
  cwd?: string,
) {
  const stream = createReadStream(file);
  const input = createInterface({ input: stream, crlfDelay: Infinity });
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
    for await (const line of input) {
      lineNumber++;
      if (!line.trim()) continue;
      const step = JSON.parse(line) as Recording;
      if (!step || typeof step !== 'object') throw new Error('无效的回放记录');
      if ('type' in step && step.type === 'discarded') {
        if (
          typeof step.reason !== 'string' ||
          !pending ||
          step.matchId !== match ||
          step.sequence !== pending.input.snapshot.sequence
        ) {
          throw new Error('失效记录与决策帧不匹配');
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
          throw new Error('无效的调度记录');
        emit(step.trace);
        continue;
      }
      emit();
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
        throw new Error('无效的历史回执');
      if ('type' in step) {
        if ((step.type !== 'match_end' && step.type !== 'match_interrupted') || !match || match !== step.matchId) {
          throw new Error('无效的退局记录');
        }
        if (step.type === 'match_end') await finish(step.results, true, step.reason);
        else await finish(step.results);
        match = undefined;
        continue;
      }
      if (
        !step.snapshot?.matchId ||
        typeof step.snapshot.matchId !== 'string' ||
        !Number.isSafeInteger(step.snapshot.sequence)
      )
        throw new Error('无效的快照记录');
      if (match !== step.snapshot.matchId) {
        await finish([], true, 'match_changed');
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
      if (!result.actions.every(validAction)) throw new Error('策略返回无效的动作');
      pending = { input: step, result };
    }
    emit();
    await finish();
  } catch (error) {
    // Retire the worker without hiding the original malformed input or Bot error.
    await finish().catch(() => {});
    throw new Error('回放第 ' + lineNumber + ' 行 · ' + String(error).slice(0, 300));
  } finally {
    input.close();
    stream.destroy();
  }
}
