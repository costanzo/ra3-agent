import type { Action, Behavior, CommandResult, Location, Point, Snapshot, Structure } from './index';
import { distance } from './resources';
import { canAfford } from './economy';
import { waitForPlacement } from './debug';
import { placementCandidates, type Plot, type SiteCandidate } from './placement';

export interface BuildStep {
  readonly id: string;
  readonly kind: Structure;
  readonly count?: number;
  readonly requires?: readonly string[];
  readonly position?: Location;
  readonly near?: Point;
  readonly yardId?: string;
  /** Queue normally, then let the player choose the actual site in game. */
  readonly manualPlacement?: boolean;
  /** Share between successive orders for the same automatic expansion task. */
  readonly placementRecovery?: PlacementRecovery;
}

export type BuildState =
  | 'waiting_for_snapshot'
  | 'waiting_for_yard'
  | 'waiting_for_queue'
  | 'waiting_for_funds'
  | 'waiting_for_tech'
  | 'waiting_for_prerequisite'
  | 'no_site'
  | 'building'
  | 'ready_to_build'
  | 'ready_to_place'
  | 'waiting_for_placement'
  | 'submitted'
  | 'unknown'
  | 'rejected'
  | 'cancelled'
  | 'complete';

export interface BuildProgress {
  readonly state: BuildState;
  readonly stepId?: string;
  readonly number?: number;
  readonly position?: Location;
  readonly reason?: string;
}

type OrderAction = Extract<Action, { type: 'build' | 'place' }>;
interface Job {
  step: BuildStep;
  number: number;
  site?: Location;
  yard?: string;
  rejected: Location[];
  lastPlacementAt?: number;
  placed?: boolean;
  proposal?: OrderAction;
  proposalSequence?: number;
  pending?: string;
  queued?: boolean;
  failure?: string;
}

const sameSite = (a: Point, b: Point) => distance(a, b) <= 75;
const normalAttempts = 3;
const recoveryAttempts = 3;
const recoveryIntervalMs = 1000;

function unitPositions(input: Snapshot) {
  return [...input.observedUnits.filter(u => !u.contained), ...input.units, ...input.enemies]
    .filter(u => (u.health?.current ?? 1) > 0)
    .map(u => u.position);
}

/** The scheduler remembers refused commands for the match, even after a successful rebuild. */
export class PlacementRecovery {
  private match?: string;
  private readonly sites = new Map<string, Location[]>();

  rejected(match: string, yard: string, kind: Structure): readonly Location[] {
    if (match !== this.match) {
      this.sites.clear();
      this.match = match;
    }
    return this.sites.get(kind + ':' + yard) ?? [];
  }

  record(match: string, yard: string, kind: Structure, site: Location) {
    this.sites.set(kind + ':' + yard, [...this.rejected(match, yard, kind), site]);
  }
}

/** A per-match sequence. Each existing structure can satisfy at most one job. */
export class BuildOrder implements Behavior {
  private readonly jobs: Job[] = [];
  private readonly cancelled = new Set<string>();
  private readonly matched = new Map<Job, Point>();
  private readonly clearing = new Map<string, Structure>();
  private match?: string;
  private sequence = -1;
  private active?: Job;
  private progress: BuildProgress = { state: 'waiting_for_snapshot' };
  private sites: SiteCandidate[] = [];

  constructor(
    steps: readonly BuildStep[],
    private readonly reserved: readonly Plot[] = [],
  ) {
    const ids = new Set<string>();
    for (const step of steps) {
      const count = step.count ?? 1;
      if (
        !step.id?.trim() ||
        ids.has(step.id) ||
        !Number.isSafeInteger(count) ||
        count < 1 ||
        count > 128 ||
        step.requires?.some(id => !ids.has(id)) ||
        (step.position && count !== 1) ||
        (step.position && ![step.position.x, step.position.y, step.position.z].every(Number.isFinite)) ||
        (step.near && ![step.near.x, step.near.y].every(Number.isFinite))
      )
        throw new Error('无效的建造步骤 ' + step.id);
      ids.add(step.id);
      for (let number = 1; number <= count; number++) this.jobs.push({ step, number, rejected: [] });
    }
  }

  get status() {
    return this.progress;
  }
  get candidates(): readonly SiteCandidate[] {
    return this.sites;
  }
  get committed() {
    return !!(this.active?.queued || this.active?.pending);
  }

  cancel(id: string) {
    if (!this.jobs.some(j => j.step.id === id)) return false;
    this.cancelled.add(id);
    return true;
  }

  resume(id: string) {
    if (!this.cancelled.delete(id)) return false;
    for (const job of this.jobs) {
      if (job.step.id === id && !job.pending && !job.placed) {
        job.queued = false;
        job.proposal = undefined;
      }
    }
    return true;
  }

  private set(state: BuildState, reason?: string) {
    this.progress = {
      state,
      stepId: this.active?.step.id,
      number: this.active?.number,
      position: this.active?.site,
      reason,
    };
    return undefined;
  }

  onCommandResult({ action, id, sequence, status, reason, retryable }: CommandResult) {
    if (action.type !== 'build' && action.type !== 'place') return;
    const job = this.jobs.find(j => j.pending === id) ?? this.active;
    const p = job?.proposal;
    if (
      !job ||
      !p ||
      (job.pending && job.pending !== id) ||
      (sequence !== undefined && sequence !== job.proposalSequence) ||
      p.kind !== action.kind ||
      p.type !== action.type ||
      p.buildingId !== action.buildingId ||
      distance(p.position, action.position) > 1
    )
      return;
    if (status === 'submitted' || status === 'unknown') {
      job.pending = id;
      this.set(status, reason);
      return;
    }
    job.pending = undefined;
    job.proposal = undefined;
    if (status === 'confirmed' && action.type === 'build') job.queued = true;
    if (status === 'confirmed' && action.type === 'place') job.placed = true;
    if (status === 'rejected') {
      if (action.type === 'place' && p.autoSite && action.autoSite) {
        job.rejected.push(action.position);
        job.step.placementRecovery?.record(this.match!, action.buildingId, action.kind, action.position);
        const limit = normalAttempts + (job.step.placementRecovery ? recoveryAttempts : 0);
        if (job.rejected.length < limit) return;
      }
      job.failure = reason ?? status;
    } else if (status === 'skipped' && retryable === false) job.failure = reason ?? status;
  }

  onStep(input: Snapshot): Action | undefined {
    if (input.matchId !== this.match) {
      if (this.match !== undefined) {
        this.cancelled.clear();
        this.matched.clear();
        this.clearing.clear();
        for (const job of this.jobs)
          Object.assign(job, {
            site: undefined,
            yard: undefined,
            rejected: [],
            pending: undefined,
            proposal: undefined,
            failure: undefined,
            queued: false,
            lastPlacementAt: undefined,
            placed: false,
          });
      }
      this.active = undefined;
      this.match = input.matchId;
      this.sequence = -1;
    }
    if (input.sequence <= this.sequence) return;
    this.sequence = input.sequence;
    this.sites = [];
    if (input.constructionComplete !== true) return this.set('waiting_for_snapshot');
    for (const [id, kind] of this.clearing) {
      const yard = input.yards.find(y => y.id === id);
      if (yard && !yard.queue.some(item => item.kind === kind)) this.clearing.delete(id);
    }
    // Keep confirmed completions across later losses. Never advance from a cleared queue alone.
    for (const job of this.jobs) {
      if (this.matched.has(job) || this.cancelled.has(job.step.id)) continue;
      this.active = job;
      const { step } = job;
      const missing = step.requires?.find(id => this.jobs.some(j => j.step.id === id && !this.matched.has(j)));
      if (missing) return this.set('waiting_for_prerequisite', missing);
      // An automatic candidate is only a suggestion for a manual placement.
      const target = step.manualPlacement ? step.position : (job.site ?? step.position);
      const existing = input.structures.find(
        b =>
          b.kind === step.kind &&
          (!target || sameSite(target, b.position)) &&
          ![...this.matched.values()].some(p => sameSite(p, b.position)),
      );
      if (existing) {
        // The structure can appear one sample before its queue entry clears.
        // Do not let the next plan adopt this same ready item as another building.
        const clearing =
          job.queued && job.yard && input.yards.find(y => y.id === job.yard)?.queue.some(q => q.kind === step.kind);
        // The economy takes over as soon as the opening completes. Its own
        // BuildOrder cannot see our clearing map when expanding to mine two.
        if (
          clearing &&
          (step.manualPlacement || step.placementRecovery || (step.kind === 'refinery' && job === this.jobs.at(-1)))
        ) {
          return this.set('waiting_for_queue', 'placement_observed');
        }
        this.matched.set(job, existing.position);
        // Placement can appear before the yard clears, even with ready=false. Only
        // retire a queue we observed for this job, never a new plan's existing order.
        if (clearing && job.yard) this.clearing.set(job.yard, step.kind);
        continue;
      }
      if (job.pending) return;
      if (job.placed) return this.set('waiting_for_queue', 'awaiting_structure');
      if (job.failure) return this.set('rejected', job.failure);
      const yardId = step.yardId ?? job.yard;
      const yard = input.yards.find(
        y => y.available && (!yardId || y.id === yardId) && y.costs[step.kind] !== undefined,
      );
      if (!input.capabilities.canBuild || !yard) return this.set('waiting_for_yard');
      if (this.clearing.has(yard.id)) return this.set('waiting_for_queue');
      const queued = yard.queue.find(item => item.kind === step.kind);
      if (queued) {
        job.queued = true;
        job.yard = yard.id;
      }
      if (!queued && job.queued) return this.set('waiting_for_queue', 'queue_disappeared');
      if (yard.queue.length && !queued) return this.set('waiting_for_queue');
      if (queued && !queued.ready) return this.set('building');
      if (queued && step.manualPlacement) {
        waitForPlacement(input, yard.id, step.kind);
        return this.set('waiting_for_placement');
      }
      if (!queued && yard.disabled?.includes(step.kind)) return this.set('waiting_for_tech');
      if (!queued && !canAfford(input.economy, yard.costs[step.kind]!)) return this.set('waiting_for_funds');
      const recovering = step.placementRecovery && job.rejected.length >= normalAttempts;
      if (recovering && job.proposal) {
        return this.set('waiting_for_queue', 'awaiting_placement_result');
      }
      if (
        recovering &&
        queued &&
        job.lastPlacementAt !== undefined &&
        input.capturedAt - job.lastPlacementAt < recoveryIntervalMs
      ) {
        return this.set('waiting_for_queue', 'placement_cooldown');
      }
      if (step.position) job.site = step.position;
      else {
        if (!yard.position || !input.terrain) return this.set('no_site', 'unknown');
        const reserved = [...this.reserved];
        for (const other of this.jobs) {
          if (other !== job && other.step.position && !this.cancelled.has(other.step.id) && !this.matched.has(other)) {
            reserved.push({ position: other.step.position, kind: other.step.kind });
          }
        }
        const rejected = step.placementRecovery?.rejected(input.matchId, yard.id, step.kind) ?? job.rejected;
        this.sites = placementCandidates(input, yard.position, step.kind, {
          near: step.near,
          reserved,
          rejected,
          unitPositions: recovering ? unitPositions(input) : undefined,
        });
        const chosen =
          this.sites.find(c => !c.reason && job.site && distance(c.position, job.site) < 1) ??
          this.sites.find(c => !c.reason);
        if (!chosen) return this.set('no_site', this.sites[0]?.reason ?? 'no_ore');
        job.site = chosen.position;
      }
      job.yard = yard.id;
      this.set(queued ? 'ready_to_place' : 'ready_to_build');
      const proposal: OrderAction = {
        type: queued ? 'place' : 'build',
        buildingId: yard.id,
        kind: step.kind,
        position: job.site,
        ...(!step.position && { autoSite: true }),
      };
      // Previews never receive command results or consume a placement attempt.
      if (input.mode === 'control') {
        if (queued) job.lastPlacementAt = input.capturedAt;
        job.proposalSequence = input.sequence;
        job.proposal = proposal;
      }
      return proposal;
    }
    this.active = undefined;
    this.set(this.jobs.some(j => this.cancelled.has(j.step.id) && !this.matched.has(j)) ? 'cancelled' : 'complete');
  }
}
