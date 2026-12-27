import type { CommandFailure, Intent } from './commands';
import type { CommandUpdate } from '../../command-history';
import type { AgentMode } from './status';
import type { Frame, MatchInterruption, WorldView } from './world';
import type { GameEnd } from '../../../../sdk/src';
import type { AbilityManager } from '../managers/ability-manager';
import type { BaseManager } from '../managers/base-manager';
import type { BuildingManager } from '../managers/building-manager';
import type { CombatManager } from '../managers/combat-manager';
import type { EconomyManager } from '../managers/economy-manager';
import type { IntelManager } from '../managers/intel-manager';
import type { MapManager } from '../managers/map-manager';
import type { OpponentStrategyManager } from '../managers/opponent-strategy-manager';
import type { PathManager } from '../managers/path-manager';
import type { PlacementManager } from '../managers/placement-manager';
import type { TargetingManager } from '../managers/targeting-manager';
import type { ThreatManager } from '../managers/threat-manager';
import type { UnitManager } from '../managers/unit-manager';

export type ReadyFrame = Extract<Frame, { world: WorldView }>;

/** All hosted actions share the same readiness check, including a lone garrison. */
export function hasBotControls(frame: ReadyFrame) {
  return (
    frame.canControl ||
    frame.canTrain ||
    frame.canBuild ||
    !!frame.world.deployment?.size ||
    !!frame.world.maintenance?.size ||
    !!frame.world.evacuations?.length ||
    !!frame.world.selectableProtocols?.length ||
    !!frame.world.activatableProtocols?.length
  );
}

export interface TaskUnits {
  reserved(): ReadonlySet<string>;
  claim(unitId: string): boolean;
  release(unitId: string): void;
}

export interface FrameContext {
  readonly inFlight?: import('../../../../sdk/src').Commitment;
  readonly blockedTargets?: ReadonlySet<string>;
  readonly manualUnits?: ReadonlySet<string>;
  readonly frame: ReadyFrame;
  readonly mode: Exclude<AgentMode, 'paused'>;
  readonly units: TaskUnits;
  readonly observations: MatchObservations;
  canSubmit(intent: Intent): boolean;
  /** Hold this module's place in the action order until its frame-local result is ready. */
  defer<T>(work: Promise<T>, accept: (value: T) => void, reject: (error: unknown) => void): void;
}

export interface MatchObservations {
  readonly units: Pick<UnitManager, 'query'>;
  readonly map: Pick<MapManager, 'structures' | 'structuresNear' | 'navigationGrid'>;
  readonly intel: Pick<IntelManager, 'visibleNear' | 'lastSeen'>;
  readonly bases: Pick<BaseManager, 'threats'>;
  readonly threats: Pick<ThreatManager, 'baseCount' | 'defensePriorities'>;
  readonly opponents: Pick<OpponentStrategyManager, 'reports' | 'underPressure'>;
  readonly buildings: Pick<BuildingManager, 'yards' | 'lastCommand'>;
  readonly economy: Pick<EconomyManager, 'production' | 'powerMargin'>;
  readonly abilities: Pick<AbilityManager, 'protocol' | 'protocolPoints' | 'activeProtocols'>;
  readonly combat: Pick<CombatManager, 'assess'>;
  readonly path: Pick<PathManager, 'nextStep'>;
  readonly targeting: Pick<TargetingManager, 'select'>;
  readonly placement: Pick<PlacementManager, 'inspect' | 'rank'>;
}

export type SessionBoundary =
  | { type: 'match_end'; reason: NonNullable<GameEnd['reason']> }
  | { type: 'match_interrupted'; reason: MatchInterruption };

export interface AgentManager {
  readonly id: string;
  onStart?(matchId: string): void;
  onSnapshot?(frame: ReadyFrame): void;
  onResume?(): void;
  onInvalidate?(reason?: string): void;
  onSkipped?(intent: Intent): void;
  canControl?(frame: ReadyFrame): boolean;
  onFrame?(context: FrameContext): void;
  candidate?(frame: ReadyFrame): Intent | undefined;
  squadMemberships?(): readonly { id: string; memberIds: readonly string[] }[];
  onCommand?(intent: Intent, update: CommandUpdate): void;
  onTakeOver?(unitId: string, world: WorldView | null): void;
  onBuildingTakeOver?(buildingId: string): void;
  onFailure?(intent: Intent, failure: CommandFailure): 'observe' | void;
  onEnd?(boundary?: SessionBoundary): void;
}

export type BuiltinTask = 'squad' | 'scout' | 'construction' | 'reinforcement';
