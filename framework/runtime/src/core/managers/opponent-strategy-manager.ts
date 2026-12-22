import type { AgentManager, ReadyFrame, VisibleEnemy } from '../contracts';
import type { MapManager } from './map-manager';
import type { ThreatManager } from './threat-manager';

const PRESSURE_MIN_UNITS = 2;
const PRESSURE_MIN_SAMPLES = 3;
const PRESSURE_MIN_MS = 1500;
const MAX_SAMPLE_GAP_MS = 2500;

interface PressureStreak {
  readonly startedAt: number;
  readonly lastSeenAt: number;
  readonly samples: number;
}

type Pressure = 'none' | 'contact' | 'sustained';

interface ExpansionEvidence {
  readonly confirmedAt: number;
  readonly visibleYards: number;
}

export interface OpponentStrategyReport {
  readonly playerId: number;
  readonly pressure: Pressure;
  readonly baseId?: string;
  readonly nearbyUnits: number;
  readonly expansion?: ExpansionEvidence;
}

export class OpponentStrategyManager implements AgentManager {
  readonly id = 'opponents';
  private streaks = new Map<string, PressureStreak>();
  private readonly seenPlayers = new Set<number>();
  private readonly expansions = new Map<number, ExpansionEvidence>();
  private current: readonly OpponentStrategyReport[] = [];

  constructor(
    private readonly threats: ThreatManager,
    private readonly map: MapManager,
  ) {}

  onSnapshot({ world: { capturedAt, visibleEnemies } }: ReadyFrame): void {
    for (const enemy of visibleEnemies) {
      if (enemy.playerId !== undefined) this.seenPlayers.add(enemy.playerId);
    }
    const contacts = this.baseContacts(capturedAt);
    const yards = new Map<number, Set<string>>();
    for (const building of this.map.structures('enemy')) {
      if (!building.constructionYard || building.playerId === undefined) continue;
      const playerId = building.playerId;
      this.seenPlayers.add(playerId);
      let positions = yards.get(playerId);
      if (!positions) yards.set(playerId, (positions = new Set()));
      positions.add(`${building.position.x},${building.position.y}`);
    }
    for (const [playerId, positions] of yards) {
      if (positions.size >= 2 && !this.expansions.has(playerId)) {
        this.expansions.set(playerId, { confirmedAt: capturedAt, visibleYards: positions.size });
      }
    }

    this.current = [...this.seenPlayers]
      .sort((a, b) => a - b)
      .map(playerId => ({
        ...(contacts.get(playerId) ?? { playerId, pressure: 'none', nearbyUnits: 0 }),
        expansion: this.expansions.get(playerId),
      }));
  }

  reports(): readonly OpponentStrategyReport[] {
    return this.current;
  }

  underPressure(): boolean {
    return this.current.some(report => report.pressure === 'sustained');
  }

  private baseContacts(capturedAt: number): ReadonlyMap<number, OpponentStrategyReport> {
    const contacts = new Map<number, OpponentStrategyReport>();
    const nextStreaks = new Map<string, PressureStreak>();
    for (const { id: baseId, enemies } of this.threats.defensePriorities()) {
      const byPlayer = new Map<number, Set<string | VisibleEnemy>>();
      for (const enemy of enemies) {
        if (enemy.playerId === undefined) continue;
        let units = byPlayer.get(enemy.playerId);
        if (!units) byPlayer.set(enemy.playerId, (units = new Set()));
        units.add(enemy.id ?? enemy);
      }
      for (const [playerId, units] of byPlayer) {
        let pressure: Pressure = 'contact';
        if (units.size >= PRESSURE_MIN_UNITS) {
          const key = JSON.stringify([playerId, baseId]);
          const previous = this.streaks.get(key);
          const gap = previous ? capturedAt - previous.lastSeenAt : Infinity;
          const streak =
            previous && gap >= 0 && gap <= MAX_SAMPLE_GAP_MS
              ? { startedAt: previous.startedAt, lastSeenAt: capturedAt, samples: previous.samples + Number(gap > 0) }
              : { startedAt: capturedAt, lastSeenAt: capturedAt, samples: 1 };
          nextStreaks.set(key, streak);
          if (streak.samples >= PRESSURE_MIN_SAMPLES && capturedAt - streak.startedAt >= PRESSURE_MIN_MS)
            pressure = 'sustained';
        }
        const current = contacts.get(playerId);
        if (
          !current ||
          (current.pressure !== 'sustained' && pressure === 'sustained') ||
          (current.pressure === pressure && current.nearbyUnits < units.size)
        ) {
          contacts.set(playerId, { playerId, pressure, baseId, nearbyUnits: units.size });
        }
      }
    }
    this.streaks = nextStreaks;
    return contacts;
  }
}
