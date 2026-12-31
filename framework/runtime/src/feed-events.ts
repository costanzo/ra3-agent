import type { components } from '../../../contracts/generated/openapi';
import type { Feed, Snapshot } from './feed';

type Schema = components['schemas'];
type Ally = Schema['AllySnapshot'];
type Enemy = Schema['EnemySnapshot'];
export type StreamFeed = Extract<Feed, { connection: 'connected' }> & { mapReady: boolean };

const events = new Set<string>([
  'init',
  'status',
  'sound',
  'map_ready',
  'snapshot',
  'snapshot_delta',
  'tick',
  'snapshot_stale',
  'match_end',
] satisfies Schema['FeedEventName'][]);

// A bad reference must invalidate the entire event, never just one player or unit.
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid Bridge event or missing baseline');
}

function reference<T>(base: T[] | null | undefined, index: number): T {
  check(base && Number.isSafeInteger(index) && index >= 0 && index < base.length);
  return base[index];
}

function rows<T extends Schema['Unit'] | Schema['Building']>(base: T[] | undefined, next: (T | number)[]): T[] {
  return next.map(row => {
    if (typeof row === 'number') return reference(base, row);
    check(row && typeof row.typeId === 'string' && row.position);
    return row;
  });
}

function forces<T extends Ally | Enemy>(base: T, patch: Schema['ForceChanges']): T {
  const next = { ...base };
  if (patch.unitCount !== undefined) next.unitCount = patch.unitCount;
  if (patch.buildingCount !== undefined) next.buildingCount = patch.buildingCount;
  if (patch.units !== undefined) next.units = rows(base.units, patch.units);
  if (patch.buildings !== undefined) next.buildings = rows(base.buildings, patch.buildings);
  return next;
}

function friendly<T extends Ally>(base: T, patch: Schema['FriendlyChanges']): T {
  const next = forces(base, patch);
  if (patch.player !== undefined) next.player = patch.player;
  if (patch.credits !== undefined) {
    check(patch.player === undefined && (patch.credits === null || Number.isInteger(patch.credits)));
    next.player = { ...base.player, credits: patch.credits };
  }
  if (patch.unitRoster === null) delete next.unitRoster;
  else if (patch.unitRoster !== undefined) next.unitRoster = patch.unitRoster;
  return next;
}

function applyDelta(base: Snapshot | null, patch: Schema['SnapshotDelta']): Snapshot {
  check(
    base && base.matchId === patch.matchId && base.sequence === patch.baseSequence && patch.sequence > base.sequence,
  );
  const next = friendly(base, patch);
  next.sequence = patch.sequence;
  next.capturedAt = patch.capturedAt;
  next.freshness = patch.freshness;
  if (patch.mapBuildingCount !== undefined) next.mapBuildingCount = patch.mapBuildingCount;
  if (patch.mapBuildings !== undefined) next.mapBuildings = rows(base.mapBuildings, patch.mapBuildings);
  if (patch.allies !== undefined) {
    next.allies =
      patch.allies?.map(side => ('base' in side ? friendly(reference(base.allies, side.base), side) : side)) ?? null;
  }
  if (patch.enemies !== undefined) {
    next.enemies =
      patch.enemies?.map(side => ('base' in side ? forces(reference(base.enemies, side.base), side) : side)) ?? null;
  }
  return next;
}

// SSE event names identify the main change. Apply the complete envelope atomically,
// including concurrent changes to status, sound, terrain availability and telemetry.
export function applyFeedEvent(previous: StreamFeed | undefined, event: string, data: unknown): StreamFeed {
  check(events.has(event) && data && typeof data === 'object' && !Array.isArray(data));
  const change = data as Schema['FeedEvent'];
  if (event === 'init') {
    previous = undefined;
    check(change.snapshot !== undefined && change.snapshotReason !== undefined && change.delta === undefined);
  } else {
    check(previous);
    if (event === 'sound') check(change.sound);
    if (event === 'map_ready') check(change.mapReady !== undefined);
    if (event === 'snapshot') check(change.snapshot !== undefined);
    if (event === 'status') check(change.status || change.snapshotReason !== undefined);
    if (event === 'match_end') check(change.status?.matchId === null);
    if (event === 'snapshot_stale') check(change.status?.snapshotState === 'stale');
  }
  const status = change.status === undefined ? previous?.status : change.status;
  const sound = change.sound === undefined ? previous?.sound : change.sound;
  check(status && (status.source === 'native' || status.source === 'demo'));
  check(sound && (sound.state === 'ready' || sound.state === 'unavailable'));
  const inMatch = status.gamePhase === 'in_match';
  check(inMatch || ['waiting_for_game', 'unknown', 'menu', 'loading'].includes(status.gamePhase));
  check(inMatch ? typeof status.matchId === 'string' && status.matchId.length > 0 : status.matchId === null);
  const base =
    previous?.status.matchId === status.matchId && previous?.status.source === status.source ? previous : undefined;
  const mapReady = change.mapReady === undefined ? (base?.mapReady ?? false) : change.mapReady;
  check(typeof mapReady === 'boolean' && (!mapReady || inMatch));
  if (!previous) check(change.mapReady !== undefined);
  const prior = base?.snapshot ?? null;
  let snapshot = change.snapshot === undefined ? prior : change.snapshot;
  if (change.delta !== undefined) {
    check(change.snapshot === undefined && (event === 'snapshot_delta' || event === 'tick'));
    snapshot = applyDelta(prior, change.delta);
  } else if (event === 'snapshot_delta' || event === 'tick') {
    throw new Error('Missing Bridge snapshot delta');
  }
  if (snapshot !== null) {
    check(
      inMatch &&
        snapshot.matchId === status.matchId &&
        Number.isSafeInteger(snapshot.sequence) &&
        snapshot.sequence > 0 &&
        (!prior || snapshot.sequence >= prior.sequence) &&
        Number.isFinite(Date.parse(snapshot.capturedAt)) &&
        snapshot.player &&
        Array.isArray(snapshot.units),
    );
    // Expiry may be triggered by a timer or an unresponsive game without a new sample.
    if (snapshot === prior && status.snapshotState === 'stale' && snapshot.freshness === 'fresh') {
      snapshot = { ...snapshot, freshness: 'stale' };
    }
    check(
      (snapshot.freshness === 'fresh' || snapshot.freshness === 'stale') && snapshot.freshness === status.snapshotState,
    );
  } else {
    check(status.snapshotState === 'pending');
  }
  const snapshotReason =
    change.snapshotReason !== undefined ? change.snapshotReason : base && !snapshot ? base.snapshotReason : null;
  check(!(snapshot && snapshotReason));
  return { connection: 'connected', status, sound, mapReady, snapshot, snapshotReason };
}
