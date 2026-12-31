import { collect, measure } from '../../../sdk/src/debug';
import { pathToFileURL } from 'node:url';
import { apiVersion, createWorld, WorldDiffer, type Bot, type CommandResult, type Terrain } from '../../../sdk/src';
import { ManagerPipeline } from '../../../sdk/src/manager-pipeline';
import type { Reply, Request } from './protocol';

const logs: string[] = [];
let bot: Bot | undefined;
let botCatalogHash: string | undefined;
let matchId: string | undefined;
let terrain: Terrain | undefined;
let managers: ManagerPipeline | undefined;
const differ = new WorldDiffer();

function log(message: string) {
  if (logs.length < 20) logs.push(String(message).slice(0, 500));
}

async function load(id: string) {
  const module = await import(pathToFileURL(process.argv[2]).href);
  const Entry = module.default?.default ?? module.default;
  if (typeof Entry !== 'function' || Entry.apiVersion !== apiVersion) {
    throw new Error(`入口须默认导出 Bot API v${apiVersion} 的 Bot 子类并实现 onStep`);
  }
  const hash = Entry.catalogVersion?.contentHash;
  if (typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash)) botCatalogHash = hash;
  const instance: Bot = new Entry();
  if (typeof instance.onStep !== 'function') throw new Error('Bot 需要实现 onStep');
  bot = instance;
  matchId = id;
  const context = { matchId: id, log };
  if (instance.configureManagers) {
    managers = new ManagerPipeline();
    await instance.configureManagers(managers);
    await managers.start(context);
  }
  await instance.onStart?.(context);
}

async function finish() {
  const current = bot;
  bot = undefined;
  differ.reset();
  try {
    await current?.onEnd?.();
  } finally {
    await managers?.end();
  }
}

async function deliver(results: CommandResult[]) {
  for (const result of results) await bot?.onCommandResult?.(result);
}

async function handle(request: Request): Promise<Reply> {
  if (request.type === 'end') {
    await deliver(request.results);
    if (request.reason && matchId) await bot?.onGameEnd?.({ matchId, result: 'unknown', reason: request.reason });
    await finish();
    return { type: 'end' };
  }
  const { results } = request.step;
  let { snapshot } = request.step;
  if (!bot) await load(snapshot.matchId);
  if (!bot || snapshot.matchId !== matchId) throw new Error('Bot 对局不匹配');
  if (request.step.reuseTerrain) {
    if (!terrain) throw new Error('录制缺少本局初始地形');
    snapshot = { ...snapshot, terrain };
  } else {
    terrain = snapshot.terrain;
    if (terrain) {
      Object.freeze(terrain.elevations);
      if (terrain.landmarks) {
        for (const items of [terrain.landmarks.starts, terrain.landmarks.oreNodes]) {
          items.forEach(Object.freeze);
          Object.freeze(items);
        }
        Object.freeze(terrain.landmarks);
      }
      Object.freeze(terrain);
    }
  }
  const diagnostics = collect(snapshot);
  const start = performance.now();
  await deliver(results);
  if (bot.onEvent || managers) {
    if (request.step.resetEvents) differ.reset();
    const world = createWorld(snapshot);
    const changes = differ.update(world);
    if (changes.state === 'ignored') return { type: 'decision', actions: [], logs: logs.splice(0), elapsedMs: 0 };
    for (const event of changes.events) await bot.onEvent?.(event, world);
    await managers?.update(world, changes, diagnostics.timings);
  }
  const output = await measure(snapshot, 'onStep', () => bot!.onStep(snapshot));
  const actions = output === undefined ? [] : Array.isArray(output) ? output : [output];
  if (actions.length > 128) throw new Error('一次决策最多返回 128 个动作');
  const squads = managers?.squadMemberships;
  return {
    type: 'decision',
    actions,
    ...diagnostics,
    squads: squads?.length ? squads : undefined,
    logs: logs.splice(0),
    elapsedMs: Math.round((performance.now() - start) * 10) / 10,
  };
}

let queue = Promise.resolve();
// Ctrl+C reaches the whole foreground process group. Let the parent send
// pending receipts and the end message before the worker exits.
process.on('SIGINT', () => {});
process.on('message', (request: Request) => {
  queue = queue.then(async () => {
    try {
      const reply = await handle(request);
      if (reply.type === 'decision' && botCatalogHash) {
        reply.botCatalogHash = botCatalogHash;
        botCatalogHash = undefined;
      }
      if (request.type === 'step' && request.sampleMemory && reply.type === 'decision') {
        reply.rssBytes = process.memoryUsage.rss();
      }
      process.send?.(reply);
    } catch (error) {
      await finish().catch(() => {});
      process.send?.({ type: 'error', message: String(error).slice(0, 500) });
    }
  });
});
process.on('disconnect', () => process.exit());
