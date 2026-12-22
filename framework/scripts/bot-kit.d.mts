export const templates: readonly string[];
export const packages: readonly string[];
export const buildPackages: readonly string[];
export const buildScripts: readonly string[];
export function templateFiles(example: string): readonly (readonly [source: string, packed: string])[];
export function installKit(kit: string, vendor: string): Promise<Record<string, string>>;
export function copySkill(source: string, destination: string): Promise<void>;
export function createBot(kit: string, target: string, example: string, skill?: string): Promise<void>;
