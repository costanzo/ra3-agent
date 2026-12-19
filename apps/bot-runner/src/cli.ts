import { closeSync, openSync, statSync, writeFileSync } from 'node:fs';
import { replay } from '../../../packages/runtime/src/bot/replay';
import { simulate } from '../../../packages/runtime/src/bot/scenario';
import { parseArgs } from 'node:util';
import { BridgeClient } from '../../../packages/runtime/src/bridge-client';
import { readFrame, sendIntent } from '../../../packages/runtime/src/adapters/bridge-adapter';
import { CommandGate } from '../../../packages/runtime/src/core/command-executor';
import { configureAgent } from '../../../packages/runtime/src';
import { externalProfile } from '../../../packages/runtime/src/bot/manager';
import { benchmark } from '../../../packages/runtime/src/bot/benchmark';

function live(entry: string, control: boolean, record?: string) {
  const output = record ? openSync(record, 'wx') : undefined;
  const profile = externalProfile(
    entry,
    output === undefined
      ? undefined
      : step => {
          writeFileSync(output, JSON.stringify(step) + '\n');
        },
  );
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
    },
    Date.now,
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
    options: {
      benchmark: { type: 'string' },
      compare: { type: 'string' },
      report: { type: 'string' },
      simulate: { type: 'string' },
      faults: { type: 'boolean' },
      control: { type: 'boolean' },
      record: { type: 'string' },
      replay: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help || positionals.length !== 1) {
    console.log(
      'ra3-bot <bot.js> [--control] [--record file.jsonl] | ra3-bot <bot.js> --replay file.jsonl | ra3-bot <bot.js> --simulate new.jsonl [--faults]',
    );
    console.log('ra3-bot <bot.js> --benchmark suite.json --report new-directory [--compare baseline.js]');
    if (!values.help) process.exitCode = 1;
    return;
  }
  if (!statSync(positionals[0]).isFile()) throw new Error('请指定编译后的 Bot 文件');
  if (values.benchmark !== undefined) {
    if (
      !values.report ||
      values.control ||
      values.faults ||
      values.replay !== undefined ||
      values.record !== undefined ||
      values.simulate !== undefined
    )
      throw new Error('批量测试需要 --report 新目录，且仅支持离线运行');
    const { passed, directory, candidate, baseline } = await benchmark(
      positionals[0],
      values.benchmark,
      values.report,
      values.compare,
    );
    console.log(JSON.stringify({ passed, directory, candidate, baseline }));
    if (!passed) process.exitCode = 1;
    return;
  }
  if (values.compare !== undefined || values.report !== undefined)
    throw new Error('--compare 和 --report 仅用于 --benchmark');
  if (values.simulate !== undefined) {
    if (values.control || values.replay !== undefined || values.record !== undefined)
      throw new Error('模拟仅支持离线决策');
    const file = openSync(values.simulate, 'wx');
    try {
      const summaries = await simulate(
        positionals[0],
        row => writeFileSync(file, JSON.stringify(row) + '\n'),
        values.faults,
      );
      console.log(JSON.stringify(summaries));
    } finally {
      closeSync(file);
    }
    return;
  }
  if (values.faults) throw new Error('--faults 仅用于 --simulate');
  if (values.replay !== undefined) {
    if (values.control || values.record !== undefined) throw new Error('回放仅支持离线决策');
    return replay(positionals[0], values.replay, row => console.log(JSON.stringify(row)));
  }
  live(positionals[0], values.control ?? false, values.record);
}

void main().catch(error => {
  console.error(String(error));
  process.exitCode = 1;
});
