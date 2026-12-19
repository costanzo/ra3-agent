import { benchmark } from '@runtime/bot/benchmark';
import type { BenchmarkProgress, BenchmarkPreset } from '../bot-api';
import { createBot, templates } from '../../../../scripts/bot-kit.mjs';
import { openCode, upgrade, versions } from './bot-versions';
import { Recorder, review } from './bot-recording';
import { randomUUID } from 'node:crypto';
import { watch, type FSWatcher } from 'node:fs';
import { readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import type { BotLibrary, BotReply, BotRequest, BotWork, LocalBot } from '../bot-api';
import { describeProject, isBotScript, isFile, projectEntry, runNpm, stopBuild } from './bot-project';

const allied: LocalBot = { id: 'allied-baseline', name: '盟军自动对战', kind: 'example', path: '', autoReload: false };
const examples: LocalBot[] = [
  allied,
  { id: 'allied-infantry-rush', name: '盟军双兵营快攻', kind: 'example', path: '', autoReload: false },
  { id: 'hello-bot', name: '单兵移动教学', kind: 'example', path: '', autoReload: false },
];
const ok = { ok: true } as const;
const failed = (reason: string) => ({ ok: false, reason }) as const;

export class LocalBotLibrary {
  private items = [...examples];
  private selectedId = allied.id;
  private activeId: string | null = null;
  private entry?: string;
  private work: BotLibrary['work'] = {};
  private busy = false;
  private closed = false;
  private watching?: FSWatcher;
  private timer?: ReturnType<typeof setTimeout>;
  private queuedReloadId?: string;
  private child?: ChildProcess;
  private stoppedGeneration = 0;
  readonly recorder = new Recorder(() => this.publish());
  private readonly kit = join(__dirname, '../kit');
  offline = false;
  private batch?: AbortController;
  private progress?: BenchmarkProgress;

  constructor(
    private readonly file: string,
    private readonly exampleDirectory: string,
    private readonly activate: (bot?: { entry: string; name: string; cwd: string }) => void,
    private readonly pause: () => void,
    private readonly change: (value: BotLibrary) => void,
  ) {}

  get state(): BotLibrary {
    return {
      templates,
      benchmark: this.progress,
      nativeAvailable: process.platform === 'win32',
      recording: this.recorder.path,
      recordingError: this.recorder.error,
      items: this.items,
      selectedId: this.selectedId,
      activeId: this.activeId,
      work: this.work,
      busy: this.busy,
    };
  }

  async load(commandLineEntry?: string) {
    try {
      const saved = JSON.parse(await readFile(this.file, 'utf8'));
      if (Array.isArray(saved.items)) this.items = [...examples, ...saved.items.filter(validSavedBot)];
      if (this.items.some(item => item.id === saved.selectedId)) this.selectedId = saved.selectedId;
    } catch {
      // A first launch has no library.
    }
    if (commandLineEntry) {
      const bot = await this.add('script', commandLineEntry);
      if (bot.ok && this.selectedId) await this.run({ type: 'start', id: this.selectedId });
    }
  }

  private publish() {
    this.change(this.state);
  }

  private finishOperation() {
    this.busy = false;
    this.publish();
    if (this.queuedReloadId) {
      const id = this.queuedReloadId;
      this.queuedReloadId = undefined;
      this.scheduleReload(id);
    }
  }

  private async save() {
    const contents = JSON.stringify(
      { items: this.items.filter(item => item.kind !== 'example'), selectedId: this.selectedId },
      null,
      2,
    );
    await writeFile(this.file + '.tmp', contents, 'utf8');
    await rename(this.file + '.tmp', this.file);
  }

  async add(kind: 'project' | 'script', path: string): Promise<BotReply> {
    if (this.busy || this.closed) return failed('当前有一项操作正在进行。');
    this.busy = true;
    this.publish();
    try {
      path = await realpath(path);
      const existing = this.items.find(item => item.kind === kind && item.path === path);
      if (existing) this.selectedId = existing.id;
      else {
        if (kind === 'script' && (!isBotScript(path) || !(await isFile(path)))) {
          return failed('请选择已编译的 .js、.cjs 或 .mjs 文件。');
        }
        const project = kind === 'project' ? await describeProject(path) : undefined;
        const bot = {
          id: randomUUID(),
          name: project?.name ?? basename(path),
          path,
          kind,
          autoReload: false,
          entry: project?.entry ? relative(path, project.entry) : undefined,
        };
        this.items = [...this.items, bot];
        this.selectedId = bot.id;
      }
      await this.save();
      return ok;
    } catch (error) {
      return failed(errorMessage(error));
    } finally {
      this.finishOperation();
    }
  }

  async create(path: string, template: string) {
    if (this.closed || this.busy) return failed('当前有一项操作正在进行。');
    this.busy = true;
    this.publish();
    try {
      await createBot(this.kit, path, template);
    } finally {
      this.finishOperation();
    }
    return this.add('project', path);
  }

  async run(
    request: Exclude<BotRequest, { type: 'import' | 'launcher' | 'create' | 'prepare' | 'stop-launcher' }>,
    path?: string,
  ): Promise<BotReply> {
    if (request.type === 'cancel-benchmark') {
      this.batch?.abort(new Error('批量测试已停止。'));
      if (this.batch && this.child) stopBuild(this.child);
      return ok;
    }
    if (request.type === 'open-benchmark') return failed('请先选择报告。');
    if (request.type === 'finish-record') {
      this.recorder.close();
      return ok;
    }
    if (request.type === 'stop' && !this.closed) {
      this.stop();
      return ok;
    }
    if (this.busy || this.closed || request.type === 'stop') return failed('当前有一项操作正在进行。');
    const bot = this.items.find(item => item.id === request.id);
    if (!bot) return failed('找不到这个机器人。');

    const generation = this.stoppedGeneration;
    this.busy = true;
    this.publish();
    try {
      switch (request.type) {
        case 'benchmark':
          if (!path) return failed('请选择新报告目录。');
          return await this.runBenchmark(bot, request.preset, path, request.baseline);
        case 'label-version': {
          if (bot.kind === 'example') return failed('内置示例无需命名版本。');
          const label = request.label.trim();
          const original = this.items;
          this.items = original.map(item =>
            item.id === bot.id ? { ...item, versionLabel: label || undefined } : item,
          );
          try {
            await this.save();
          } catch (error) {
            this.items = original;
            throw error;
          }
          return ok;
        }
        case 'versions':
        case 'upgrade':
        case 'edit':
          if (bot.kind !== 'project') return failed('请选择项目。');
          if (request.type === 'edit') {
            await openCode(bot.path);
            return ok;
          }
          if (request.type === 'upgrade') {
            if (bot.id === this.activeId) return failed('请先停止此项目。');
            await upgrade(bot.path, this.kit, () => this.npm(bot, 'install'));
            this.setWork(bot.id, { phase: 'ready', message: '依赖已更新，请重新构建。', entry: undefined });
          }
          return { ok: true, versions: await versions(bot.path, this.kit) };
        case 'record':
          if (!path || this.recorder.path) return failed('请先结束当前录制。');
          await this.start(bot, generation, path);
          break;
        case 'replay':
        case 'simulate': {
          if (!path || this.activeId) return failed('请先停止当前 Bot。');
          this.offline = true;
          this.pause();
          const entry = await this.prepare(bot);
          return await review(
            entry,
            path,
            bot.kind === 'project' ? bot.path : dirname(entry),
            request.type === 'simulate',
          );
        }
        case 'select':
          this.selectedId = bot.id;
          await this.save();
          break;
        case 'remove':
          if (bot.kind === 'example') return failed('内置示例可以随时使用。');
          if (bot.id === this.activeId) this.stop();
          this.items = this.items.filter(item => item.id !== bot.id);
          if (this.selectedId === bot.id) this.selectedId = allied.id;
          this.work = Object.fromEntries(Object.entries(this.work).filter(([id]) => id !== bot.id));
          await this.save();
          break;
        case 'watch':
          if (bot.kind === 'example') return failed('内置示例无需重载。');
          this.items = this.items.map(item => (item.id === bot.id ? { ...item, autoReload: request.enabled } : item));
          this.watchActive();
          await this.save();
          break;
        case 'install':
          if (bot.id === this.activeId) return failed('请先停止此项目。');
          if (bot.kind !== 'project') return failed('请先导入一个项目。');
          await this.npm(bot, 'install');
          this.setWork(bot.id, { phase: 'ready', message: '依赖已安装。' });
          break;
        case 'start':
        case 'reload':
          await this.start(bot, generation);
          break;
      }
      return ok;
    } catch (error) {
      if (this.batch?.signal.aborted) return ok;
      if (this.stoppedGeneration !== generation) {
        this.setWork(bot.id, { phase: 'ready', message: '操作已取消。' });
        return ok;
      }
      const message = errorMessage(error);
      this.setWork(bot.id, { phase: 'error', message });
      return failed(message);
    } finally {
      this.offline = false;
      this.progress = undefined;
      this.batch = undefined;
      this.finishOperation();
    }
  }

  private async runBenchmark(
    bot: LocalBot,
    preset: BenchmarkPreset,
    path: string,
    baselineId?: string,
  ): Promise<BotReply> {
    if (this.activeId) return failed('请先停止当前 Bot。');
    const baseline = this.items.find(item => item.id === baselineId);
    if (baselineId && (!baseline || baseline === bot)) return failed('请选择另一个策略版本作为对照。');
    const controller = new AbortController();
    this.batch = controller;
    this.offline = true;
    this.pause();
    this.progress = { completed: 0, total: 0 };
    this.publish();
    const entry = await this.prepare(bot);
    controller.signal.throwIfAborted();
    const compare = baseline && (await this.prepare(baseline));
    controller.signal.throwIfAborted();
    const label = (item: LocalBot) => (item.versionLabel ? item.name + ' · ' + item.versionLabel : item.name);
    const versions = { candidate: label(bot), baseline: baseline && label(baseline) };
    const { report } = await benchmark(entry, join(__dirname, '../benchmarks', preset + '.json'), path, compare, {
      cwd: bot.kind === 'project' ? bot.path : dirname(entry),
      compareCwd: baseline?.kind === 'project' ? baseline.path : compare && dirname(compare),
      label: versions.candidate,
      compareLabel: versions.baseline,
      signal: controller.signal,
      progress: (completed, total) => {
        this.progress = { completed, total };
        this.publish();
      },
    });
    return { ok: true, file: join(path, 'report.json'), report: { ...report, versions } };
  }

  private async prepare(bot: LocalBot) {
    let entry = bot.kind === 'example' ? join(this.exampleDirectory, bot.id + '.cjs') : bot.path;
    if (bot.kind === 'project') {
      await this.npm(bot, 'build');
      entry = await projectEntry(bot.path);
      this.setWork(bot.id, { phase: 'ready', entry: relative(bot.path, entry) });
    }
    if (!(await isFile(entry))) throw new Error('入口文件已移动或删除。请重新导入 Bot。');
    return entry;
  }

  private async start(bot: LocalBot, generation: number, recordPath?: string) {
    if (this.activeId === bot.id) this.pause();
    const entry = await this.prepare(bot);
    if (this.closed || generation !== this.stoppedGeneration) {
      this.setWork(bot.id, { phase: 'ready', message: '操作已取消。' });
      return;
    }
    this.recorder.close();
    if (recordPath) this.recorder.start(recordPath);
    this.activeId = bot.id;
    this.entry = entry;
    this.activate({ entry, name: bot.name, cwd: bot.kind === 'project' ? bot.path : dirname(entry) });
    this.setWork(bot.id, {
      phase: 'ready',
      message: undefined,
      entry: bot.kind === 'project' ? relative(bot.path, entry) : undefined,
    });
    this.watchActive();
  }

  private async npm(bot: LocalBot, task: 'build' | 'install') {
    if (task === 'build') {
      await describeProject(bot.path);
      if (!(await versions(bot.path, this.kit)).compatible) throw new Error('项目 API 与宿主不兼容，请检查版本。');
    }
    this.setWork(bot.id, { phase: task === 'build' ? 'building' : 'installing', lines: [], message: undefined });
    const { child, result } = runNpm(bot.path, task, line =>
      this.setWork(bot.id, {
        lines: [...(this.work[bot.id]?.lines ?? []), line].slice(-120),
      }),
    );
    this.child = child;
    try {
      await result;
    } finally {
      this.child = undefined;
    }
  }

  private setWork(id: string, update: Partial<BotWork>) {
    this.work = { ...this.work, [id]: { phase: 'ready', lines: [], ...this.work[id], ...update } };
    this.publish();
  }

  private watchActive() {
    this.unwatch();
    if (this.queuedReloadId !== this.activeId) this.queuedReloadId = undefined;
    const bot = this.items.find(item => item.id === this.activeId);
    if (!bot?.autoReload || !this.entry || this.closed) return;
    const root = bot.kind === 'project' ? bot.path : dirname(bot.path);
    const output = relative(root, this.entry);
    const buildDirectory = dirname(output);
    try {
      this.watching = watch(root, { recursive: bot.kind === 'project' }, (_event, file) => {
        if (!file) return;
        if (bot.kind === 'script' && file !== output) return;
        if (
          bot.kind === 'project' &&
          (file === output ||
            (buildDirectory !== '.' && file.startsWith(buildDirectory + sep)) ||
            file.split(sep).some(part => part === 'node_modules' || part === '.git' || part === 'dist') ||
            !/\.(?:[cm]?[jt]sx?|json)$/i.test(file))
        )
          return;
        if (this.busy) this.queuedReloadId = bot.id;
        else this.scheduleReload(bot.id);
      });
      this.watching.on('error', () => {
        this.unwatch();
        this.setWork(bot.id, { phase: 'error', message: '无法监视文件，仍可手动重新加载。' });
      });
    } catch {
      this.setWork(bot.id, { phase: 'error', message: '无法监视文件，仍可手动重新加载。' });
    }
  }

  private scheduleReload(id: string) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.closed || this.activeId !== id || !this.watching) return;
      if (this.busy) this.queuedReloadId = id;
      else void this.run({ type: 'reload', id });
    }, 500);
  }

  private unwatch() {
    this.watching?.close();
    this.watching = undefined;
    clearTimeout(this.timer);
  }

  private stop() {
    this.recorder.close();
    this.stoppedGeneration++;
    this.queuedReloadId = undefined;
    if (this.child) stopBuild(this.child);
    this.unwatch();
    this.activeId = null;
    this.entry = undefined;
    this.activate();
    this.publish();
  }

  close() {
    this.closed = true;
    this.batch?.abort(new Error('桌面端已关闭。'));
    this.recorder.close();
    this.unwatch();
    if (this.child) stopBuild(this.child);
  }
}

function validSavedBot(value: unknown): value is LocalBot {
  if (!value || typeof value !== 'object') return false;
  const bot = value as Partial<LocalBot>;
  return (
    typeof bot.id === 'string' &&
    !examples.some(example => example.id === bot.id) &&
    typeof bot.name === 'string' &&
    typeof bot.path === 'string' &&
    isAbsolute(bot.path) &&
    (bot.kind === 'project' || bot.kind === 'script') &&
    typeof bot.autoReload === 'boolean' &&
    (bot.versionLabel === undefined || (typeof bot.versionLabel === 'string' && bot.versionLabel.length <= 60)) &&
    (bot.entry === undefined || typeof bot.entry === 'string')
  );
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
