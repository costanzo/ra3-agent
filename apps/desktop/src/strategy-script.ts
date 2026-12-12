export * from '@runtime/strategy-script';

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
