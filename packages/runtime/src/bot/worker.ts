import { pathToFileURL } from 'node:url';
import { apiVersion, type Bot, type CommandResult } from '../../../sdk/src';
import type { Reply, Request } from './protocol';

const logs: string[] = [];
let bot: Bot | undefined;

function log(message: string) {
  if (logs.length < 20) logs.push(String(message).slice(0, 500));
}

async function load(matchId: string): Promise<Bot> {
  const module = await import(pathToFileURL(process.argv[2]).href);
  const Entry = module.default?.default ?? module.default;
  if (typeof Entry !== 'function' || Entry.apiVersion !== apiVersion) {
    throw new Error('入口须默认导出 SDK v1 的 Bot 子类并实现 onStep');
  }
  const instance: Bot = new Entry();
  if (typeof instance.onStep !== 'function') throw new Error('Bot 需要实现 onStep');
  await instance.onStart?.({ matchId, log });
  return instance;
}

async function deliver(results: CommandResult[]) {
  for (const result of results) await bot?.onCommandResult?.(result);
}

async function handle(request: Request): Promise<Reply> {
  if (request.type === 'end') {
    await deliver(request.results);
    await bot?.onEnd?.();
    return { type: 'end' };
  }
  const { snapshot, results } = request.step;
  bot ??= await load(snapshot.matchId);
  const start = performance.now();
  await deliver(results);
  const output = await bot.onStep(snapshot);
  const actions = output === undefined ? [] : Array.isArray(output) ? output : [output];
  if (actions.length > 128) throw new Error('一次决策最多返回 128 个动作');
  return { type: 'decision', actions, logs: logs.splice(0), elapsedMs: Math.round((performance.now() - start) * 10) / 10 };
}

let queue = Promise.resolve();
process.on('message', (request: Request) => {
  queue = queue.then(async () => {
    try {
      const reply = await handle(request);
      process.send?.(reply);
    } catch (error) {
      process.send?.({ type: 'error', message: String(error).slice(0, 500) });
    }
  });
});
process.on('disconnect', () => process.exit());
