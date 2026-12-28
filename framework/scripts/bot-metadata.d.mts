export interface BotMetadata {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  faction?: string;
  tags?: string[];
  apiVersion: number;
  homepage?: string;
}

export function readProjectMetadata(root: string): Promise<BotMetadata>;
export function readScriptMetadata(file: string): Promise<BotMetadata>;
export function metadataBanner(meta: BotMetadata): string;
export function metadataLabel(meta: BotMetadata): string;
export function embedBotMetadata(root: string, file: string): Promise<void>;
