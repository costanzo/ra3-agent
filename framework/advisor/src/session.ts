import { setTimeout as delay } from 'node:timers/promises';
import { LlmError, type LlmClient, type LlmErrorCode } from '../../llm/src';
import { type AdvisorLanguage, analyze, answerQuestion, Cadence, MAX_OUTPUT, TIMEOUT } from './engine';
import { isCurrent, type BattleFacts } from './facts';

export type Advice = BattleFacts['alerts'][number] & { sources: string[] };
export type Question = { id: string; text: string };
type Failure = LlmErrorCode | 'budget' | 'outdated';
type QuestionReply = {
  id: string;
  sequence: number;
  historical?: boolean;
  error?: Failure;
  answer?: { text: string; evidence: string[]; sources: string[] };
};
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
  replies: QuestionReply[];
  analyzing: boolean;
  error?: Failure;
  analyzed?: { language: AdvisorLanguage; sequence: number; capturedAt: number; elapsedMs: number };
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
  private currentLanguage: AdvisorLanguage = 'zh-CN';

  get language() {
    return this.currentLanguage;
  }
  setLanguage(language: AdvisorLanguage) {
    this.currentLanguage = language;
    this.summaryAt = undefined;
  }

  private cadence = new Cadence();
  private current?: BattleFacts;
  private pending?: AbortController;
  private source?: BattleFacts;
  private readonly replySources = new Map<QuestionReply, BattleFacts>();
  private summaryAt?: number;
  private view?: AdvisorView;
  private last = '';

  constructor(
    private readonly client: LlmClient,
    private readonly publish: (view: AdvisorView | null) => void,
    private budget?: Budget,
    private readonly now = Date.now,
  ) {}

  reset() {
    this.pending?.abort();
    this.replySources.clear();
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

  // A chat turn describes the source frame. Keep its verified text and citations
  // in this session when conditions change, without treating it as live advice.
  private updateReplies(current: BattleFacts) {
    for (const [reply, source] of this.replySources) {
      if (current.capturedAt - source.capturedAt >= TTL || !isCurrent(source, current, reply.answer!.evidence)) {
        reply.historical = true;
        this.replySources.delete(reply);
      }
    }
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
      replies: [],
      summary: [],
      analyzing: false,
      budget: this.budget,
    };
    if (this.summaryAt === undefined || facts.capturedAt - this.summaryAt >= 1000) {
      this.view.summary = facts.evidence.map(row => row.text);
      this.summaryAt = facts.capturedAt;
    }
    this.view.alerts = withSources(facts, facts.alerts);
    this.updateReplies(facts);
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
    if (this.cadence.update(facts, ready)) this.request();
    this.emit();
  }

  request(question?: Question): boolean {
    const facts = this.current;
    if (!facts || !this.view || !this.budget || this.pending || !this.fresh() || this.view.error === 'budget')
      return false;
    const last = this.budget.lastRequest;
    if (last !== undefined && this.now() - last < 10000) return false;
    this.cadence.mark(facts);
    const controller = (this.pending = new AbortController());
    const view = this.view;
    const reply: QuestionReply | undefined = question && { id: question.id, sequence: facts.sequence };
    if (reply) view.replies.push(reply);
    const fail = (error: Failure) => {
      if (reply) reply.error = error;
      if (!reply || error === 'budget') view.error = error;
    };
    view.analyzing = true;
    view.error = undefined;
    // Pin output language through retries even if the player changes the UI mid-request.
    const language = this.language;
    void this.run(controller, this.budget, language, question?.text)
      .then(result => {
        if (controller.signal.aborted) return;
        if (!result || !this.current || !this.fresh()) return fail('outdated');
        if (result === 'budget') return fail(result);
        const { facts, output, elapsedMs } = result;
        if ('answer' in output) {
          // Require continuous observation of the same match, even for a historical turn.
          if (!reply || !isCurrent(facts, this.current, [])) return fail('outdated');
          reply.sequence = facts.sequence;
          reply.answer = {
            text: output.answer,
            evidence: output.evidence,
            sources: output.evidence.map(id => facts.evidence.find(row => row.id === id)!.text),
          };
          this.replySources.set(reply, facts);
          this.updateReplies(this.current);
          return;
        }
        const current = this.current;
        const relevant = output.recommendations.filter(row => isCurrent(facts, current, row.evidence));
        if (output.recommendations.length && !relevant.length) return fail('outdated');
        this.source = facts;
        view.analyzed = { language, sequence: facts.sequence, capturedAt: facts.capturedAt, elapsedMs };
        view.recommendations = withSources(facts, relevant);
      })
      .catch(err => {
        if (!controller.signal.aborted) fail(err instanceof LlmError ? err.code : 'unavailable');
      })
      .finally(() => {
        if (controller !== this.pending) return;
        this.pending = undefined;
        view.analyzing = false;
        this.emit();
      });
    return true;
  }

  private async run(controller: AbortController, budget: Budget, language: AdvisorLanguage, question?: string) {
    const start = this.now();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(TIMEOUT)]);
    for (let attempt = 0; attempt < 2; attempt++) {
      const facts = this.current;
      if (!facts || signal.aborted || !this.fresh()) return;
      // Reserve a conservative estimate when a provider omits usage or rejects a request.
      const reserve =
        Buffer.byteLength(JSON.stringify(facts.evidence)) +
        (question ? Buffer.byteLength(JSON.stringify(question)) : 0) +
        1500 +
        MAX_OUTPUT;
      if (budget.requests >= MAX_REQUESTS || budget.tokens + reserve > MAX_TOKENS) {
        return 'budget' as const;
      }
      budget.requests++;
      budget.lastRequest = this.now();
      budget.tokens += reserve;
      this.emit();
      try {
        const output = question
          ? await answerQuestion(this.client, facts, signal, question, language)
          : await analyze(this.client, facts, signal, language);
        const usage = output.usage;
        if (usage?.inputTokens !== undefined && usage.outputTokens !== undefined) {
          budget.tokens += usage.inputTokens + usage.outputTokens - reserve;
        } else budget.estimated = true;
        return { facts, output, elapsedMs: this.now() - start };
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
