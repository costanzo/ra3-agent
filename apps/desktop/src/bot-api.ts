import type { BenchmarkReport } from '@runtime/bot/benchmark';
import type { BotMetadata } from '../../../framework/scripts/bot-metadata.mjs';
import type { RecordRow } from './match-history';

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
import type { ReplayBattle } from './replay-battle';

export interface Versions {
  host: number;
  declared?: string;
  declared: string;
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

export interface RecordingClip {
  file: string;
  matchId: string;
  botId: string;
  started: number;
}

export function isRecordingName(file: unknown): file is string {
  return (
    typeof file === 'string' &&
    /^record-\d{13}-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.jsonl(?:\.br)?$/.test(file)
  );
}

export interface BotLibrary {
  items: readonly LocalBot[];
  selectedId: string | null;
  activeId: string | null;
  autoControl?: 'demo' | 'native';
  work: Readonly<Partial<Record<string, BotWork>>>;
  busy: boolean;
  recording?: RecordingClip;
  lastRecording?: RecordingClip;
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
  | { type: 'save-benchmark'; reportId: string }
  | { type: 'cancel-benchmark' }
  | { type: 'open-benchmark' }
  | { type: 'label-version'; id: string; label: string }
  | { type: 'create'; template: string }
  | { type: 'record'; id: string; matchId: string }
  | { type: 'finish-record'; file: string }
  | { type: 'view-recording'; file?: string }
  | { type: 'delete-history'; selected: RecordRow[] }
  | { type: 'simulate'; id: string }
  | { type: 'import'; kind: 'project' | 'script' }
  | { type: 'versions' | 'upgrade' | 'edit' | 'select' | 'install' | 'reload' | 'remove'; id: string }
  | { type: 'watch'; id: string; enabled: boolean }
  | { type: 'stop' }
  | { type: 'prepare'; id: string; mode: 'demo' | 'native'; autoControl: boolean; autoRecord?: boolean }
  | { type: 'switch-mode'; mode: 'demo' | 'native' };

export type BotReply =
  | {
      ok: true;
      history?: RecordRow[];
      versions?: Versions;
      frames?: ReplayFrame[];
      battles?: ReplayBattle[];
      file?: string;
      summary?: string;
      report?: BenchmarkSummary;
      reportId?: string;
    }
  | { ok: false; reason: string };

export const botChannels = {
  ready: 'ra3:bot:ready',
  diagnostics: 'ra3:bot:diagnostics',
  history: 'ra3:history:load',
  archive: 'ra3:history:archive',
  get: 'ra3:bot:get',
  change: 'ra3:bot:change',
  request: 'ra3:bot:request',
} as const;
