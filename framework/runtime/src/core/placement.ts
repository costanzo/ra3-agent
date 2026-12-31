import type { Location, Snapshot } from '../../../sdk/src';
import type { ConstructionIntent, Submission, WorldView } from './contracts';

export function validWorldPoint(value: { x?: unknown; y?: unknown; z?: unknown }): value is Location {
  return [value.x, value.y, value.z].every(
    coordinate => typeof coordinate === 'number' && Number.isFinite(coordinate) && Math.abs(coordinate) <= 65536,
  );
}

type Place = Extract<ConstructionIntent['action'], { type: 'place' }>;
const observationRadius = 75;
const stableQueueMs = 1000;
const alternateDistance = 60;

export function buildingBlocked(blocked: ReadonlySet<string>, id: string, placement = false) {
  return (
    blocked.has('production') || blocked.has('building:' + id) || (!placement && blocked.has('non-placement:' + id))
  );
}

export function queueDetails(buildings: Snapshot['buildings'] | undefined, id: string) {
  return buildings?.find(b => b.ownership === 'local' && b.id === id)?.productionQueue;
}

// null is an observed empty queue. Missing or conflicting details are not evidence of clearance.
function observedHead(world: WorldView, id: string) {
  const queue = world.construction?.yards.get(id)?.queue;
  const details = queueDetails(world.buildings, id);
  if (!queue || queue.length > 1 || details === null || (details && details.length !== queue.length)) return;
  if (!queue.length) return null;
  const { kind, ready } = queue[0];
  const item = details?.[0];
  if (!kind || (item && (item.kind !== kind || (item.state === 'ready_to_place') !== ready))) return;
  return { kind, ready, id: item?.id };
}

/** A place order spends no more credits. Only its original yard needs quarantine after timeout. */
export class PlacementWatch {
  private readonly matchId: string;
  private readonly playerId?: number;
  private readonly itemId?: string;
  private sequence: number;
  private samples?: { first: number; last: number };
  private allowAlternate: boolean;

  constructor(
    world: WorldView,
    readonly buildingId: string,
    private readonly order: Place,
  ) {
    this.matchId = world.matchId;
    this.playerId = world.roster?.self.id;
    this.sequence = world.sequence;
    const head = observedHead(world, buildingId);
    this.itemId = head?.id;
    this.allowAlternate = head?.ready === true && head.kind === order.kind;
  }

  placed(world: WorldView) {
    const { kind, position } = this.order;
    return (
      world.roster?.self.id === this.playerId &&
      world.construction?.complete === true &&
      world.construction.owned.some(
        b => b.kind === kind && Math.hypot(b.position.x - position.x, b.position.y - position.y) <= observationRadius,
      )
    );
  }

  isolate(receipt: Submission | undefined, retry: boolean) {
    // A lost HTTP response alone never authorizes a second placement.
    this.allowAlternate &&= receipt?.kind === 'submitted' && !retry;
    if (receipt?.kind !== 'submitted') return;
    this.sequence = Math.max(this.sequence, (receipt.sequence ?? 0) - 1);
  }

  private get ready() {
    return !!this.samples && this.samples.last - this.samples.first >= stableQueueMs;
  }

  get reservation() {
    return (this.ready ? 'non-placement:' : 'building:') + this.buildingId;
  }

  permits(world: WorldView, next: Place) {
    const { kind, position } = this.order;
    return (
      this.ready &&
      this.sequence === world.sequence &&
      next.kind === kind &&
      Math.hypot(next.position.x - position.x, next.position.y - position.y) >= alternateDistance
    );
  }

  /** Release only when the original queue has cleared or moved on to another order. */
  resolved(world: WorldView | null) {
    const head = world ? observedHead(world, this.buildingId) : undefined;
    if (
      !world?.construction?.complete ||
      world.matchId !== this.matchId ||
      world.roster?.self.id !== this.playerId ||
      world.roster?.self.buildingsComplete === false ||
      head === undefined
    ) {
      this.samples = undefined;
      return false;
    }
    if (world.sequence <= this.sequence) return false;
    this.sequence = world.sequence;
    if (!head || head.kind !== this.order.kind || (this.itemId && head.id && head.id !== this.itemId)) return true;
    // Native queues can lack job IDs. Require fresh, consistent observations of the sole paid head.
    if (this.placed(world)) this.allowAlternate = false;
    if (!this.allowAlternate || !head.ready || head.id !== this.itemId) {
      this.samples = undefined;
      return false;
    }
    const now = world.capturedAt;
    if (!this.samples || now - this.samples.last > stableQueueMs || now <= this.samples.last)
      this.samples = { first: now, last: now };
    else this.samples.last = now;
    return false;
  }
}
