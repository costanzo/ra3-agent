export function agentHome(override?: string): string;
export function appPaths(root?: string): {
  root: string;
  config: string;
  settings: string;
  robots: string;
  advisor: string;
  history: string;
  matches: string;
  bots: string;
  recordings: string;
  reports: string;
  diagnostics: string;
  logs: string;
  cache: string;
};
export type AppPaths = ReturnType<typeof appPaths>;
