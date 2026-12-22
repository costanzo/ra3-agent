import type { LlmConfig } from '../../../framework/llm/src';
import type { AdvisorView } from '../../../framework/advisor/src/session';

export type { AdvisorView, LlmConfig };
export type ModelProfile = { id: string; config: LlmConfig; hasKey: boolean };
export interface AdvisorState {
  profiles: ModelProfile[];
  active: string; // 'off', 'local', or a saved profile ID
  view: AdvisorView | null;
  canExport: boolean;
  error?: string;
}
export type AdvisorRequest =
  | { type: 'select' | 'remove'; id: string }
  | { type: 'save'; id?: string; config: LlmConfig; key?: string }
  | { type: 'ask'; matchId: string; profileId: string; id: string; question: string }
  | { type: 'analyze' | 'export'; matchId: string };

export const advisorChannels = { get: 'advisor:get', request: 'advisor:request', changed: 'advisor:changed' };
export type AdvisorReply = { ok: true; state: AdvisorState } | { ok: false; reason: string };
