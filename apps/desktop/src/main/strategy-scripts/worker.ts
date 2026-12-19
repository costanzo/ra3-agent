import { parentPort } from 'node:worker_threads';
import type { ProductionInputV1, ReinforcementGoalV1, ScriptDraft } from '../../strategy-script';
import { evaluate, type RuleProgram } from './program';
import type { CompiledDraft } from './compiler';

export interface ScriptJobs {
  validate: { input: ScriptDraft; output: CompiledDraft };
  evaluate: { input: { program: RuleProgram; input: ProductionInputV1 }; output: ReinforcementGoalV1 | null };
}

export type ScriptJob = { [K in keyof ScriptJobs]: { kind: K; payload: ScriptJobs[K]['input'] } }[keyof ScriptJobs];

parentPort?.on('message', async ({ id, job }: { id: number; job: ScriptJob }) => {
  try {
    const value =
      job.kind === 'validate'
        ? (await import('./compiler')).validateDraft(job.payload)
        : evaluate(job.payload.program, job.payload.input);
    parentPort?.postMessage({ id, ok: true, value });
  } catch (error) {
    parentPort?.postMessage({ id, ok: false, reason: error instanceof Error ? error.message : '脚本工作进程出错' });
  }
});
