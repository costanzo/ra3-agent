import { tr } from '../i18n';
import { benchmark } from '@runtime/bot/benchmark';
import type { BenchmarkProgress, BenchmarkPreset } from '../bot-api';
import { createBot, listExamples } from '../../../../framework/scripts/bot-kit.mjs';
import { readScriptMetadata } from '../../../../framework/scripts/bot-metadata.mjs';
import { apiVersion } from '../../../../framework/sdk/src';
import { botLabel } from '../bot-label';
import { openCode, upgrade, versions } from './bot-versions';
import { MatchRecorder, review } from './bot-recording';
import { BenchmarkDraft } from './benchmark-report';
import { randomUUID } from 'node:crypto';
import { watch, type FSWatcher } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { BotLibrary, BotReply, BotRequest, BotWork, LocalBot } from '../bot-api';
import { ConfigFile } from './config-file';
import { describeProject, isBotScript, isFile, projectEntry, runNpm, stopBuild } from './bot-project';

const ok = { ok: true } as const;
const failed = (reason: string) => ({ ok: false, reason }) as const;
const exampleBots = (examples: readonly string[]): LocalBot[] =>
  examples.map(id => ({ id, name: id, kind: 'example', path: '', autoReload: false }));

function checkApi(declared: number) {
  if (declared !== apiVersion) throw new Error(tr('native.incompatibleBotApiCheckTheVersion'));
}

export class LocalBotLibrary {
  private readonly file: ConfigFile;
  private items: LocalBot[];
  private readonly templates: string[];
  private readonly examples: string[];
  private selectedId: string;
  private activeId: string | null = null;
  private autoControl?: BotLibrary['autoControl'];
  private entry?: string;
  private work: BotLibrary['work'] = {};
  private busy = false;
  private closed = false;
  private watching?: FSWatcher;
  private timer?: ReturnType<typeof setTimeout>;
  private queuedReloadId?: string;
  private operation?: { type: BotRequest['type']; controller: AbortController };
  readonly recorder = new MatchRecorder(() => this.publish());
  private readonly kit = join(__dirname, '../kit');
  private readonly templateNames: Record<string, string>;
  offline = false;
  private progress?: BenchmarkProgress;
  private draft?: BenchmarkDraft;
  private benchmarkTask?: Promise<BotReply>;

  constructor(
    path: string,
    private readonly exampleDirectory: string,
    private readonly activate: (bot?: { entry: string; name: string; cwd: string }) => void,
    private readonly pause: () => void,
    private readonly change: (value: BotLibrary) => void,
    private readonly enterOffline: () => void = pause,
  ) {
    this.file = new ConfigFile(path);
    const { templates, builtins } = listExamples(this.kit);
    if (!builtins.length) throw new Error(tr('native.missingBuiltInBot'));
    this.templates = Object.keys(templates);
    this.templateNames = Object.fromEntries(this.templates.map(id => [id, templates[id].name]));
    this.examples = builtins;
    this.items = exampleBots(builtins);
    this.selectedId = builtins[0];
  }

  get state(): BotLibrary {
    return {
      templates: this.templates,
      templateNames: this.templateNames,
      benchmark: this.progress,
      nativeAvailable: process.platform === 'win32',
      recording: this.recorder.current,
      lastRecording: this.recorder.last,
      recordingError: this.recorder.error,
      items: this.items,
      selectedId: this.selectedId,
      activeId: this.activeId,
      autoControl: this.autoControl,
      work: this.work,
      busy: this.busy,
    };
  }

  async load(commandLineEntry?: string) {
    const builtins = this.examples;
    const saved = await this.file.read(text => parseLibrary(text, builtins));
    this.items = saved?.items ?? exampleBots(builtins);
    this.selectedId = saved?.selectedId ?? builtins[0];
    this.items = await Promise.all(this.items.map(item => this.refresh(item)));
    if (commandLineEntry) {
      const bot = await this.add('script', commandLineEntry);
      if (!bot.ok) throw new Error(bot.reason);
      const started = await this.run({ type: 'reload', id: this.selectedId });
      if (!started.ok) throw new Error(started.reason);
    }
  }

  private async refresh(item: LocalBot): Promise<LocalBot> {
    // The running version only changes on reload, even if a new build is already on disk.
    if (item.id === this.activeId) return item;
    try {
      return (await this.inspect(item)).bot;
    } catch {
      // Keep missing or temporarily broken files selectable for removal.
      return { ...item, metadata: undefined };
    }
  }

  private async inspect(bot: LocalBot, forRun = false) {
    if (bot.kind === 'project') {
      const project = await describeProject(bot.path);
      const entry = forRun ? await projectEntry(bot.path, project) : project.entry;
      return {
        bot: {
          ...bot,
          name: project.name,
          metadata: project.metadata,
          entry: relative(bot.path, entry),
        },
        entry,
        declared: project.declared,
      };
    }
    const entry = bot.kind === 'example' ? join(this.exampleDirectory, bot.id + '.cjs') : bot.path;
    if (!isBotScript(entry) || !(await isFile(entry))) {
      throw new Error(forRun ? tr('native.entryFileMovedOrDeletedImport') : tr('native.chooseACompiledJsCjsOr'));
    }
    const metadata = await readScriptMetadata(entry);
    return {
      bot: { ...bot, name: metadata.name, metadata },
      entry,
      declared: metadata.apiVersion,
    };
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

  private async save(items: LocalBot[], selectedId = this.selectedId) {
    const saved = items.filter(item => item.kind !== 'example').map(({ metadata, ...item }) => item);
    const contents = JSON.stringify({ items: saved, selectedId }, null, 2);
    await this.file.write(contents);
    this.items = items;
    if (this.selectedId !== selectedId) await this.discardBenchmark();
    this.selectedId = selectedId;
  }

  async add(kind: 'project' | 'script', path: string): Promise<BotReply> {
    if (this.busy || this.closed) return failed(tr('native.anOperationIsInProgress'));
    this.busy = true;
    this.publish();
    try {
      path = await realpath(path);
      const existing = this.items.find(item => item.kind === kind && item.path === path);
      const { bot } = await this.inspect(
        existing ?? { id: randomUUID(), name: basename(path), path, kind, autoReload: false },
      );
      const items = existing ? this.items.map(item => (item === existing ? bot : item)) : [...this.items, bot];
      await this.save(items, bot.id);
      return ok;
    } catch (error) {
      return failed(errorMessage(error));
    } finally {
      this.finishOperation();
    }
  }

  async create(path: string, template: string) {
    if (this.closed || this.busy) return failed(tr('native.anOperationIsInProgress'));
    this.file.assertWritable();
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
    request: Exclude<BotRequest, { type: 'import' | 'switch-mode' | 'create' | 'view-recording' | 'delete-history' }>,
    path?: string,
  ): Promise<BotReply> {
    if (request.type === 'cancel-benchmark') {
      if (this.operation?.type === 'benchmark') this.operation.controller.abort();
      return ok;
    }
    if (request.type === 'open-benchmark') return failed(tr('native.chooseAReportFirst'));
    if (request.type === 'finish-record') {
      if (this.recorder.current?.file !== request.file) return failed(tr('native.recordingEnded'));
      this.recorder.close();
      if (this.recorder.error) return failed(this.recorder.error);
      return this.recorder.last?.file === request.file ? ok : failed(tr('native.noDecisionsReceivedNoRecordingWas'));
    }
    if (request.type === 'stop' && !this.closed) {
      this.stop();
      return ok;
    }
    if (this.busy || this.closed || request.type === 'stop') return failed(tr('native.anOperationIsInProgress'));
    if (request.type === 'save-benchmark') {
      if (!path || this.draft?.id !== request.reportId) return failed(tr('native.thisReportIsNoLongerAvailable'));
      this.busy = true;
      this.publish();
      try {
        this.benchmarkTask = this.saveBenchmark(this.draft, path);
        return await this.benchmarkTask;
      } finally {
        this.benchmarkTask = undefined;
        this.finishOperation();
      }
    }
    const bot = this.items.find(item => item.id === request.id);
    if (!bot) return failed(tr('native.botNotFound'));
    if (request.type === 'record') {
      if (!path || bot.id !== this.activeId || this.recorder.current)
        return failed(tr('native.botOrRecordingStatusChanged'));
      this.recorder.start(path, request.matchId, bot.id);
      return ok;
    }

    const controller = new AbortController();
    const { signal } = controller;
    this.operation = { type: request.type, controller };
    this.busy = true;
    this.publish();
    try {
      switch (request.type) {
        case 'benchmark':
          this.benchmarkTask = this.runBenchmark(bot, request.preset, signal, request.baseline);
          return await this.benchmarkTask;
        case 'label-version': {
          if (bot.kind === 'example') return failed(tr('native.builtInBotsDoNotNeed'));
          const label = request.label.trim();
          await this.save(
            this.items.map(item => (item.id === bot.id ? { ...item, versionLabel: label || undefined } : item)),
          );
          return ok;
        }
        case 'versions':
        case 'upgrade':
        case 'edit':
          if (bot.kind !== 'project') return failed(tr('native.chooseAProject'));
          if (request.type === 'edit') {
            await openCode(bot.path);
            return ok;
          }
          if (request.type === 'upgrade') {
            if (bot.id === this.activeId) return failed(tr('native.stopThisProjectFirst'));
            await upgrade(bot.path, this.kit, () => this.npm(bot, 'install', signal));
            this.setWork(bot.id, {
              phase: 'ready',
              message: tr('native.dependenciesUpdatedRebuildTheProject'),
              entry: undefined,
            });
          }
          return { ok: true, versions: await versions(bot.path, this.kit) };
        case 'simulate': {
          if (!path || this.activeId) return failed(tr('native.stopTheCurrentBotFirst'));
          this.offline = true;
          this.enterOffline();
          const { entry } = await this.prepare(bot, signal);
          return await review(entry, path, bot.kind === 'project' ? bot.path : dirname(entry), true);
        }
        case 'select': {
          const current = await this.refresh(bot);
          await this.save(
            this.items.map(item => (item === bot ? current : item)),
            bot.id,
          );
          break;
        }
        case 'remove':
          if (bot.kind === 'example') return failed(tr('native.builtInBotsAreReadyTo'));
          await this.save(
            this.items.filter(item => item.id !== bot.id),
            this.selectedId === bot.id ? this.examples[0] : this.selectedId,
          );
          if (bot.id === this.activeId) this.stop();
          this.work = Object.fromEntries(Object.entries(this.work).filter(([id]) => id !== bot.id));
          break;
        case 'watch':
          if (bot.kind === 'example') return failed(tr('native.builtInBotsDoNotNeedLabel'));
          await this.save(
            this.items.map(item => (item.id === bot.id ? { ...item, autoReload: request.enabled } : item)),
          );
          this.watchActive();
          break;
        case 'install':
          if (bot.id === this.activeId) return failed(tr('native.stopThisProjectFirst'));
          if (bot.kind !== 'project') return failed(tr('native.importAProjectFirst'));
          await this.npm(bot, 'install', signal);
          this.setWork(bot.id, { phase: 'ready', message: tr('native.dependenciesInstalled') });
          break;
        case 'prepare':
          await this.start(bot, signal, request, path);
          break;
        case 'reload':
          await this.start(bot, signal);
          break;
      }
      return ok;
    } catch (error) {
      if (signal.aborted && request.type === 'benchmark') return ok;
      if (signal.aborted && isActivation(request.type)) {
        this.setWork(bot.id, { phase: 'ready', message: tr('native.operationCanceled') });
        return ok;
      }
      const message = errorMessage(error);
      if (request.type === 'simulate' && this.work[bot.id]?.phase !== 'building') return failed(message);
      this.setWork(bot.id, { phase: 'error', message });
      return failed(message);
    } finally {
      this.offline = false;
      this.progress = undefined;
      this.benchmarkTask = undefined;
      this.operation = undefined;
      this.finishOperation();
    }
  }

  async discardBenchmark() {
    const draft = this.draft;
    this.draft = undefined;
    await draft?.dispose();
  }

  private async saveBenchmark(draft: BenchmarkDraft, parent: string): Promise<BotReply> {
    try {
      const file = await draft.save(parent);
      await this.discardBenchmark();
      return { ok: true, file };
    } catch (error) {
      return failed(tr('native.couldNotSaveTheReportChoose') + errorMessage(error));
    }
  }

  private async runBenchmark(
    bot: LocalBot,
    preset: BenchmarkPreset,
    signal: AbortSignal,
    baselineId?: string,
  ): Promise<BotReply> {
    if (this.activeId) return failed(tr('native.stopTheCurrentBotFirst'));
    const baseline = this.items.find(item => item.id === baselineId);
    if (baselineId && (!baseline || baseline === bot))
      return failed(tr('native.chooseAnotherStrategyVersionToCompare'));
    this.offline = true;
    this.enterOffline();
    this.progress = { completed: 0, total: 0 };
    this.publish();
    const { entry, bot: candidate } = await this.prepare(bot, signal);
    const compare = baseline && (await this.prepare(baseline, signal));
    const versions = { candidate: botLabel(candidate), baseline: compare && botLabel(compare.bot) };
    const draft = await BenchmarkDraft.create(preset);
    try {
      const { report } = await benchmark(
        entry,
        join(__dirname, '../benchmarks', preset + '.json'),
        draft.directory,
        compare?.entry,
        {
          cwd: bot.kind === 'project' ? bot.path : dirname(entry),
          compareCwd: baseline?.kind === 'project' ? baseline.path : compare && dirname(compare.entry),
          label: versions.candidate,
          compareLabel: versions.baseline,
          signal,
          progress: (completed, total) => {
            this.progress = { completed, total };
            this.publish();
          },
        },
      );
      if (this.closed) return ok;
      await this.discardBenchmark();
      this.draft = draft;
      return { ok: true, reportId: draft.id, report: { ...report, versions } };
    } finally {
      if (this.draft !== draft) await draft.dispose();
    }
  }

  private async prepare(bot: LocalBot, signal: AbortSignal) {
    if (bot.kind === 'project') await this.npm(bot, 'build', signal);
    const { bot: current, entry, declared } = await this.inspect(bot, true);
    signal.throwIfAborted();
    checkApi(declared);
    this.items = this.items.map(item => (item === bot ? current : item));
    if (bot.kind === 'project') this.setWork(bot.id, { phase: 'ready', entry: current.entry });
    return { entry, bot: current };
  }

  private async start(
    bot: LocalBot,
    signal: AbortSignal,
    setup?: Extract<BotRequest, { type: 'prepare' }>,
    recordings?: string,
  ) {
    if (this.activeId === bot.id) this.pause();
    const { entry, bot: current } = await this.prepare(bot, signal);
    signal.throwIfAborted();
    this.recorder.reset(
      setup?.autoRecord && recordings ? { directory: recordings, botId: bot.id, mode: setup.mode } : undefined,
    );
    this.activeId = bot.id;
    this.autoControl = setup?.autoControl ? setup.mode : undefined;
    this.entry = entry;
    this.activate({ entry, name: botLabel(current), cwd: bot.kind === 'project' ? bot.path : dirname(entry) });
    this.setWork(bot.id, {
      phase: 'ready',
      message: undefined,
      entry: bot.kind === 'project' ? relative(bot.path, entry) : undefined,
    });
    this.watchActive();
  }

  private async npm(bot: LocalBot, task: 'build' | 'install', signal: AbortSignal) {
    if (task === 'build') {
      const { declared } = await describeProject(bot.path);
      checkApi(declared);
    }
    signal.throwIfAborted();
    this.setWork(bot.id, { phase: task === 'build' ? 'building' : 'installing', lines: [], message: undefined });
    const { child, result } = runNpm(bot.path, task, line =>
      this.setWork(bot.id, {
        lines: [...(this.work[bot.id]?.lines ?? []), line].slice(-120),
      }),
    );
    const stop = () => stopBuild(child);
    signal.addEventListener('abort', stop, { once: true });
    try {
      await result;
    } finally {
      signal.removeEventListener('abort', stop);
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
        this.setWork(bot.id, { phase: 'error', message: tr('native.couldNotWatchTheFileYou') });
      });
    } catch {
      this.setWork(bot.id, { phase: 'error', message: tr('native.couldNotWatchTheFileYou') });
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
    this.recorder.reset();
    if (this.operation && isActivation(this.operation.type)) this.operation.controller.abort();
    this.queuedReloadId = undefined;
    this.unwatch();
    this.activeId = null;
    this.autoControl = undefined;
    this.entry = undefined;
    this.activate();
    this.publish();
  }

  async close() {
    this.closed = true;
    this.operation?.controller.abort();
    this.recorder.reset();
    this.unwatch();
    if (this.benchmarkTask) await Promise.allSettled([this.benchmarkTask]);
    await Promise.all([this.discardBenchmark(), this.recorder.whenIdle()]);
  }
}

function isActivation(type: BotRequest['type']) {
  return type === 'prepare' || type === 'reload';
}

function parseLibrary(text: string, examples: string[]) {
  const saved: { items?: unknown; selectedId?: unknown } = JSON.parse(text);
  if (!Array.isArray(saved?.items) || !saved.items.every(validSavedBot)) throw new Error('Invalid robot list');
  const items = [...exampleBots(examples), ...saved.items];
  const ids = new Set(items.map(item => item.id));
  if (ids.size !== items.length || typeof saved.selectedId !== 'string' || !ids.has(saved.selectedId)) {
    throw new Error('Invalid robot selection or duplicate ID');
  }
  return { items, selectedId: saved.selectedId };
}

function validSavedBot(value: unknown): value is LocalBot {
  if (!value || typeof value !== 'object') return false;
  const bot = value as Partial<LocalBot>;
  return (
    typeof bot.id === 'string' &&
    bot.id.length > 0 &&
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
