import type { Snapshot, Structure, TrainableKind } from './index';

export interface ProductionItem {
  /** Stable queue identity when supplied by the source. Never inferred from the position or product. */
  readonly id?: string;
  readonly typeId: string;
  readonly kind?: TrainableKind | Structure;
  readonly name: string | null;
  readonly progress: number | null;
  readonly state?: 'queued' | 'producing' | 'paused' | 'waiting_for_funds' | 'ready_to_place';
}

export type QueueOrder = { type: 'pause' | 'resume' | 'cancel'; itemId: string };

export function validItemId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
}

/** Only Demo exposes queue operations. A product or position alone never identifies a job. */
export function queueTarget(
  view: { source?: Snapshot['source']; buildings?: Snapshot['buildings'] },
  buildingId: string,
  order: QueueOrder,
  queue: Snapshot['producers'][number]['queue'] | undefined,
) {
  if (view.source !== 'demo' || !validItemId(order.itemId) || !queue?.length) return;
  const buildings = view.buildings?.filter(b => b.ownership === 'local' && b.id === buildingId);
  if (buildings?.length !== 1) return;
  const items = buildings[0].productionQueue;
  if (!items || items.length !== queue.length || items.length > 50) return;
  const ids = new Set<string>();
  for (const [i, item] of items.entries()) {
    if (
      !validItemId(item.id) ||
      ids.has(item.id) ||
      !item.typeId ||
      item.kind !== queue[i] ||
      (i > 0 && item.state !== 'queued')
    )
      return;
    ids.add(item.id);
  }
  const head = items[0];
  if (head.id !== order.itemId) return;
  const active = head.state === 'producing' || head.state === 'waiting_for_funds';
  const paused = head.state === 'paused';
  if (
    (order.type === 'pause' && active) ||
    (order.type === 'resume' && paused) ||
    (order.type === 'cancel' && (active || paused))
  )
    return head;
}

export function availableQueueTarget(snapshot: Snapshot, buildingId: string, order: QueueOrder) {
  if (!snapshot.capabilities.canTrain || !snapshot.economy.complete) return;
  const producer = snapshot.producers.find(p => p.id === buildingId);
  if (producer?.available) return queueTarget(snapshot, buildingId, order, producer.queue);
}
