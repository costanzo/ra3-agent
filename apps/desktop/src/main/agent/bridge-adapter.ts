import type { Feed, NativeUnitFailure, UnitOrderReason } from '../../feed';
import type { BridgeClient } from '../bridge-client';
import type { Intent, Submission } from './commands';
import type { Frame, Soldier } from './world';

const MAX_SAMPLE_AGE_MS = 2500;
const SQUAD_TYPES = new Set(['Peacekeeper', 'JavelinSoldier', '0x139CBC97', '0x9C5D3BB8']);

export function readFrame(feed: Feed, now: number, nativeAvailable: boolean): Frame {
  if (feed.connection !== 'connected') return { matchId: null, world: null, reason: 'disconnected' };
  const { status, snapshot } = feed;
  const matchId = status.matchId;
  if (status.gamePhase !== 'in_match' || !matchId) return { matchId: null, world: null, reason: 'not_in_match' };
  if (!snapshot || snapshot.matchId !== matchId) return { matchId, world: null, reason: 'waiting_for_snapshot' };
  const capturedAt = Date.parse(snapshot.capturedAt);
  if (snapshot.freshness === 'stale' || !Number.isFinite(capturedAt) || now - capturedAt >= MAX_SAMPLE_AGE_MS) {
    return { matchId, world: null, reason: 'stale' };
  }

  const demo = status.source === 'demo';
  const soldiers = new Map<string, Soldier>();
  for (const unit of snapshot.units) {
    if (!SQUAD_TYPES.has(unit.typeId) || unit.containment) continue;
    const id = demo ? unit.control?.instanceId : unit.nativeId?.toString();
    const control = demo ? unit.control : unit.nativeControl;
    if (id && control) {
      soldiers.set(id, { id, position: unit.position, health: unit.health ?? undefined, stance: control.stance });
    }
  }
  const visibleEnemies = (snapshot.enemies ?? []).flatMap(enemy => enemy.units
    .filter(unit => unit.localVisibility === 'visible' && !unit.containment)
    .map(unit => ({ position: unit.position, health: unit.health ?? undefined })));
  return {
    matchId,
    world: { matchId, sequence: snapshot.sequence, capturedAt, soldiers, visibleEnemies },
    canControl: demo || (nativeAvailable && status.buildSupport === 'supported' && soldiers.size > 0),
  };
}

export async function sendIntent(
  client: Pick<BridgeClient, 'feed' | 'orderUnit' | 'orderNativeUnit'>, intent: Intent,
  now: number, nativeAvailable: boolean,
): Promise<Submission> {
  const { feed } = client;
  if (feed.connection !== 'connected') return { kind: 'busy' };
  const frame = readFrame(feed, now, nativeAvailable);
  if (!frame.world || frame.matchId !== intent.matchId || frame.world.sequence !== intent.sequence
    || !frame.world.soldiers.has(intent.unitId)) return { kind: 'busy' };
  if (!frame.canControl) return { kind: 'unavailable' };
  const { action, matchId, unitId } = intent;
  const stance = { type: 'set_stance', stance: 'hold_ground' } as const;
  if (feed.status.source === 'demo') {
    const result = await client.orderUnit({ matchId, unitId, action: action.type === 'move' ? action : stance });
    return result.ok ? { kind: 'submitted', sequence: result.receipt.sequence } : failure(result.reason);
  }
  const id = Number(unitId);
  const request = action.type === 'move'
    ? { matchId, unitMove: { unitId: id, direction: action.direction } }
    : { matchId, unitId: id, action: stance };
  const result = await client.orderNativeUnit(request, new AbortController().signal);
  return result.ok ? { kind: 'submitted' } : failure(result.reason);
}

function failure(reason: NativeUnitFailure | UnitOrderReason): Submission {
  switch (reason) {
    case 'input_busy':
    case 'snapshot_unavailable':
    case 'match_changed': return { kind: 'busy' };
    case 'command_unsupported_match':
    case 'unsupported_source': return { kind: 'unavailable' };
    case 'request_failed':
    case 'command_unconfirmed': return { kind: 'unknown' };
    default: return { kind: 'rejected' };
  }
}
