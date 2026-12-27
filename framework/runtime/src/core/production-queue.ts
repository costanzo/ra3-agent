import { queueTarget } from '../../../sdk/src/production-queue';
import type { QueueIntent, WorldView } from './contracts';

export function currentQueueTarget(world: WorldView, buildingId: string, order: QueueIntent['action']) {
  if (!world.production?.complete) return;
  const producer = world.production.producers.get(buildingId);
  const head = queueTarget(world, buildingId, order, producer?.queue);
  if (head && head.typeId === order.typeId && head.state === order.state) return head;
}

/** Confirm a transition only while the original job can still be identified. */
export function queueTransitionObserved(world: WorldView, buildingId: string, order: QueueIntent['action']) {
  if (!world.production?.complete || order.type === 'cancel') return false;
  const queue = world.production.producers.get(buildingId)?.queue;
  const type = order.type === 'pause' ? 'resume' : 'pause';
  const head = queueTarget(world, buildingId, { type, itemId: order.itemId }, queue);
  return !!head && head.typeId === order.typeId;
}
