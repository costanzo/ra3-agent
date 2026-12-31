import type { components } from '../../../contracts/generated/openapi';

// The host stops making decisions before the Launcher marks a cached sample stale.
export const MAX_SAMPLE_AGE_MS = 2500;

export type Status = components['schemas']['Status'];
export type Snapshot = components['schemas']['Snapshot'];
export type MatchMap = components['schemas']['MatchMap'];
export type DesktopMatchMap = MatchMap & { preview: ArrayBuffer | null };
export type CameraFocus = components['schemas']['CameraFocus'];
export type CameraFailure = components['schemas']['CameraFailure']['reason'] | 'request_failed';
export type Faction = components['schemas']['Faction'];
export type Protocol = components['schemas']['Protocol'];
export type SnapshotReason = components['schemas']['SnapshotUnavailable']['reason'];
export type SoundStatus = components['schemas']['SoundStatus'];
export type SoundSettings = components['schemas']['SoundSettings'];
export type SoundFailure = components['schemas']['SoundFailure']['reason'] | 'request_failed';
export type BuildingOrder = components['schemas']['BuildingOrder'];
export type PlayerOrder = components['schemas']['PlayerOrder'];
export type UnitOrder = components['schemas']['UnitOrder'];
export type Order = UnitOrder | BuildingOrder | PlayerOrder;
export type OrderReason = components['schemas']['OrderFailure']['reason'] | 'request_failed';
export type OrderReceipt = components['schemas']['OrderReceipt'];
export type OrderResult = { ok: true; receipt: OrderReceipt } | { ok: false; reason: OrderReason };
export type NativeAbility = components['schemas']['NativeAbility'];
export type AbilityTarget = components['schemas']['AbilityTarget'];

export type Feed =
  | { connection: 'connecting' }
  | { connection: 'disconnected' }
  | {
      connection: 'connected';
      status: Status;
      mapReady?: boolean;
      sound: SoundStatus | null;
      snapshot: Snapshot | null;
      snapshotReason: SnapshotReason | 'temporarily_unavailable' | null;
    };
