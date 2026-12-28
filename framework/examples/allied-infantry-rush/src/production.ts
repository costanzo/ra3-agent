import { budget, canAfford, propose, type CommandResult, type Snapshot, type UnitKind } from '@ra3-agent/sdk';
import { rush } from './config';

const kinds = ['attack_dog', 'peacekeeper', 'javelin'] as const;
const limit = {
  attack_dog: 1,
  peacekeeper: rush.wave.peacekeeper * rush.waves,
  javelin: rush.wave.javelin * rush.waves,
};

// Count purchases across the match. A casualty never opens another slot in the budget.
export class Training {
  private readonly purchases = new Map<string, UnitKind>();
  private readonly seen = new Map<string, UnitKind>();
  private readonly refused = new Set<string>();
  private draining = false;

  feedback({ id, action, status, retryable }: CommandResult) {
    if (
      action.type !== 'train' ||
      action.task?.id !== 'rush-train' ||
      (action.kind !== 'attack_dog' && action.kind !== 'peacekeeper' && action.kind !== 'javelin')
    )
      return;
    if (status === 'rejected' || (status === 'skipped' && retryable === false)) {
      this.refused.add(action.buildingId + '/' + action.kind);
      this.purchases.delete(id);
    } else if (status !== 'skipped') {
      // A submitted order may become unknown and then confirmed under the same ID.
      this.purchases.set(id, action.kind);
    }
  }

  step(frame: Snapshot, built: boolean) {
    for (const unit of frame.units) this.seen.set(unit.id, unit.kind);
    const { economy, producers } = frame;
    if (
      !economy.complete ||
      economy.credits === null ||
      economy.inFlight ||
      producers.some(p => !p.queue || p.queue.includes(null))
    )
      return { finished: false };

    const count = (kind: UnitKind) =>
      Math.max(
        [...this.purchases.values()].filter(k => k === kind).length,
        [...this.seen.values()].filter(k => k === kind).length +
          producers.reduce((n, p) => n + p.queue!.filter(k => k === kind).length, 0),
      );
    const total = { attack_dog: count('attack_dog'), peacekeeper: count('peacekeeper'), javelin: count('javelin') };
    const missing = kinds.filter(k => total[k] < limit[k]);
    const possible = (p: Snapshot['producers'][number], k: UnitKind) =>
      p.costs[k] !== undefined && !this.refused.has(p.id + '/' + k) && canAfford(economy, p.costs[k]!);
    const queued = producers.some(p => p.queue!.length);
    const lost =
      frame.constructionComplete &&
      !frame.structures.some(b => b.kind === 'barracks') &&
      (built || (!frame.yards.length && !frame.deployment?.length));
    const exhausted =
      budget(economy).available === 0 ||
      (producers.length > 0 && producers.every(p => p.available && !missing.some(k => possible(p, k))));
    if (lost) return { finished: true };
    if (!queued && (!missing.length || (exhausted && (built || producers.length > 0)))) {
      // Native queues can clear a sample before the last recruit appears.
      if (!this.draining) {
        this.draining = true;
        return { finished: false };
      }
      return { finished: true };
    }
    this.draining = false;
    if (!frame.capabilities.canTrain) return { finished: false };

    // Prefer one line per role. A spare producer can finish the other role in this wave.
    const wave =
      1 +
      Math.min(Math.floor(total.peacekeeper / rush.wave.peacekeeper), Math.floor(total.javelin / rush.wave.javelin));
    const due = missing.filter(k => k === 'attack_dog' || total[k] < wave * rush.wave[k]);
    const idle = producers.filter(p => p.available && !p.queue!.length);
    const candidates = idle.flatMap(producer => {
      const preferred = producer === producers[0] ? 'peacekeeper' : 'javelin';
      return missing
        .filter(k => possible(producer, k))
        .map(kind => ({
          producer,
          kind,
          rank: kind === 'attack_dog' ? 0 : !due.includes(kind) ? 3 : kind === preferred ? 1 : 2,
        }));
    });
    const best = candidates.sort((a, b) => a.rank - b.rank)[0];
    if (!best || (best.rank === 3 && queued)) return { finished: false };
    return {
      finished: false,
      action: propose(
        frame,
        'rush-train',
        { type: 'train', count: 1, kind: best.kind, buildingId: best.producer.id },
        { source: 'train/' + best.kind, priority: 90 },
      ),
    };
  }
}
