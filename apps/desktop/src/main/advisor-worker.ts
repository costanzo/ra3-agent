import type { Language } from '../i18n/languages';
import { parentPort, workerData } from 'node:worker_threads';
import { createLlmClient, type LlmConfig } from '../../../../framework/llm/src';
import { BattleObserver } from '../../../../framework/advisor/src/facts';
import { AdvisorSession, type Budget, type Question } from '../../../../framework/advisor/src/session';
import type { ReadyFrame } from '@runtime/core/contracts';

export interface AdvisorStart {
  config: LlmConfig;
  key?: string;
  budget?: Budget;
  language?: Language;
}
export type AdvisorMessage =
  | { type: 'language'; language: Language }
  | { type: 'frame'; frame: ReadyFrame }
  | { type: 'request'; question?: Question };

const { config, key, budget, language = 'zh-CN' }: AdvisorStart = workerData;
const observer = new BattleObserver();
const session = new AdvisorSession(createLlmClient(config, key), view => parentPort!.postMessage(view), budget);
session.setLanguage(language);
let expiry: NodeJS.Timeout | undefined;

parentPort!.on('message', (message: AdvisorMessage) => {
  if (message.type === 'language') {
    session.setLanguage(message.language);
    return;
  }
  if (message.type === 'request') {
    const accepted = session.request(message.question);
    if (message.question) parentPort!.postMessage({ accepted });
    return;
  }
  const remaining = 2500 - (Date.now() - message.frame.world.capturedAt);
  if (remaining <= 0) return;
  const facts = observer.observe(message.frame, false, session.language);
  if (!facts) return;
  clearTimeout(expiry);
  expiry = setTimeout(() => {
    observer.reset();
    session.reset();
  }, remaining);
  session.observe(facts);
});
