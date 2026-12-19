import { setTimeout as delay } from 'node:timers/promises';
import { LlmError, type LlmClient, type LlmErrorCode } from '../../llm/src';
import { analyze, Cadence, MAX_OUTPUT, TIMEOUT } from './engine';
import { isCurrent, type BattleFacts } from './facts';

export type Advice = BattleFacts['alerts'][number] & { sources: string[] };
export interface Budget {
  matchId: string;
  requests: number;
  tokens: number;
  estimated: boolean;
  lastRequest?: number;
}
export interface AdvisorView {
  matchId: string;
  summary: string[];
  alerts: Advice[];
  recommendations: Advice[];
  analyzing: boolean;
  error?: LlmErrorCode | 'budget' | 'outdated';
  analyzed?: { sequence: number; capturedAt: number; elapsedMs: number };
  budget: Budget;
}

const MAX_REQUESTS = 40;
const MAX_TOKENS = 100000;
const TTL = 30000;

function withSources(facts: BattleFacts, entries: BattleFacts['alerts']): Advice[] {
  const sources = new Map(facts.evidence.map(e => [e.id, e.text]));
  return entries.map(item => ({ ...item, sources: item.evidence.map(id => sources.get(id)!).filter(Boolean) }));
}

export class AdvisorSession {
  private cadence = new Cadence();
  private current?: BattleFacts;
  private pending?: AbortController;
  private source?: BattleFacts;
  private summaryAt?: number;
  private view?: AdvisorView;
  private last = '';

  constructor(
    private readonly client: LlmClient | undefined,
    private readonly publish: (view: AdvisorView | null) => void,
    private budget?: Budget,
    private readonly now = Date.now,
  ) {}

  reset() {
    this.pending?.abort();
    this.summaryAt = undefined;
    this.current = this.view = this.source = this.pending = undefined;
    this.cadence.reset();
    this.last = '';
    this.publish(null);
  }

  private emit() {
    if (!this.view) return;
    const key = JSON.stringify(this.view);
    if (this.last !== key) {
      this.last = key;
      this.publish(this.view);
    }
  }

  private fresh() {
    return this.current && this.now() - this.current.capturedAt < 2500;
  }

  observe(facts: BattleFacts) {
    if (this.current && (facts.matchId !== this.current.matchId || facts.baseline)) this.reset();
    if (!this.budget || facts.matchId !== this.budget.matchId) {
      this.budget = { matchId: facts.matchId, requests: 0, tokens: 0, estimated: false };
    }
    this.current = facts;
    this.view ??= {
      matchId: facts.matchId,
      alerts: [],
      recommendations: [],
      summary: [],
      analyzing: false,
      budget: this.budget,
    };
    if (this.summaryAt === undefined || facts.capturedAt - this.summaryAt >= 1000) {
      this.view.summary = facts.evidence.map(row => row.text);
      this.summaryAt = facts.capturedAt;
    }
    this.view.alerts = withSources(facts, facts.alerts);
    const source = this.source;
    if (source) {
      const hadAdvice = this.view.recommendations.length > 0;
      this.view.recommendations = this.view.recommendations.filter(
        row => facts.capturedAt - source.capturedAt < TTL && isCurrent(source, facts, row.evidence),
      );
      if (facts.capturedAt - source.capturedAt >= TTL || (hadAdvice && !this.view.recommendations.length)) {
        this.view.analyzed = this.source = undefined;
      }
    }
    const last = this.budget.lastRequest;
    const ready = !this.pending && (last === undefined || this.now() - last >= 10000);
    if (this.client && this.cadence.update(facts, ready)) this.request();
    this.emit();
  }

  request() {
    const facts = this.current;
    if (!this.client || !facts || !this.view || !this.budget || this.pending || !this.fresh()) return;
    const last = this.budget.lastRequest;
    if (last !== undefined && this.now() - last < 10000) return;
    this.cadence.mark(facts);
    const controller = (this.pending = new AbortController());
    const view = this.view;
    view.analyzing = true;
    view.error = undefined;
    void this.run(this.client, controller, this.budget, view)
      .catch(err => {
        if (!controller.signal.aborted) view.error = err instanceof LlmError ? err.code : 'unavailable';
      })
      .finally(() => {
        if (controller !== this.pending) return;
        this.pending = undefined;
        view.analyzing = false;
        this.emit();
      });
  }

  private async run(client: LlmClient, controller: AbortController, budget: Budget, view: AdvisorView) {
    const start = this.now();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(TIMEOUT)]);
    for (let attempt = 0; attempt < 2; attempt++) {
      const facts = this.current;
      if (!facts || signal.aborted || !this.fresh()) return;
      // Reserve a conservative estimate when a provider omits usage or rejects a request.
      const reserve = Buffer.byteLength(JSON.stringify(facts.evidence)) + 1500 + MAX_OUTPUT;
      if (budget.requests >= MAX_REQUESTS || budget.tokens + reserve > MAX_TOKENS) {
        view.error = 'budget';
        return;
      }
      budget.requests++;
      budget.lastRequest = this.now();
      budget.tokens += reserve;
      this.emit();
      try {
        const result = await analyze(client, facts, signal);
        const usage = result.usage;
        if (usage?.inputTokens !== undefined && usage.outputTokens !== undefined) {
          budget.tokens += usage.inputTokens + usage.outputTokens - reserve;
        } else budget.estimated = true;
        const current = this.current;
        if (controller.signal.aborted || !current || !this.fresh()) return;
        const relevant = result.recommendations.filter(row => isCurrent(facts, current, row.evidence));
        if (result.recommendations.length && !relevant.length) {
          view.error = 'outdated';
          return;
        }
        this.source = facts;
        view.analyzed = { sequence: facts.sequence, capturedAt: facts.capturedAt, elapsedMs: this.now() - start };
        view.recommendations = withSources(facts, relevant);
        return;
      } catch (error) {
        budget.estimated = true;
        if (controller.signal.aborted) return;
        if (signal.aborted) throw new LlmError('timeout');
        if (attempt || !(error instanceof LlmError) || !['rate_limit', 'unavailable'].includes(error.code)) throw error;
        const wait = error.retryAfterMs ?? 600;
        if (this.now() - start + wait + 1000 >= TIMEOUT) throw error;
        await delay(wait, undefined, { signal });
      }
    }
  }
}
