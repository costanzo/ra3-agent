import { randomUUID } from 'node:crypto';
import { ConfigFile } from '../config-file';
import {
  scriptLimits,
  type ScriptActivationResult,
  type ScriptDraft,
  type ScriptLibrarySnapshot,
  type ScriptSaveResult,
  type ScriptValidation,
  type ScriptVersion,
} from '../../strategy-script';
import type { PreparedScript } from '@runtime/core/managers/reinforcement-script-manager';
import type { CompiledDraft } from './compiler';
import { isRecord, type RuleProgram } from './program';
import { ScriptWorker } from './worker-client';

const EDIT_TIMEOUT = 3500;
const LIVE_TIMEOUT = 120;

function isString(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max;
}

export function isScriptDraft(value: unknown): value is ScriptDraft {
  return (
    isRecord(value) &&
    isString(value.name, scriptLimits.name) &&
    isString(value.source, scriptLimits.source) &&
    isString(value.tests, scriptLimits.tests)
  );
}

function isVersion(value: unknown): value is ScriptVersion {
  return (
    isScriptDraft(value) &&
    'id' in value &&
    typeof value.id === 'string' &&
    'apiVersion' in value &&
    value.apiVersion === 1 &&
    'revision' in value &&
    typeof value.revision === 'number' &&
    Number.isSafeInteger(value.revision) &&
    value.revision > 0 &&
    'savedAt' in value &&
    typeof value.savedAt === 'number' &&
    Number.isFinite(value.savedAt)
  );
}

export function scriptError(reason: string): ScriptValidation {
  return { ok: false, diagnostics: [{ message: reason }], tests: [] };
}

function sameDraft(left: ScriptDraft, right: ScriptDraft) {
  return left.name === right.name && left.source === right.source && left.tests === right.tests;
}

export class ScriptLibrary {
  private readonly file: ConfigFile;
  private data: Omit<ScriptLibrarySnapshot, 'presetError'> = { versions: [], presetId: null };
  private readError?: Error;
  private mutations: Promise<void> = Promise.resolve();
  private readonly programs = new Map<string, RuleProgram>();
  private readonly editing: ScriptWorker;
  private readonly live: ScriptWorker;
  private preset: PreparedScript | null = null;
  private presetError?: string;

  constructor(path: string, workerPath: string) {
    this.file = new ConfigFile(path);
    this.editing = new ScriptWorker(workerPath);
    this.live = new ScriptWorker(workerPath);
  }

  private static parse(text: string) {
    const data: unknown = JSON.parse(text);
    if (
      !isRecord(data) ||
      data.format !== 1 ||
      !Array.isArray(data.versions) ||
      !data.versions.every(isVersion) ||
      new Set(data.versions.map(version => version.id)).size !== data.versions.length ||
      !(
        data.presetId === null ||
        (typeof data.presetId === 'string' && data.versions.some(version => version.id === data.presetId))
      )
    ) {
      throw new Error('Invalid strategy script library');
    }
    return { versions: data.versions, presetId: data.presetId };
  }

  async initialize(): Promise<void> {
    try {
      const text = await this.file.read();
      if (text !== undefined) this.data = ScriptLibrary.parse(text);
    } catch {
      this.readError = new Error('无法读取策略脚本库');
    }
    if (this.data.presetId) {
      try {
        this.preset = await this.prepare(this.data.presetId);
      } catch (error) {
        this.presetError = error instanceof Error ? error.message : '脚本加载失败';
      }
    }
  }

  snapshot(): ScriptLibrarySnapshot {
    if (this.readError) throw this.readError;
    return { ...this.data, presetError: this.presetError };
  }

  async compile(draft: ScriptDraft): Promise<CompiledDraft> {
    try {
      return await this.editing.run('validate', draft, EDIT_TIMEOUT);
    } catch (error) {
      return { validation: scriptError(error instanceof Error ? error.message : '脚本验证失败') };
    }
  }

  async save(draft: ScriptDraft): Promise<ScriptSaveResult> {
    const { validation, program } = await this.compile(draft);
    if (!program) return { ok: false, validation };
    const normalized = { name: draft.name.trim(), source: draft.source, tests: draft.tests };
    return this.mutate(async () => {
      const library = this.snapshot();
      const old = library.versions.find(version => sameDraft(version, normalized));
      if (old) return { ok: true, version: old, library };
      const latest = library.versions.find(version => version.name === normalized.name);
      const version: ScriptVersion = {
        ...normalized,
        id: randomUUID(),
        apiVersion: 1,
        revision: (latest?.revision ?? 0) + 1,
        savedAt: Date.now(),
      };
      await this.write({ presetId: library.presetId, versions: [version, ...library.versions] });
      this.programs.set(version.id, program);
      return { ok: true, version, library: this.snapshot() };
    });
  }

  async prepare(id: string): Promise<PreparedScript> {
    const version = this.snapshot().versions.find(version => version.id === id);
    if (!version) throw new Error('找不到该脚本版本');
    let program = this.programs.get(id);
    if (!program) {
      const result = await this.compile(version);
      if (!result.program) throw new Error(result.validation.diagnostics[0]?.message ?? '保存的脚本未通过验证');
      program = result.program;
      this.programs.set(id, program);
    }
    this.live.warm();
    const validated = program;
    const { name, revision } = version;
    return {
      ref: { id, name, revision },
      evaluate: input => this.live.run('evaluate', { program: validated, input }, LIVE_TIMEOUT),
      preview: input => this.editing.run('evaluate', { program: validated, input }, EDIT_TIMEOUT),
    };
  }

  evaluateDraft(program: RuleProgram, input: Parameters<PreparedScript['evaluate']>[0]) {
    return this.editing.run('evaluate', { program, input }, EDIT_TIMEOUT);
  }

  defaultScript(): PreparedScript | null {
    return this.preset;
  }

  async setPreset(id: string | null): Promise<ScriptActivationResult> {
    const prepared = id === null ? null : await this.prepare(id);
    return this.mutate(async () => {
      await this.write({ versions: this.snapshot().versions, presetId: id });
      this.preset = prepared;
      this.presetError = undefined;
      return { ok: true };
    });
  }

  close() {
    this.live.close();
    this.editing.close();
  }

  private mutate<T>(run: () => Promise<T>): Promise<T> {
    const result = this.mutations.then(run);
    this.mutations = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  private async write(data: Omit<ScriptLibrarySnapshot, 'presetError'>) {
    await this.file.write(JSON.stringify({ format: 1, ...data }));
    this.data = data;
  }
}
