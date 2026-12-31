import type { Language } from '../i18n/languages';
import { tr } from '../i18n';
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
  private language: Language = 'zh-CN';

  setLanguage(language: Language) {
    if (this.language === language) return;
    this.language = language;
    this.post({ type: 'language', language });
  }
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
          this.error = tr('native.couldNotRestoreTheLastModel');
          return;
        }
      }
      this.active = id;
    } catch {
      this.error = tr('native.couldNotReadAdvisorSettingsCheck');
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
    this.error = tr('native.analysisStoppedEnableTheAdvisorAgain');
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
      workerData: { ...data, budget: this.budget, language: this.language },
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
      const world = { ...frame.world, terrain: undefined };
      this.post({ type: 'frame', frame: { ...frame, world } });
    } catch {
      this.fail();
    }
  }

  async request(request: AdvisorRequest): Promise<AdvisorReply> {
    if (this.busy) return { ok: false, reason: tr('native.waitForTheCurrentOperationTo') };
    this.busy = true;
    try {
      if (request.type === 'analyze' || request.type === 'ask') {
        if (!this.view || request.matchId !== this.matchId || this.view.analyzing) {
          return { ok: false, reason: tr('native.waitForAFreshSnapshotOf') };
        }
        if (this.view.error === 'budget') return { ok: false, reason: tr('common.budgetReached') };
        if (Date.now() - (this.view.budget.lastRequest ?? 0) < 10000) {
          return { ok: false, reason: tr('native.wait10SecondsBetweenRequests') };
        }
        if (request.type === 'ask') {
          if (request.profileId !== this.active) return { ok: false, reason: tr('native.theModelChangedAskAgain') };
          const { id, question } = request;
          if (
            typeof id !== 'string' ||
            !/^[a-f0-9-]{36}$/.test(id) ||
            this.view.replies.some(reply => reply.id === id) ||
            typeof question !== 'string' ||
            question.length > 500 ||
            !question.trim()
          )
            return { ok: false, reason: tr('native.enterAQuestionOf1To') };
          // A scheduled analysis can take the slot between the last view and this message.
          // Wait only for admission, so a rejected submission keeps the player's draft.
          const accepted = await new Promise<boolean>(resolve => {
            this.confirmQuestion = resolve;
            this.post({ type: 'request', question: { id, text: question.trim() } });
          });
          if (!accepted) return { ok: false, reason: tr('native.theMatchChangedOrTheModel') };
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
          return { ok: false, reason: tr('native.modelRequestsStoppedButYourPreference') };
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
            ? tr('native.enterAValidApiKey')
            : tr('native.checkTheModelAndEndpointUrl')
          : tr('native.checkSecureStorageOrReEnter');
      return { ok: false, reason };
    } finally {
      this.confirmQuestion = undefined;
      this.busy = false;
    }
  }
}
