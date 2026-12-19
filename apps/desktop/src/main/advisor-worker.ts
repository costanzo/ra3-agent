import { parentPort, workerData } from 'node:worker_threads';
import { createLlmClient, type LlmConfig } from '../../../../packages/llm/src';
import { BattleObserver } from '../../../../packages/advisor/src/facts';
import { AdvisorSession, type Budget } from '../../../../packages/advisor/src/session';
import type { ReadyFrame } from '@runtime/core/contracts';

export interface AdvisorStart {
  config?: LlmConfig;
  key?: string;
  budget?: Budget;
}
export type AdvisorMessage = { type: 'frame'; frame: ReadyFrame } | { type: 'request' };

const { config, key, budget }: AdvisorStart = workerData;
const observer = new BattleObserver();
const session = new AdvisorSession(
  config && createLlmClient(config, key),
  view => parentPort!.postMessage(view),
  budget,
);
let expiry: NodeJS.Timeout | undefined;

parentPort!.on('message', (message: AdvisorMessage) => {
  if (message.type === 'request') return session.request();
  const remaining = 2500 - (Date.now() - message.frame.world.capturedAt);
  if (remaining <= 0) return;
  const facts = observer.observe(message.frame);
  if (!facts) return;
  clearTimeout(expiry);
  expiry = setTimeout(() => {
    observer.reset();
    session.reset();
  }, remaining);
  session.observe(facts);
});
