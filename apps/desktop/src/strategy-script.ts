export type InfantryTotals = Readonly<{ peacekeeper: number; javelin: number }>;

export interface ProductionInputV1 {
  readonly credits: number | null;
  readonly complete: boolean;
  readonly owned: InfantryTotals;
  readonly queued: InfantryTotals;
  readonly remainingQueueCost: number;
}

export interface ReinforcementGoalV1 {
  readonly targets: InfantryTotals;
  readonly reserveCredits: number;
}

export interface ScriptTest {
  name: string;
  input: ProductionInputV1;
  expected: ReinforcementGoalV1 | null;
}

export interface ScriptDraft {
  name: string;
  source: string;
  tests: string;
}

export interface ScriptRef {
  id: string;
  name: string;
  revision: number;
}

export interface ScriptVersion extends ScriptRef, ScriptDraft {
  apiVersion: 1;
  savedAt: number;
}

export interface ScriptDiagnostic {
  message: string;
  line?: number;
  column?: number;
}

export interface ScriptTestResult {
  name: string;
  passed: boolean;
  expected?: ReinforcementGoalV1 | null;
  actual?: ReinforcementGoalV1 | null;
  error?: string;
}

export interface ScriptValidation {
  ok: boolean;
  diagnostics: ScriptDiagnostic[];
  tests: ScriptTestResult[];
}

export interface ScriptLibrarySnapshot {
  versions: ScriptVersion[];
  presetId: string | null;
  presetError?: string;
}

export interface ReinforcementScriptStatus {
  revision: number;
  active: ScriptRef | null;
  pending: { target: ScriptRef | null } | null;
  previous: ScriptRef | null;
  fault: { version: ScriptRef; reason: string } | null;
}

export type ScriptPlanState = 'ready' | 'target_met' | 'insufficient_funds' | 'waiting_for_queue'
  | 'no_producer' | 'data_unavailable' | 'script_waiting';

export interface ScriptPreviewDecision {
  goal: ReinforcementGoalV1 | null;
  state: ScriptPlanState;
  next: keyof InfantryTotals | null;
  buildingId?: string;
}

export type ScriptPreview =
  | { ok: true; sequence: number; active: ScriptRef | null; current: ScriptPreviewDecision; draft: ScriptPreviewDecision }
  | { ok: false; reason: string; validation?: ScriptValidation };

export type ScriptSaveResult =
  | { ok: true; version: ScriptVersion; library: ScriptLibrarySnapshot }
  | { ok: false; validation: ScriptValidation };

export interface ScriptActivation {
  matchId: string;
  revision: number;
  action: 'activate' | 'revert' | 'builtin';
  versionId?: string;
}

export type ScriptActivationResult = { ok: true } | { ok: false; reason: string };

export const strategyScriptChannels = {
  library: 'ra3:strategy-scripts:library',
  validate: 'ra3:strategy-scripts:validate',
  preview: 'ra3:strategy-scripts:preview',
  save: 'ra3:strategy-scripts:save',
  activate: 'ra3:strategy-scripts:activate',
  preset: 'ra3:strategy-scripts:preset',
} as const;

export const scriptLimits = { source: 12_000, tests: 16_000, name: 48 } as const;
export const defaultScriptSource = `export function reinforcement(input: ProductionInputV1): ReinforcementGoalV1 | null {
  if (input.credits === null) return null;

  return {
    targets: {
      peacekeeper: 3,
      javelin: input.credits >= 1200 ? 5 : 3,
    },
    reserveCredits: 500,
  };
}
`;
