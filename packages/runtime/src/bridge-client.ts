import { MatchControl, type ControlError } from './control';
import type { DesktopMatchMap, MatchMap } from './feed';
import { validTerrain } from '../../sdk/src/terrain';
import type {
  CameraFailure,
  CameraFocus,
  Feed,
  HudOrder,
  HudOrderReason,
  HudOrderResult,
  NativeUnitFailure,
  NativeUnitRequest,
  NativeUnitResult,
  OrderResult,
  ProductionOrder,
  ProductionReason,
  ProductionResult,
  Snapshot,
  SnapshotReason,
  SoundFailure,
  SoundSettings,
  SoundStatus,
  Status,
  UnitOrder,
  UnitOrderReason,
  UnitOrderResult,
} from './feed';

const BRIDGE_URL = 'http://127.0.0.1:38133';
const POLL_INTERVAL_MS = 100;
const REQUEST_TIMEOUT_MS = 1250;
const COMMAND_TIMEOUT_MS = 4500;

export class BridgeClient {
  private current: Feed = { connection: 'connecting' };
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
        const result = await response.json();
        if (!response.ok) {
          if (result?.reason === 'control_busy' && typeof result.conflictId === 'string' && result.conflictId)
            return { ok: false, reason: 'control_busy', conflictId: result.conflictId };
          if (
            result?.reason === 'control_lost' ||
            result?.reason === 'match_changed' ||
            result?.reason === 'invalid_request' ||
            result?.reason === 'invalid_host'
          )
            return { ok: false, reason: result.reason };
        }
        if (
          response.status === 200 &&
          result?.matchId === body.matchId &&
          typeof result.leaseId === 'string' &&
          result.leaseId &&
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
    void this.poll();
  }

  stop() {
    this.stopped = true;
    this.mapRequest = undefined;
    clearTimeout(this.timer);
    this.controller?.abort();
    return this.control.release();
  }

  get matchMap() {
    return this.mapRequest?.map;
  }

  private refreshMap(feed: Feed) {
    const id =
      feed.connection === 'connected' &&
      feed.status.source === 'native' &&
      feed.status.gamePhase === 'in_match' &&
      feed.status.matchId;
    if (!id) {
      this.mapRequest = undefined;
      return;
    }
    const previous = this.mapRequest;
    if (previous?.matchId === id && (previous.map || Date.now() < previous.retryAt)) return;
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
      if (map) this.mapRequest.map = map;
      else this.mapRequest.retryAt = Date.now() + retryDelay;
    });
  }

  async getMatchMap(matchId: string): Promise<DesktopMatchMap | null> {
    const current = this.mapRequest;
    if (current?.matchId !== matchId) return null;
    const map = await current.result;
    if (!map || current !== this.mapRequest) return null;
    const preview = await readMapPreview(matchId);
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

  async orderProduction(order: ProductionOrder): Promise<ProductionResult> {
    return this.sendOrder<ProductionReason>('/v1/production', order, COMMAND_TIMEOUT_MS);
  }

  async orderHud(order: HudOrder): Promise<HudOrderResult> {
    return this.sendOrder<HudOrderReason>('/v1/hud-action', order, COMMAND_TIMEOUT_MS);
  }

  async orderUnit(order: UnitOrder): Promise<UnitOrderResult> {
    return this.sendOrder<UnitOrderReason>('/v1/unit-command', order);
  }

  // A bot can start before the game does. Consume the request on the first
  // ready reading so later polls won't undo a manual change.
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
            const current = this.current;
            if (
              !this.stopped &&
              current.connection === 'connected' &&
              current.sound?.state === 'ready' &&
              current.sound.sessionId === sound.sessionId
            ) {
              this.soundRevision++;
              this.current = { ...current, sound };
              this.onChange(this.current);
            }
            return null;
          }
        } else {
          const failure = (await response.json()) as { reason?: SoundFailure };
          if (failure.reason) return failure.reason;
        }
      }
    } catch {
      // A later poll can confirm the setting if the bridge did not reply.
    }
    return 'request_failed';
  }

  async orderNativeUnit(order: NativeUnitRequest, signal: AbortSignal): Promise<NativeUnitResult> {
    const path = 'unitMove' in order ? '/v1/move' : '/v1/native-unit-command';
    const token = this.control.token(order.matchId);
    if (!token) return { ok: false, reason: 'control_lost' };
    try {
      const response = await fetch(`${BRIDGE_URL}${path}`, {
        method: 'POST',
        redirect: 'error',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-RA3-Control': token },
        body: JSON.stringify(order),
        signal: AbortSignal.any([signal, AbortSignal.timeout(COMMAND_TIMEOUT_MS)]),
      });
      if (response.status === 204) return { ok: true };
      if (response.headers.get('content-type')?.startsWith('application/json')) {
        const { reason } = (await response.json()) as { reason?: NativeUnitFailure };
        if (reason === 'control_lost') this.control.reject(token, reason);
        if (reason) return { ok: false, reason };
      }
    } catch {
      // The game may have accepted the command before its receipt was lost.
    }
    return { ok: false, reason: 'request_failed' };
  }

  private async sendOrder<Reason extends string>(
    path: '/v1/production' | '/v1/unit-command' | '/v1/hud-action',
    order: ProductionOrder | UnitOrder | HudOrder,
    timeout = REQUEST_TIMEOUT_MS,
  ): Promise<OrderResult<Reason | 'control_lost'>> {
    const token = this.control.token(order.matchId);
    if (!token) return { ok: false, reason: 'control_lost' };
    try {
      const response = await fetch(`${BRIDGE_URL}${path}`, {
        method: 'POST',
        redirect: 'error',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-RA3-Control': token },
        body: JSON.stringify(order),
        signal: AbortSignal.timeout(timeout),
      });
      if (response.headers.get('content-type')?.startsWith('application/json')) {
        if (response.ok) {
          const receipt = (await response.json()) as { sequence: number };
          if (Number.isSafeInteger(receipt.sequence) && receipt.sequence > 0) return { ok: true, receipt };
        } else {
          const failure = (await response.json()) as { reason?: Reason };
          if (failure.reason === 'control_lost') this.control.reject(token, 'control_lost');
          if (failure.reason) return { ok: false, reason: failure.reason };
        }
      }
    } catch {
      // The snapshot remains authoritative when delivery is uncertain.
    }
    return { ok: false, reason: 'request_failed' };
  }

  private async poll(): Promise<void> {
    const controller = new AbortController();
    const started = performance.now();
    const soundRevision = this.soundRevision;
    this.controller = controller;
    try {
      const feed = await readFeed(controller.signal);
      if (!this.stopped) {
        if (
          soundRevision !== this.soundRevision &&
          feed.connection === 'connected' &&
          feed.sound?.state === 'ready' &&
          this.current.connection === 'connected' &&
          this.current.sound?.state === 'ready' &&
          this.current.sound.sessionId === feed.sound.sessionId
        ) {
          feed.sound = this.current.sound;
        }
        this.current = feed;
        this.refreshMap(feed);
        if (feed.connection === 'connected') {
          const id = feed.status.gamePhase === 'in_match' ? feed.status.matchId : null;
          this.control.observe(id);
          feed.mapReady = !!id && this.matchMap?.matchId === id;
        }
        await this.onChange(feed, Math.round(performance.now() - started));
        if (this.waitingForSound) this.enableBackgroundSoundWhenReady();
      }
    } finally {
      this.controller = undefined;
      if (!this.stopped) {
        this.timer = setTimeout(() => void this.poll(), POLL_INTERVAL_MS);
      }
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
