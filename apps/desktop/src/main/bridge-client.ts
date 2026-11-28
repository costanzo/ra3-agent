import { net } from 'electron';
import type { Feed, Snapshot, SnapshotReason, Status } from '../feed';

const BRIDGE_URL = 'http://127.0.0.1:17833';
const POLL_INTERVAL_MS = 1000;
const REQUEST_TIMEOUT_MS = 1250;

export class BridgeClient {
  private current: Feed = { connection: 'connecting' };
  private timer?: NodeJS.Timeout;
  private controller?: AbortController;
  private stopped = false;

  constructor(private readonly onChange: (feed: Feed) => void) {}

  get feed(): Feed {
    return this.current;
  }

  start(): void {
    void this.poll();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    this.controller?.abort();
  }

  private async poll(): Promise<void> {
    const controller = new AbortController();
    this.controller = controller;
    try {
      const feed = await readFeed(controller.signal);
      if (!this.stopped) {
        this.current = feed;
        this.onChange(feed);
      }
    } finally {
      this.controller = undefined;
      if (!this.stopped) {
        this.timer = setTimeout(() => void this.poll(), POLL_INTERVAL_MS);
      }
    }
  }
}

async function readFeed(signal: AbortSignal): Promise<Feed> {
  let status: Status;
  try {
    const response = await request('/v1/status', signal);
    if (!response.ok) return { connection: 'disconnected' };
    status = await response.json() as Status;
    if (status.source !== 'native' && status.source !== 'demo') {
      return { connection: 'disconnected' };
    }
  } catch {
    return { connection: 'disconnected' };
  }

  let snapshot: Snapshot | null = null;
  let snapshotReason: SnapshotReason | 'temporarily_unavailable' | null = null;
  if (status.gamePhase === 'in_match') {
    try {
      const response = await request('/v1/snapshot', signal);
      if (response.ok) {
        const sample = await response.json() as Snapshot;
        if (sample.matchId === status.matchId) snapshot = sample;
      } else if (response.status === 503) {
        snapshotReason = (await response.json() as { reason: SnapshotReason }).reason;
      }
    } catch {
      // A failed snapshot request does not imply that the bridge disappeared.
    }
    if (!snapshot && !snapshotReason) snapshotReason = 'temporarily_unavailable';
  }
  return { connection: 'connected', status, snapshot, snapshotReason };
}

async function request(path: '/v1/status' | '/v1/snapshot', signal: AbortSignal): Promise<Response> {
  const response = await net.fetch(`${BRIDGE_URL}${path}`, {
    redirect: 'error',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
  });
  if (!response.headers.get('content-type')?.startsWith('application/json')) {
    throw new Error('Unexpected bridge response');
  }
  return response;
}
