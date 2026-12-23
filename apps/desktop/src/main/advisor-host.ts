import { Worker } from 'node:worker_threads';
import { join } from 'node:path';
import { LlmError } from '../../../../framework/llm/src';
import { PROMPT_VERSION } from '../../../../framework/advisor/src/engine';
import { RULES_VERSION } from '../../../../framework/advisor/src/facts';
import type { Budget } from '../../../../framework/advisor/src/session';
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
  private confirmQuestion?: (accepted: boolean) => void;
  private records: object[] = [];

  constructor(
    private readonly profiles: AdvisorProfiles,
    private readonly publish: (state: AdvisorState) => void,
    private readonly workerFile = join(__dirname, 'advisor-worker.cjs'),
  ) {}

  async load() {
    this.close();
    this.error = undefined;
    try {
      const id = await this.profiles.load();
      if (id !== 'off') {
        try {
          this.profiles.resolve(id);
        } catch {
          this.error = '无法恢复上次的模型，请编辑配置并重新填写密钥。';
          return;
        }
      }
      this.active = id;
    } catch {
      this.error = '无法读取参谋配置，请检查本机的 advisor.json。';
    }
  }

  get state(): AdvisorState {
    return {
      profiles: this.profiles.list,
      active: this.active,
      view: this.view,
      canExport: !!this.records.length,
      error: this.error,
    };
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
    this.confirmQuestion?.(false);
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
    worker.on('message', (view: AdvisorView | null | { accepted: boolean }) => {
      if (worker !== this.worker) return;
      if (view && 'accepted' in view) {
        this.confirmQuestion?.(view.accepted);
        return;
      }
      if (view && view.matchId !== this.matchId) return;
      if (!view) this.records = [];
      if (view?.analyzed && view.analyzed.sequence !== this.view?.analyzed?.sequence) {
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
      if (!this.worker) this.start(frame.matchId, this.profiles.resolve(this.active));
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
      if (request.type === 'analyze' || request.type === 'ask') {
        if (!this.view || request.matchId !== this.matchId || this.view.analyzing) {
          return { ok: false, reason: '请等待当前对局的有效快照。' };
        }
        if (this.view.error === 'budget') return { ok: false, reason: '本局模型用量已达上限。' };
        if (Date.now() - (this.view.budget.lastRequest ?? 0) < 10000) {
          return { ok: false, reason: '两次分析需间隔 10 秒。' };
        }
        if (request.type === 'ask') {
          if (request.profileId !== this.active) return { ok: false, reason: '模型已切换，请重新提问。' };
          const { id, question } = request;
          if (
            typeof id !== 'string' ||
            !/^[a-f0-9-]{36}$/.test(id) ||
            this.view.replies.some(reply => reply.id === id) ||
            typeof question !== 'string' ||
            question.length > 500 ||
            !question.trim()
          )
            return { ok: false, reason: '请输入 1 至 500 字的问题。' };
          // A scheduled analysis can take the slot between the last view and this message.
          // Wait only for admission, so a rejected submission keeps the player's draft.
          const accepted = await new Promise<boolean>(resolve => {
            this.confirmQuestion = resolve;
            this.post({ type: 'request', question: { id, text: question.trim() } });
          });
          if (!accepted) return { ok: false, reason: '战局已变化或模型正忙，请稍后重新提问。' };
        } else this.post({ type: 'request' });
      } else if (request.type === 'remove') {
        await this.profiles.remove(request.id);
        if (request.id === this.active) this.close();
        this.error = undefined;
      } else if (request.type === 'select' && request.id === 'off') {
        // A stale or read-only config must never prevent the player from stopping paid requests.
        this.close();
        this.error = undefined;
        try {
          await this.profiles.select(request.id);
        } catch {
          this.publish(this.state);
          return { ok: false, reason: '本次已停止模型调用，但未能保存选择。请检查参谋配置或其他窗口的修改。' };
        }
      } else if (request.type === 'save' || request.type === 'select') {
        const id =
          request.type === 'save'
            ? await this.profiles.save(request.id, request.config, request.key)
            : await this.profiles.select(request.id);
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
            : '请检查模型和接口地址。'
          : '无法使用此配置，请检查本机安全存储或重新填写密钥。';
      return { ok: false, reason };
    } finally {
      this.confirmQuestion = undefined;
      this.busy = false;
    }
  }
}
