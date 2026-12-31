import { setTimeout as delay } from 'node:timers/promises';
import { MatchControl, type ControlError } from './control';
import { readEventStream } from './event-stream';
import { applyFeedEvent, type StreamFeed } from './feed-events';
import type { paths } from '../../../contracts/generated/openapi';
import { MAX_SAMPLE_AGE_MS, type DesktopMatchMap, type MatchMap } from './feed';
import { validTerrain } from '../../sdk/src/terrain';
import type {
  CameraFailure,
  CameraFocus,
  Feed,
  BuildingOrder,
  PlayerOrder,
  OrderReason,
  OrderReceipt,
  OrderResult,
  Snapshot,
  SnapshotReason,
  SoundFailure,
  SoundSettings,
  SoundStatus,
  Status,
  UnitOrder,
} from './feed';

const BRIDGE_URL = 'http://127.0.0.1:38133';
const POLL_INTERVAL_MS = 100;
const RECONNECT_MS = 250;
const REQUEST_TIMEOUT_MS = 1250;
const COMMAND_TIMEOUT_MS = 4500;
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
type OrderPath = Extract<keyof paths, `/v1/${string}-command`>;
type OrderBody<Path extends OrderPath> = paths[Path]['post']['requestBody']['content']['application/json'];
type FailureReason = Exclude<OrderReason, 'request_failed'>;

// A malformed error is ambiguous. Only a documented response can reject a command
// or revoke the lease that sent it.
const failureStatus: Record<FailureReason, Exclude<keyof paths['/v1/unit-command']['post']['responses'], 200>> = {
  invalid_request: 400,
  invalid_point: 400,
  invalid_host: 403,
  control_lost: 409,
  match_changed: 409,
  snapshot_unavailable: 409,
  unit_unavailable: 409,
  unit_contained: 409,
  not_contained: 409,
  mode_unavailable: 409,
  building_unavailable: 409,
  queue_changed: 409,
  queue_full: 409,
  tech_locked: 409,
  protocol_unavailable: 409,
  input_busy: 409,
  command_unsupported_match: 409,
  command_rejected: 409,
  target_unavailable: 422,
  unsupported_source: 501,
  command_unconfirmed: 502,
  input_unavailable: 503,
  command_unavailable: 503,
};

function isJson(response: Response) {
  return response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json';
}

export class BridgeClient {
  private current: Feed = { connection: 'connecting' };
  // The wire baseline tracks terrain availability on the server. The public
  // feed exposes mapReady only once we have validated the corresponding map.
  private stream?: StreamFeed;
  private pending = Promise.resolve();
  private expiry?: NodeJS.Timeout;
  private mapRetry?: NodeJS.Timeout;
  private timer?: NodeJS.Timeout;
  private controller?: AbortController;
  private stopped = false;
  private soundRevision = 0;
  private waitingForSound = false;
  private enablingSoundFor?: string;
  private mapRequest?: { matchId: string; result: Promise<MatchMap | null>; map?: MatchMap; retryAt: number };

  readonly control: MatchControl;

  constructor(
    private readonly onChange: (feed: Feed, pollMs?: number) => void,
    onLost: (reason: ControlError) => void = () => {},
  ) {
    this.control = new MatchControl(async body => {
      if (!uuid.test(body.matchId)) return { ok: false, reason: 'invalid_request' };
      try {
        const response = await fetch(BRIDGE_URL + '/v1/control', {
          method: 'POST',
          redirect: 'error',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (body.action === 'release' && response.status === 204)
          return { ok: true, lease: { matchId: body.matchId, leaseId: body.leaseId } };
        if (!isJson(response)) return { ok: false, reason: 'request_failed' };
        const result = await response.json();
        if (!response.ok) {
          if (
            response.status === 409 &&
            result?.reason === 'control_busy' &&
            Object.keys(result).length === 2 &&
            typeof result.conflictId === 'string' &&
            uuid.test(result.conflictId)
          )
            return { ok: false, reason: 'control_busy', conflictId: result.conflictId };
          if (
            result &&
            Object.keys(result).length === 1 &&
            ((response.status === 409 && (result.reason === 'control_lost' || result.reason === 'match_changed')) ||
              (response.status === 400 && result.reason === 'invalid_request') ||
              (response.status === 403 && result.reason === 'invalid_host'))
          )
            return { ok: false, reason: result.reason };
        }
        if (
          response.status === 200 &&
          body.action !== 'release' &&
          result?.matchId === body.matchId &&
          Object.keys(result).length === 2 &&
          typeof result.leaseId === 'string' &&
          uuid.test(result.leaseId) &&
          (body.action !== 'renew' || body.leaseId === result.leaseId)
        ) {
          return { ok: true, lease: { matchId: body.matchId, leaseId: result.leaseId } };
        }
      } catch {
        // A missed renewal cannot authorize further orders.
      }
      return { ok: false, reason: 'request_failed' };
    }, onLost);
  }

  get feed(): Feed {
    return this.current;
  }

  start(): void {
    if (!this.stopped && !this.controller) void this.connect();
  }

  stop() {
    this.stopped = true;
    this.stream = undefined;
    this.mapRequest = undefined;
    clearTimeout(this.expiry);
    clearTimeout(this.mapRetry);
    clearTimeout(this.timer);
    this.controller?.abort();
    return this.control.release();
  }

  get matchMap() {
    return this.mapRequest?.map;
  }

  private refreshMap(feed: Feed) {
    const id = feed.connection === 'connected' && feed.status.gamePhase === 'in_match' && feed.status.matchId;
    if (!id || (this.stream && !this.stream.mapReady)) {
      clearTimeout(this.mapRetry);
      this.mapRequest = undefined;
      return;
    }
    const previous = this.mapRequest;
    if (previous?.matchId === id && (previous.map || Date.now() < previous.retryAt)) return;
    clearTimeout(this.mapRetry);
    // Terrain loads independently of the first snapshot. Retry the initial miss promptly.
    const retryDelay = previous?.matchId === id ? 3000 : 250;
    const result = request('/v1/map', AbortSignal.timeout(REQUEST_TIMEOUT_MS))
      .then(async response => {
        if (response.status !== 200) return null;
        const map = (await response.json()) as MatchMap;
        return map.matchId === id && validTerrain(map.terrain) ? map : null;
      })
      .catch(() => null);
    this.mapRequest = { matchId: id, result, retryAt: Infinity };
    void result.then(map => {
      if (this.mapRequest?.result !== result) return;
      if (map) {
        this.mapRequest.map = map;
        if (this.stream) {
          void this.update(() => {
            if (this.mapRequest?.result === result && this.current.connection === 'connected' && !this.current.mapReady)
              return this.current;
          });
        }
      } else if (this.stream) {
        // A ready notification may be the last event for this match. Retry
        // transient map errors independently of subsequent snapshot traffic.
        this.mapRetry = setTimeout(() => {
          if (this.mapRequest?.result !== result) return;
          this.mapRequest.retryAt = 0;
          this.refreshMap(this.current);
        }, retryDelay);
      } else this.mapRequest.retryAt = Date.now() + retryDelay;
    });
  }

  async getMatchMap(matchId: string): Promise<DesktopMatchMap | null> {
    const current = this.mapRequest;
    if (current?.matchId !== matchId) return null;
    const map = await current.result;
    if (!map || current !== this.mapRequest) return null;
    const preview =
      this.current.connection === 'connected' && this.current.status.source === 'native'
        ? await readMapPreview(matchId)
        : null;
    return current === this.mapRequest ? { ...map, preview } : null;
  }

  async focusCamera({ matchId, target: { x, y } }: CameraFocus): Promise<CameraFailure | null> {
    const feed = this.current;
    if (this.stopped || feed.connection !== 'connected') return 'request_failed';
    if (feed.status.source !== 'native') return 'unsupported_source';
    if (feed.status.gamePhase !== 'in_match' || feed.status.matchId !== matchId) return 'match_changed';
    const map = this.matchMap;
    if (
      feed.status.snapshotState !== 'fresh' ||
      feed.snapshot?.matchId !== matchId ||
      feed.snapshot.freshness !== 'fresh' ||
      map?.matchId !== matchId
    )
      return 'snapshot_unavailable';
    if (!(x >= 0 && x <= map.terrain.width && y >= 0 && y <= map.terrain.height)) return 'invalid_point';

    try {
      const response = await fetch(`${BRIDGE_URL}/v1/camera`, {
        method: 'POST',
        redirect: 'error',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ matchId, target: { x, y } }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.headers.get('content-type')?.startsWith('application/json')) return 'request_failed';
      if (response.status === 200) {
        const result = (await response.json()) as CameraFocus;
        if (
          result.matchId === matchId &&
          Number.isFinite(result.target?.x) &&
          Number.isFinite(result.target?.y) &&
          Math.fround(result.target.x) === Math.fround(x) &&
          Math.fround(result.target.y) === Math.fround(y)
        )
          return null;
      } else {
        const { reason } = (await response.json()) as { reason?: CameraFailure };
        if (typeof reason === 'string') return reason;
      }
    } catch {
      // Never retry an old camera target after the player has moved on.
    }
    return 'request_failed';
  }

  orderBuilding(order: BuildingOrder): Promise<OrderResult> {
    return this.sendOrder('/v1/building-command', order);
  }

  orderPlayer(order: PlayerOrder): Promise<OrderResult> {
    return this.sendOrder('/v1/player-command', order);
  }

  orderUnit(order: UnitOrder, signal?: AbortSignal): Promise<OrderResult> {
    return this.sendOrder('/v1/unit-command', order, signal);
  }

  // A bot can start before the game does. Consume the request on the first
  // ready reading so later updates won't undo a manual change.
  enableBackgroundSoundWhenReady(): void {
    if (this.stopped) return;
    const sound = this.current.connection === 'connected' ? this.current.sound : null;
    this.waitingForSound = sound?.state !== 'ready';
    if (sound?.state !== 'ready' || sound.backgroundEnabled !== false || this.enablingSoundFor === sound.sessionId)
      return;
    const { sessionId } = sound;
    this.enablingSoundFor = sessionId;
    void this.setBackgroundSound({ sessionId, backgroundEnabled: true }).finally(() => {
      if (this.enablingSoundFor === sessionId) this.enablingSoundFor = undefined;
    });
  }

  cancelPendingSoundEnable(): void {
    this.waitingForSound = false;
  }

  async setBackgroundSound(settings: SoundSettings): Promise<SoundFailure | null> {
    this.waitingForSound = false;
    const revision = this.soundRevision;
    try {
      const response = await fetch(`${BRIDGE_URL}/sound`, {
        method: 'PUT',
        redirect: 'error',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (response.headers.get('content-type')?.startsWith('application/json')) {
        if (response.ok) {
          const sound = (await response.json()) as SoundStatus;
          if (sound.state === 'ready' && sound.sessionId === settings.sessionId) {
            await this.update(() => {
              const current = this.current;
              if (
                revision !== this.soundRevision ||
                current.connection !== 'connected' ||
                current.sound?.state !== 'ready' ||
                current.sound.sessionId !== sound.sessionId
              )
                return;
              this.soundRevision++;
              if (this.stream) this.stream = { ...this.stream, sound };
              return { ...current, sound };
            });
            return null;
          }
        } else {
          const failure = (await response.json()) as { reason?: SoundFailure };
          if (failure.reason) return failure.reason;
        }
      }
    } catch {
      // A later observation can confirm the setting if the bridge did not reply.
    }
    return 'request_failed';
  }

  private async sendOrder<Path extends OrderPath>(
    path: Path,
    order: OrderBody<Path>,
    signal?: AbortSignal,
  ): Promise<OrderResult> {
    const token = this.control.token(order.matchId);
    if (!token) return { ok: false, reason: 'control_lost' };
    // Streaming can advance the feed before this request completes.
    const feed = this.feed;
    const before = feed.connection === 'connected' && feed.status.matchId === order.matchId ? feed : undefined;
    const timeout = AbortSignal.timeout(COMMAND_TIMEOUT_MS);
    try {
      const response = await fetch(`${BRIDGE_URL}${path}`, {
        method: 'POST',
        redirect: 'error',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-RA3-Control': token },
        body: JSON.stringify(order),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (isJson(response)) {
        if (response.status === 200) {
          const receipt = (await response.json()) as OrderReceipt;
          if (
            (receipt?.status === 'submitted' || receipt?.status === 'applied') &&
            Object.keys(receipt).length === 2 &&
            Number.isSafeInteger(receipt.sequence) &&
            receipt.sequence > 0
          ) {
            if (
              before &&
              (receipt.status !== (before.status.source === 'demo' ? 'applied' : 'submitted') ||
                receipt.sequence <= (before.snapshot?.sequence ?? 0))
            )
              return { ok: false, reason: 'command_unconfirmed' };
            return { ok: true, receipt };
          }
        } else if (!response.ok) {
          const failure = (await response.json()) as { reason?: FailureReason };
          const reason = failure?.reason;
          if (
            typeof reason === 'string' &&
            Object.keys(failure).length === 1 &&
            Object.hasOwn(failureStatus, reason) &&
            failureStatus[reason] === response.status &&
            (response.status !== 422 || path === '/v1/unit-command')
          ) {
            if (reason === 'control_lost') this.control.reject(token, reason);
            return { ok: false, reason };
          }
        }
      }
    } catch {
      // An aborted request or a missing receipt does not exclude prior submission.
    }
    return { ok: false, reason: 'request_failed' };
  }

  // Serialize stream events, map completion, local expiry and sound replies.
  // LiveSession may be awaiting its initial control grant inside onChange.
  private update(next: () => Feed | undefined, pollMs?: number): Promise<void> {
    const result = this.pending.then(async () => {
      if (this.stopped) return;
      const feed = next();
      if (!feed) return;
      const prior = this.current;
      this.refreshMap(feed);
      if (feed.connection === 'connected') {
        const id = feed.status.gamePhase === 'in_match' ? feed.status.matchId : null;
        // Local timers, map completion and PUT replies cannot extend a lease.
        if (feed === this.stream || pollMs !== undefined) this.control.observe(id);
        this.current = { ...feed, mapReady: !!id && this.matchMap?.matchId === id };
        if (this.stream && (prior.connection !== 'connected' || prior.snapshot !== feed.snapshot))
          this.scheduleExpiry(feed.snapshot);
      } else {
        this.current = feed;
        clearTimeout(this.expiry);
      }
      try {
        await this.onChange(this.current, pollMs);
      } catch (error) {
        console.error('Bridge feed callback failed', error);
        throw error;
      }
      if (this.waitingForSound) this.enableBackgroundSoundWhenReady();
    });
    // A rejected event must not block the subsequent disconnect notification.
    this.pending = result.catch(() => {});
    return result;
  }

  private scheduleExpiry(snapshot: Snapshot | null) {
    clearTimeout(this.expiry);
    if (snapshot?.freshness !== 'fresh') return;
    const deadline = Date.parse(snapshot.capturedAt) + MAX_SAMPLE_AGE_MS;
    const remaining = deadline - Date.now();
    if (!(remaining > 0)) return; // readFrame already treats this sample as stale.
    this.expiry = setTimeout(() => {
      void this.update(() => {
        if (this.current.connection !== 'connected' || this.current.snapshot !== snapshot) return;
        if (Date.now() < deadline) {
          this.scheduleExpiry(snapshot);
          return;
        }
        // Re-evaluate the runtime's age limit even when all we get is heartbeats.
        // The server's own stale transition comes later and keeps its meaning.
        return this.current;
      });
    }, remaining);
  }

  private async connect() {
    const controller = new AbortController();
    this.controller = controller;
    try {
      const outcome = await readEventStream(
        BRIDGE_URL + '/v1/events',
        controller,
        REQUEST_TIMEOUT_MS,
        (event, data) =>
          this.update(() => {
            const feed = applyFeedEvent(this.stream, event, data);
            if (feed.sound !== this.stream?.sound) this.soundRevision++;
            this.stream = feed;
            return feed;
          }),
        () => {
          const status = this.stream?.status;
          if (status?.gamePhase === 'in_match') this.control.observe(status.matchId);
        },
      );
      // Only an explicit missing endpoint identifies an older Launcher. On
      // any other failure reconnect for a new init, never mix two baselines.
      if (outcome === 'unsupported') await this.pollLegacy(controller.signal);
    } catch {
      // Incomplete events and missing delta baselines follow the same path as EOF.
    } finally {
      controller.abort();
    }
    if (this.stopped) return;
    this.stream = undefined;
    this.control.release();
    await this.update(() => ({ connection: 'disconnected' })).catch(() => {});
    if (!this.stopped) this.timer = setTimeout(() => void this.connect(), RECONNECT_MS);
  }

  private async pollLegacy(signal: AbortSignal) {
    while (!signal.aborted) {
      const started = performance.now();
      const soundRevision = this.soundRevision;
      const feed = await readFeed(signal);
      if (feed.connection !== 'connected') break;
      await this.update(
        () => {
          if (
            soundRevision !== this.soundRevision &&
            feed.sound?.state === 'ready' &&
            this.current.connection === 'connected' &&
            this.current.sound?.state === 'ready' &&
            this.current.sound.sessionId === feed.sound.sessionId
          ) {
            feed.sound = this.current.sound;
          }
          return feed;
        },
        Math.round(performance.now() - started),
      );
      await delay(POLL_INTERVAL_MS, undefined, { signal });
    }
  }
}

async function readMapPreview(matchId: string): Promise<ArrayBuffer | null> {
  try {
    const response = await fetch(`${BRIDGE_URL}/v1/map/${encodeURIComponent(matchId)}/preview`, {
      redirect: 'error',
      headers: { Accept: 'application/octet-stream' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return response.status === 200 && response.headers.get('content-type') === 'application/octet-stream'
      ? await response.arrayBuffer()
      : null;
  } catch {
    return null;
  }
}

async function readFeed(signal: AbortSignal): Promise<Feed> {
  const sound = readSound(signal);
  let status: Status;
  try {
    const response = await request('/v1/status', signal);
    if (!response.ok) return { connection: 'disconnected' };
    status = (await response.json()) as Status;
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
        const sample = (await response.json()) as Snapshot;
        if (sample.matchId === status.matchId) snapshot = sample;
      } else if (response.status === 503) {
        snapshotReason = ((await response.json()) as { reason: SnapshotReason }).reason;
      }
    } catch {
      // A failed snapshot request does not imply that the bridge disappeared.
    }
    if (!snapshot && !snapshotReason) snapshotReason = 'temporarily_unavailable';
  }
  return { connection: 'connected', status, snapshot, snapshotReason, sound: await sound };
}

async function readSound(signal: AbortSignal): Promise<SoundStatus | null> {
  try {
    const response = await request('/sound', signal);
    const status = response.ok ? ((await response.json()) as SoundStatus) : null;
    return status?.state === 'ready' || status?.state === 'unavailable' ? status : null;
  } catch {
    return null;
  }
}

async function request(
  path: '/v1/status' | '/v1/snapshot' | '/v1/map' | '/sound',
  signal: AbortSignal,
): Promise<Response> {
  const response = await fetch(`${BRIDGE_URL}${path}`, {
    redirect: 'error',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
  });
  if (response.status !== 204 && !response.headers.get('content-type')?.startsWith('application/json')) {
    throw new Error('Unexpected bridge response');
  }
  return response;
}
