import { Worker } from 'node:worker_threads';
import { join } from 'node:path';
import { LlmError } from '../../../../packages/llm/src';
import { PROMPT_VERSION } from '../../../../packages/advisor/src/engine';
import { RULES_VERSION } from '../../../../packages/advisor/src/facts';
import type { Budget } from '../../../../packages/advisor/src/session';
import type { Frame } from '@runtime/core/contracts';
import type { AdvisorProfiles } from './advisor-profiles';
import type { AdvisorMessage, AdvisorStart } from './advisor-worker';
import type { AdvisorReply, AdvisorRequest, AdvisorState, AdvisorView } from '../advisor-api';

export class AdvisorHost {
  private active = 'off';
  private worker?: Worker;
  private matchId?: string;
  private budget?: Budget;
  private view: AdvisorView | null = null;
  private error?: string;
  private busy = false;
  private records: object[] = [];

  constructor(
    private readonly profiles: AdvisorProfiles,
    private readonly publish: (state: AdvisorState) => void,
    private readonly workerFile = join(__dirname, 'advisor-worker.cjs'),
  ) {}

  async load(verifyImportedKeys = false) {
    try {
      await this.profiles.load();
    } catch {
      this.error = '无法读取参谋配置，请检查本机的 advisor.json。';
      return;
    }
    if (!verifyImportedKeys) return;
    // An old Electron profile can use a different OS key. Never activate a model
    // or replace an unreadable credential during migration.
    for (const profile of this.profiles.list) {
      if (!profile.hasKey) continue;
      try {
        this.profiles.resolve(profile.id);
      } catch {
        this.error = '无法读取模型密钥，请在战局参谋中重新填写。';
        break;
      }
    }
  }

  get state(): AdvisorState {
    return { profiles: this.profiles.list, active: this.active, view: this.view, error: this.error };
  }

  report(matchId: string) {
    if (!this.view || this.view.matchId !== matchId || !this.records.length) return;
    return JSON.stringify(
      { promptVersion: PROMPT_VERSION, rulesVersion: RULES_VERSION, matchId, records: this.records },
      null,
      2,
    );
  }

  private post(message: AdvisorMessage) {
    try {
      this.worker?.postMessage(message);
    } catch {
      this.fail();
    }
  }

  private fail() {
    this.close();
    this.error = '参谋分析已停止，请重新启用。';
    this.publish(this.state);
  }

  private stop() {
    const worker = this.worker;
    this.worker = this.matchId = undefined;
    this.view = null;
    this.records = [];
    void worker?.terminate().catch(() => {});
  }

  close() {
    this.stop();
    this.active = 'off';
  }

  private start(matchId: string, data: AdvisorStart) {
    const worker = (this.worker = new Worker(this.workerFile, {
      workerData: { ...data, budget: this.budget },
      env: {},
      resourceLimits: { maxOldGenerationSizeMb: 128 },
    }));
    this.matchId = matchId;
    worker.on('message', (view: AdvisorView | null) => {
      if (worker !== this.worker || (view && view.matchId !== this.matchId)) return;
      if (!view) this.records = [];
      if (view?.analyzed && view.analyzed.sequence !== this.view?.analyzed?.sequence && data.config) {
        const { model, protocol, output } = data.config;
        this.records.push({ ...view.analyzed, model, protocol, output, recommendations: view.recommendations });
      }
      if (view) this.budget = view.budget;
      this.view = view;
      this.publish(this.state);
    });
    const failed = () => {
      if (worker === this.worker) this.fail();
    };
    worker.on('error', failed);
    worker.on('exit', failed);
  }

  receive(frame: Frame) {
    if (this.active === 'off') return;
    if (this.worker && (!frame.world || frame.matchId !== this.matchId)) {
      this.stop();
      this.publish(this.state);
    }
    if (!frame.world) return;
    try {
      if (!this.worker) this.start(frame.matchId, this.active === 'local' ? {} : this.profiles.resolve(this.active));
      // Avoid cloning large static maps into the analysis worker on each poll.
      const world = { ...frame.world, terrain: undefined, navigationGrid: undefined };
      this.post({ type: 'frame', frame: { ...frame, world } });
    } catch {
      this.fail();
    }
  }

  async request(request: AdvisorRequest): Promise<AdvisorReply> {
    if (this.busy) return { ok: false, reason: '请等待当前操作完成。' };
    this.busy = true;
    try {
      if (request.type === 'analyze') {
        if (!this.view || request.matchId !== this.matchId || this.active === 'local' || this.view.analyzing) {
          return { ok: false, reason: '请等待当前对局的有效快照。' };
        }
        if (Date.now() - (this.view.budget.lastRequest ?? 0) < 10000) {
          return { ok: false, reason: '两次分析需间隔 10 秒。' };
        }
        this.post({ type: 'request' });
      } else if (request.type === 'remove') {
        await this.profiles.remove(request.id);
        if (request.id === this.active) this.close();
      } else if (request.type === 'save' || request.type === 'select') {
        const id =
          request.type === 'save' ? await this.profiles.save(request.id, request.config, request.key) : request.id;
        if (id !== 'off' && id !== 'local') this.profiles.resolve(id);
        this.stop();
        this.active = id;
        this.error = undefined;
      } else throw Error();
      this.publish(this.state);
      return { ok: true, state: this.state };
    } catch (error) {
      const reason =
        error instanceof LlmError
          ? error.code === 'auth'
            ? '请填写有效的 API 密钥。'
            : '请检查模型、完整接口地址和输出格式。'
          : '无法使用此配置，请检查本机安全存储或重新填写密钥。';
      return { ok: false, reason };
    } finally {
      this.busy = false;
    }
  }
}
