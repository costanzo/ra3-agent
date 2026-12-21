import type { components } from '../../../contracts/generated/openapi';

export type Status = components['schemas']['Status'];
export type Snapshot = components['schemas']['Snapshot'];
export type MatchMap = components['schemas']['MatchMap'];
export type DesktopMatchMap = MatchMap & { preview: ArrayBuffer | null };
export type CameraFocus = components['schemas']['CameraFocus'];
export type CameraFailure = components['schemas']['CameraFailure']['reason'] | 'request_failed';
export type HudOrder = components['schemas']['HudOrder'];
export type HudOrderReason = components['schemas']['HudFailure']['reason'] | 'input_busy' | 'request_failed';
export type HudOrderResult = OrderResult<HudOrderReason>;
export type Faction = components['schemas']['Faction'];
export type Protocol = components['schemas']['Protocol'];
export type SnapshotReason = components['schemas']['SnapshotUnavailable']['reason'];
export type SoundStatus = components['schemas']['SoundStatus'];
export type SoundSettings = components['schemas']['SoundSettings'];
export type SoundFailure = components['schemas']['SoundFailure']['reason'] | 'request_failed';
export type ProductionOrder = components['schemas']['ProductionOrder'];
export type ProductionReason = components['schemas']['ProductionFailure']['reason'] | 'request_failed';
export type UnitOrder = components['schemas']['UnitOrder'];
export type UnitOrderReason = components['schemas']['UnitOrderFailure']['reason'] | 'input_busy' | 'request_failed';
export type OrderResult<Reason extends string> =
  | { ok: true; receipt: components['schemas']['OrderReceipt'] }
  | { ok: false; reason: Reason | 'request_failed' };
export type ProductionResult = OrderResult<ProductionReason>;
export type UnitOrderResult = OrderResult<UnitOrderReason>;
export type NativeMoveRequest = components['schemas']['NativeUnitMoveRequest'];
export type NativeUnitOrder = components['schemas']['NativeUnitOrder'];
export type NativeAbility = components['schemas']['NativeAbility'];
export type NativeAbilityTarget = components['schemas']['NativeAbilityTarget'];
export type NativeUnitRequest = NativeMoveRequest | NativeUnitOrder;
export type NativeUnitFailure = components['schemas']['InputFailure']['reason'] | 'request_failed';
export type NativeUnitResult = { ok: true } | { ok: false; reason: NativeUnitFailure };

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
