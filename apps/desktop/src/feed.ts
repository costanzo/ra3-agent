import type { components } from './generated/openapi';

export type Status = components['schemas']['Status'];
export type Snapshot = components['schemas']['Snapshot'];
export type SnapshotReason = components['schemas']['SnapshotUnavailable']['reason'];
export type SoundStatus = components['schemas']['SoundStatus'];
export type SoundSettings = components['schemas']['SoundSettings'];
export type SoundFailure = components['schemas']['SoundFailure']['reason'] | 'request_failed';
export type ProductionOrder = components['schemas']['ProductionOrder'];
export type ProductionReason = components['schemas']['ProductionFailure']['reason'] | 'request_failed';
export type UnitOrder = components['schemas']['UnitOrder'];
export type UnitOrderReason = components['schemas']['UnitOrderFailure']['reason'] | 'request_failed';
export type OrderResult<Reason extends string> =
  | { ok: true; receipt: components['schemas']['OrderReceipt'] }
  | { ok: false; reason: Reason | 'request_failed' };
export type ProductionResult = OrderResult<ProductionReason>;
export type UnitOrderResult = OrderResult<UnitOrderReason>;
export type ScreenMoveRequest = components['schemas']['ScreenMoveRequest'];
export type NativeMoveFailure = components['schemas']['InputFailure']['reason']
  | 'not_ready' | 'shortcut_unavailable' | 'cancelled' | 'timed_out' | 'request_failed';
export type NativeMoveResult =
  | { ok: true }
  | { ok: false; reason: NativeMoveFailure; clicksSent?: number };

export type Feed =
  | { connection: 'connecting' }
  | { connection: 'disconnected' }
  | {
      connection: 'connected';
      status: Status;
      sound: SoundStatus | null;
      snapshot: Snapshot | null;
      snapshotReason: SnapshotReason | 'temporarily_unavailable' | null;
    };

export interface DesktopApi {
  getFeed(): Promise<Feed>;
  onFeedChanged(callback: (feed: Feed) => void): () => void;
  setBackgroundSound(settings: SoundSettings): Promise<SoundFailure | null>;
  orderProduction(order: ProductionOrder): Promise<ProductionResult>;
  orderUnit(order: UnitOrder): Promise<UnitOrderResult>;
  pickNativeMove(matchId: string): Promise<NativeMoveResult>;
  cancelNativeMove(matchId: string): Promise<void>;
}

export const feedChannels = {
  get: 'ra3:feed:get',
  changed: 'ra3:feed:changed',
  sound: 'ra3:sound:set',
  production: 'ra3:production:order',
  unitOrder: 'ra3:unit:order',
  pickMove: 'ra3:native-move:pick',
  cancelMove: 'ra3:native-move:cancel',
} as const;

declare global {
  interface Window {
    ra3: DesktopApi;
  }
}
