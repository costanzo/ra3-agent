import type { BenchmarkReport } from '@runtime/bot/benchmark';
import type { BotMetadata } from '../../../framework/scripts/bot-metadata.mjs';

export type BenchmarkSummary = Pick<
  BenchmarkReport,
  'passed' | 'cancelled' | 'wallMs' | 'candidate' | 'baseline' | 'comparison' | 'scenarios'
> & {
  versions?: { candidate?: string; baseline?: string };
};
export const benchmarkPresets = ['smoke', 'stress', 'soak', 'infantry-rush'] as const;
export type BenchmarkPreset = (typeof benchmarkPresets)[number];
export interface BenchmarkProgress {
  completed: number;
  total: number;
}
import type { ReplayFrame } from '@runtime/bot/replay';

export interface Versions {
  host: number;
  declared?: string;
  compatible: boolean;
  rows: { name: string; current?: string; target: string; managed: boolean; changed: boolean }[];
  upgradable: boolean;
}

export interface LocalBot {
  id: string;
  name: string;
  metadata?: BotMetadata;
  path: string;
  kind: 'example' | 'project' | 'script';
  autoReload: boolean;
  entry?: string;
  versionLabel?: string;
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
  autoControl?: 'demo' | 'native';
  work: Readonly<Partial<Record<string, BotWork>>>;
  busy: boolean;
  recording?: string;
  recordingError?: string;
  nativeAvailable: boolean;
  ownedLauncher?: 'demo' | 'native';
  switchingMode?: boolean;
  connectionError?: string;
  templates: readonly string[];
  templateNames?: Record<string, string>;
  benchmark?: BenchmarkProgress;
}

export type BotRequest =
  | { type: 'benchmark'; id: string; preset: BenchmarkPreset; baseline?: string }
  | { type: 'cancel-benchmark' }
  | { type: 'open-benchmark' }
  | { type: 'label-version'; id: string; label: string }
  | { type: 'create'; template: string }
  | { type: 'record' | 'replay' | 'simulate'; id: string }
  | { type: 'finish-record' }
  | { type: 'import'; kind: 'project' | 'script' }
  | { type: 'versions' | 'upgrade' | 'edit' | 'select' | 'start' | 'install' | 'reload' | 'remove'; id: string }
  | { type: 'watch'; id: string; enabled: boolean }
  | { type: 'stop' }
  | { type: 'prepare'; id: string; mode: 'demo' | 'native'; autoControl: boolean }
  | { type: 'switch-mode'; mode: 'demo' | 'native' };

export type BotReply =
  | {
      ok: true;
      versions?: Versions;
      frames?: ReplayFrame[];
      file?: string;
      summary?: string;
      report?: BenchmarkSummary;
    }
  | { ok: false; reason: string };

export const botChannels = {
  ready: 'ra3:bot:ready',
  diagnostics: 'ra3:bot:diagnostics',
  get: 'ra3:bot:get',
  change: 'ra3:bot:change',
  request: 'ra3:bot:request',
} as const;
