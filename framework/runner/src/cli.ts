import { closeSync, mkdirSync, openSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentHome, appPaths } from '../../../scripts/app-paths.mjs';
import { parseArgs } from 'node:util';
import { openReplayCatalog } from '../../runtime/src/bot/catalog-archive';
import { readCatalog } from '../../sdk/src/catalog-source';

async function live(entry: string, name: string, control: boolean, record?: string) {
  const { LiveSession } = await import('../../runtime/src/live-session');
  const { scriptBotFactory } = await import('../../runtime/src/bot/manager');
  const { Recorder } = await import('../../runtime/src/bot/recorder');
  function fail(message: string) {
    console.error(message);
    process.exitCode = 1;
    queueMicrotask(stop);
  }
  const recorder = new Recorder(() => {
    if (recorder.error) fail('录制文件不完整 · ' + recorder.error);
  });
  const createBot = scriptBotFactory(entry, record ? recorder.start(record) : undefined, {
    name,
    cwd: process.cwd(),
    onCleanup: done => session.trackCleanup(done),
  });
  const session: InstanceType<typeof LiveSession> = new LiveSession({
    createBot,
    autoControl: control,
    offline: () => !!recorder.error,
    onCleanupError(error) {
      if (!process.exitCode) fail('Bot 清理失败 · ' + String(error));
    },
    onStatus({ matchId, mode, reason, bot }) {
      console.log(JSON.stringify({ matchId, mode, reason, bot }));
      if (bot?.error) fail(bot.error);
    },
    onControlError: reason => fail('无法继续自动指挥 · ' + reason),
    onCommand: (intent, update) => console.log(JSON.stringify({ intent, update })),
  });
  let stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    try {
      session.close();
    } finally {
      recorder.close();
    }
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  session.start();
}

function recording(path: string, kind: 'simulate' | 'record') {
  if (/\.br$/i.test(path)) throw new Error('请先录制为 JSONL，结束后用 --compress 压缩。');
  if (path) return path;
  const { recordings } = appPaths();
  mkdirSync(recordings, { recursive: true, mode: 0o700 });
  const file = join(recordings, kind + '-' + Date.now() + '.jsonl');
  console.error('录制文件', file);
  return file;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--print-home') {
    console.log(agentHome());
    return;
  }
  // parseArgs requires a string option to have a value, even for an automatic destination.
  const { values, positionals } = parseArgs({
    args: args.map((arg, i) =>
      (arg === '--simulate' || arg === '--record') && (i + 1 === args.length || args[i + 1].startsWith('--'))
        ? arg + '='
        : arg,
    ),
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
      catalog: { type: 'string' },
      'export-catalog': { type: 'string' },
      compress: { type: 'string' },
      replace: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  if (values['export-catalog'] !== undefined) {
    if (!values['export-catalog'] || positionals.length || Object.keys(values).length !== 1)
      throw new Error('用法：ra3-bot --export-catalog 新文件.catalog.json');
    const pack = readCatalog();
    writeFileSync(values['export-catalog'], JSON.stringify(pack), { flag: 'wx' });
    console.log(pack.version.contentHash);
    return;
  }
  // Choose the archive before importing any runtime module that constructs the host's SDK indexes.
  if (values.catalog !== undefined) {
    if (!values.catalog || !values.replay || Object.keys(values).some(k => k !== 'catalog' && k !== 'replay'))
      throw new Error('--catalog 仅用于 --replay 离线复算');
    openReplayCatalog(values.catalog);
  }
  if (values.compress !== undefined || values.replace) {
    if (!values.compress || positionals.length || Object.keys(values).some(k => k !== 'compress' && k !== 'replace'))
      throw new Error('用法：ra3-bot --compress 录制.jsonl [--replace]');
    const { compressRecording } = await import('../../runtime/src/bot/compress-recording');
    console.log(await compressRecording(values.compress, { replace: values.replace }));
    return;
  }
  if (values.help || positionals.length !== 1) {
    console.log(
      'ra3-bot <bot.js> [--control] [--record [file.jsonl]] | ra3-bot <bot.js> --replay file.jsonl[.br] | ra3-bot <bot.js> --simulate [new.jsonl] [--faults]',
    );
    console.log('ra3-bot <bot.js> --benchmark suite.json [--report new-directory] [--compare baseline.js]');
    console.log('ra3-bot --print-home');
    console.log('ra3-bot --export-catalog 新文件.catalog.json');
    console.log('ra3-bot <bot.js> --replay file.jsonl[.br] [--catalog 历史数据包.catalog.json]');
    console.log('ra3-bot --compress file.jsonl [--replace]  默认保留原文件，--replace 会在校验通过后删除原文件');
    if (!values.help) process.exitCode = 1;
    return;
  }
  if (!statSync(positionals[0]).isFile()) throw new Error('请指定编译后的 Bot 文件');
  if (values.benchmark !== undefined) {
    if (
      values.report === '' ||
      values.control ||
      values.faults ||
      values.replay !== undefined ||
      values.record !== undefined ||
      values.simulate !== undefined
    )
      throw new Error('批量测试仅支持离线运行，请指定新的报告目录或省略 --report');
    const { benchmark } = await import('../../runtime/src/bot/benchmark');
    const { passed, directory, candidate, baseline } = await benchmark(
      positionals[0],
      values.benchmark,
      values.report ?? join(appPaths().reports, 'benchmark-' + Date.now()),
      values.compare,
    );
    console.log(JSON.stringify({ passed, directory, candidate, baseline }));
    if (!passed) process.exitCode = 1;
    return;
  }
  if (values.compare !== undefined || values.report !== undefined)
    throw new Error('--compare 和 --report 仅用于 --benchmark');
  const { describeScript } = await import('../../runtime/src/bot/script');
  const { label } = await describeScript(positionals[0]);
  if (values.simulate !== undefined) {
    if (values.control || values.replay !== undefined || values.record !== undefined)
      throw new Error('模拟仅支持离线决策');
    const { simulate } = await import('../../runtime/src/bot/scenario');
    const file = openSync(recording(values.simulate, 'simulate'), 'wx');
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
    const { replay } = await import('../../runtime/src/bot/replay');
    return replay(positionals[0], values.replay, row => console.log(JSON.stringify(row)));
  }
  return live(
    positionals[0],
    label,
    values.control ?? false,
    values.record === undefined ? undefined : recording(values.record, 'record'),
  );
}

void main().catch(error => {
  console.error(String(error));
  process.exitCode = 1;
});
