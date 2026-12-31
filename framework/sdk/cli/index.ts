import { closeSync, mkdirSync, openSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentHome, appPaths } from '../../../scripts/app-paths.mjs';
import { parseArgs } from 'node:util';
import { openReplayCatalog } from '../../runtime/src/bot/catalog-archive';
import { readCatalog } from '../src/catalog-source';

const offlineOnly = 'CLI 仅支持离线测试，请指定 --simulate、--replay 或 --benchmark。实时对战请使用桌面端。';

function recording(path: string) {
  if (/\.br$/i.test(path)) throw new Error('请先录制为 JSONL，结束后用 --compress 压缩。');
  if (path) return path;
  const { recordings } = appPaths();
  mkdirSync(recordings, { recursive: true, mode: 0o700 });
  const file = join(recordings, 'simulate-' + Date.now() + '.jsonl');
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
      arg === '--simulate' && (i + 1 === args.length || args[i + 1].startsWith('--')) ? arg + '=' : arg,
    ),
    allowPositionals: true,
    options: {
      benchmark: { type: 'string' },
      compare: { type: 'string' },
      report: { type: 'string' },
      simulate: { type: 'string' },
      faults: { type: 'boolean' },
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
    console.log('ra3-bot <bot.js> --simulate [new.jsonl] [--faults]');
    console.log('ra3-bot <bot.js> --benchmark suite.json [--report new-directory] [--compare baseline.js]');
    console.log('ra3-bot --print-home');
    console.log('ra3-bot --export-catalog 新文件.catalog.json');
    console.log('ra3-bot <bot.js> --replay file.jsonl[.br] [--catalog 历史数据包.catalog.json]');
    console.log('ra3-bot --compress file.jsonl [--replace]  默认保留原文件，--replace 会在校验通过后删除原文件');
    if (!values.help) process.exitCode = 1;
    return;
  }
  const { benchmark: suite, simulate: destination, replay: file } = values;
  if ([suite, destination, file].filter(value => value !== undefined).length !== 1) throw new Error(offlineOnly);
  if (values.faults && destination === undefined) throw new Error('--faults 仅用于 --simulate');
  if (suite === undefined && (values.compare !== undefined || values.report !== undefined))
    throw new Error('--compare 和 --report 仅用于 --benchmark');
  const [entry] = positionals;
  if (!statSync(entry).isFile()) throw new Error('请指定编译后的 Bot 文件');
  if (suite !== undefined) {
    if (!suite || values.report === '' || values.compare === '') throw new Error('请指定批量测试的配置文件和有效路径');
    const { benchmark } = await import('../../runtime/src/bot/benchmark');
    const { passed, directory, candidate, baseline } = await benchmark(
      entry,
      suite,
      values.report ?? join(appPaths().reports, 'benchmark-' + Date.now()),
      values.compare,
    );
    console.log(JSON.stringify({ passed, directory, candidate, baseline }));
    if (!passed) process.exitCode = 1;
    return;
  }
  const { describeScript } = await import('../../runtime/src/bot/script');
  await describeScript(entry);
  if (file !== undefined) {
    const { replay } = await import('../../runtime/src/bot/replay');
    return replay(entry, file, row => console.log(JSON.stringify(row)));
  }
  if (destination !== undefined) {
    const { simulate } = await import('../../runtime/src/bot/scenario');
    const fd = openSync(recording(destination), 'wx');
    try {
      const summaries = await simulate(entry, row => writeFileSync(fd, JSON.stringify(row) + '\n'), values.faults);
      console.log(JSON.stringify(summaries));
    } finally {
      closeSync(fd);
    }
  }
}

void main().catch(error => {
  console.error(String(error));
  if (error?.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') console.error(offlineOnly);
  process.exitCode = 1;
});
