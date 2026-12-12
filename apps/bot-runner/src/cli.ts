import { createReadStream, closeSync, openSync, statSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { BridgeClient } from '../../../packages/runtime/src/bridge-client';
import { readFrame, sendIntent } from '../../../packages/runtime/src/adapters/bridge-adapter';
import { CommandGate } from '../../../packages/runtime/src/core/command-executor';
import { configureAgent } from '../../../packages/runtime/src';
import { externalProfile } from '../../../packages/runtime/src/bot/manager';
import { BotProcess } from '../../../packages/runtime/src/bot/process';
import type { Recording } from '../../../packages/runtime/src/bot/protocol';

async function replay(entry: string, file: string) {
  const input = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  let worker: BotProcess | undefined;
  let match: string | undefined;
  try {
    for await (const line of input) {
      if (!line.trim()) continue;
      const step = JSON.parse(line) as Recording;
      if ('type' in step) {
        if (step.type !== 'match_end' || !worker || match !== step.matchId || !Array.isArray(step.results)) {
          throw new Error('无效的退局记录');
        }
        worker.end(step.results, true);
        worker = undefined;
        continue;
      }
      if (!step.snapshot?.matchId || !Array.isArray(step.results)) throw new Error('无效的快照记录');
      if (!worker || match !== step.snapshot.matchId) {
        worker?.end([], true);
        match = step.snapshot.matchId;
        worker = new BotProcess(entry);
      }
      const result = await worker.step(step);
      console.log(JSON.stringify({ matchId: match, sequence: step.snapshot.sequence, ...result }));
    }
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
    const frame = readFrame(feed, Date.now(), native);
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
