import { createReadStream, closeSync, openSync, statSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { BridgeClient } from '../../../packages/runtime/src/bridge-client';
import { readFrame, sendIntent } from '../../../packages/runtime/src/adapters/bridge-adapter';
import { CommandGate } from '../../../packages/runtime/src/core/command-executor';
import { configureAgent } from '../../../packages/runtime/src';
import { externalProfile } from '../../../packages/runtime/src/bot/manager';
import { BotProcess } from '../../../packages/runtime/src/bot/process';
import type { Decision, Recording, Step } from '../../../packages/runtime/src/bot/protocol';
import { Scheduler, type Arbitration } from '../../../packages/runtime/src/bot/scheduler';

async function replay(entry: string, file: string) {
  const input = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  let worker: BotProcess | undefined;
  let match: string | undefined;
  let scheduler = new Scheduler();
  let pending: { input: Step; result: Decision } | undefined;
  function emit(trace?: Arbitration, discarded?: string) {
    if (!pending) return;
    const { input, result } = pending;
    const { matchId, sequence } = input.snapshot;
    let matchesRecording: boolean | undefined;
    if (trace) {
      // Use the recorded host gates. Offline replay cannot submit or re-read the live world.
      const expected = trace.candidates;
      const rows = scheduler.choose(expected.map(c => c.action), expected.map(c => c.id),
        expected.map(c => c.blocked), trace.validatedAt);
      matchesRecording = isDeepStrictEqual(result.actions, expected.map(c => c.action)) && isDeepStrictEqual(rows, expected);
    }
    console.log(JSON.stringify({ matchId, sequence, ...result, feedback: input.results, matchesRecording, discarded,
      recordedCandidates: trace?.candidates }));
    pending = undefined;
  }
  try {
    for await (const line of input) {
      if (!line.trim()) continue;
      const step = JSON.parse(line) as Recording;
      if (!step || typeof step !== 'object') throw new Error('无效的回放记录');
      if ('type' in step && step.type === 'discarded') {
        if (!pending || step.matchId !== match || step.sequence !== pending.input.snapshot.sequence) {
          throw new Error('失效记录与决策帧不匹配');
        }
        emit(undefined, step.reason);
        continue;
      }
      if ('type' in step && step.type === 'arbitration') {
        if (!pending || step.trace?.matchId !== match || step.trace.sequence !== pending.input.snapshot.sequence
          || !Array.isArray(step.trace.candidates)) throw new Error('无效的调度记录');
        emit(step.trace);
        continue;
      }
      emit();
      if ('type' in step) {
        if ((step.type !== 'match_end' && step.type !== 'match_interrupted')
          || !worker || match !== step.matchId || !Array.isArray(step.results)) {
          throw new Error('无效的退局记录');
        }
        if (step.type === 'match_end') worker.end(step.results, true, step.reason);
        else worker.end(step.results);
        worker = undefined;
        continue;
      }
      if (!step.snapshot?.matchId || !Array.isArray(step.results)) throw new Error('无效的快照记录');
      if (!worker || match !== step.snapshot.matchId) {
        worker?.end([], true, 'match_changed');
        match = step.snapshot.matchId;
        scheduler = new Scheduler();
        worker = new BotProcess(entry);
      }
      if (step.resetEvents) scheduler.resetTurns();
      for (const result of step.results) scheduler.feedback(result);
      pending = { input: step, result: await worker.step(step) };
    }
    emit();
  } finally {
    worker?.end();
    input.close();
  }
}

function live(entry: string, control: boolean, record?: string) {
  const output = record ? openSync(record, 'wx') : undefined;
  const profile = externalProfile(entry, output === undefined ? undefined : step => {
    writeFileSync(output, JSON.stringify(step) + '\n');
  });
  const gate = new CommandGate();
  const native = process.platform === 'win32';
  const agent = configureAgent([profile], profile.id)(
    intent => gate.agent(() => sendIntent(client, intent, Date.now(), native)),
    status => {
      const { matchId, mode, reason, bot } = status;
      console.log(JSON.stringify({ matchId, mode, reason, bot }));
      if (bot?.error) {
        process.exitCode = 1;
        queueMicrotask(stop);
      }
    }, Date.now,
    (intent, update) => console.log(JSON.stringify({ intent, update })),
  );
  let enabled: string | undefined;
  const client: BridgeClient = new BridgeClient(feed => {
    const frame = readFrame(feed, Date.now(), native, client.matchMap);
    agent.receive(frame);
    if (control && frame.world && frame.matchId !== enabled && agent.status.canControl) {
      enabled = frame.matchId;
      agent.setMode('control', frame.matchId);
    }
  });
  let stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    client.stop();
    agent.close();
    if (output !== undefined) closeSync(output);
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  client.start();
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { control: { type: 'boolean' }, record: { type: 'string' }, replay: { type: 'string' }, help: { type: 'boolean' } },
  });
  if (values.help || positionals.length !== 1) {
    console.log('ra3-bot <bot.js> [--control] [--record file.jsonl] | ra3-bot <bot.js> --replay file.jsonl');
    if (!values.help) process.exitCode = 1;
    return;
  }
  if (!statSync(positionals[0]).isFile()) throw new Error('请指定编译后的 Bot 文件');
  if (values.replay !== undefined) {
    if (values.control || values.record !== undefined) throw new Error('回放仅支持离线决策');
    return replay(positionals[0], values.replay);
  }
  live(positionals[0], values.control ?? false, values.record);
}

void main().catch(error => {
  console.error(String(error));
  process.exitCode = 1;
});
