export type Direction = 'up' | 'down' | 'left' | 'right';
export type Position = Readonly<{ x: number; y: number }>;
export type Health = Readonly<{ current: number; max: number }>;

export interface Soldier {
  readonly id: string;
  readonly position: Position;
  readonly health?: Health;
  readonly stance?: 'aggressive' | 'guard' | 'hold_ground' | 'hold_fire';
}

export interface WorldView {
  readonly matchId: string;
  readonly sequence: number;
  readonly capturedAt: number;
  readonly soldiers: ReadonlyMap<string, Soldier>;
  readonly visibleEnemies: readonly { readonly position: Position; readonly health?: Health }[];
}

export type Frame =
  | { matchId: string; world: WorldView; canControl: boolean }
  | {
      matchId: string | null;
      world: null;
      reason: 'disconnected' | 'not_in_match' | 'waiting_for_snapshot' | 'stale';
    };
