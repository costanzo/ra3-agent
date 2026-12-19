export const templates: readonly string[];
export const packages: readonly string[];
export function templateFiles(example: string): readonly (readonly [source: string, packed: string])[];
export function installKit(kit: string, vendor: string): Promise<Record<string, string>>;
export function createBot(kit: string, target: string, example: string): Promise<void>;
