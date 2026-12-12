export interface LocalBot {
  id: string;
  name: string;
  path: string;
  kind: 'example' | 'project' | 'script';
  autoReload: boolean;
  entry?: string;
}

export interface BotWork {
  phase: 'building' | 'installing' | 'error' | 'ready';
  lines: readonly string[];
  message?: string;
  entry?: string;
}

export interface BotLibrary {
  items: readonly LocalBot[];
  selectedId: string | null;
  activeId: string | null;
  work: Readonly<Partial<Record<string, BotWork>>>;
  busy: boolean;
}

export type BotRequest =
  | { type: 'import'; kind: 'project' | 'script' }
  | { type: 'select' | 'start' | 'install' | 'reload' | 'remove'; id: string }
  | { type: 'watch'; id: string; enabled: boolean }
  | { type: 'stop' }
  | { type: 'launcher'; mode: 'demo' | 'native' };

export type BotReply = { ok: true } | { ok: false; reason: string };

export const botChannels = { get: 'ra3:bot:get', change: 'ra3:bot:change', request: 'ra3:bot:request' } as const;
