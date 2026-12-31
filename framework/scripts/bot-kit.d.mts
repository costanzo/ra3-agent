export function listExamples(kit: string): { templates: Record<string, { name: string }>; builtins: string[] };
export const packages: readonly string[];
export const buildPackages: readonly string[];
export const buildScripts: readonly string[];
export const offlineScripts: Readonly<Record<string, string>>;
export function installKit(kit: string, vendor: string): Promise<Record<string, string>>;
export function copySkill(source: string, destination: string): Promise<void>;
export function createBot(kit: string, target: string, example: string, skill?: string): Promise<void>;
