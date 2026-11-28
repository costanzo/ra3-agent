import type { components } from './generated/openapi';

export type Status = components['schemas']['Status'];
export type Snapshot = components['schemas']['Snapshot'];
export type SnapshotReason = components['schemas']['SnapshotUnavailable']['reason'];

export type Feed =
  | { connection: 'connecting' }
  | { connection: 'disconnected' }
  | {
      connection: 'connected';
      status: Status;
      snapshot: Snapshot | null;
      snapshotReason: SnapshotReason | 'temporarily_unavailable' | null;
    };

export interface DesktopApi {
  getFeed(): Promise<Feed>;
  onFeedChanged(callback: (feed: Feed) => void): () => void;
}

export const feedChannels = {
  get: 'ra3:feed:get',
  changed: 'ra3:feed:changed',
} as const;

declare global {
  interface Window {
    ra3: DesktopApi;
  }
}
