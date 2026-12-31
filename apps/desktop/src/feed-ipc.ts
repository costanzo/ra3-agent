import type { Feed } from './feed';

// Only the host and its own preload exchange patches. A revision numbers one
// ordered batch, independent of game sequences (which restart with each match).
type Fields = Record<string, unknown>;
export type FeedBatch = { revision: number; feed: Feed } | { revision: number; patches: Fields[] };
export type WatchFeed = (callback: (batch: FeedBatch) => void) => () => void;

// The Runtime preserves identity for unchanged modules and rows. Only descend
// into player groups, never walk individual unit capabilities or production queues.
// Rows are objects, so null in a changed array can reuse the row at that index.
// The new array length is authoritative even when the last object disappeared.
export function feedPatch(previous: Fields, next: Fields): Fields {
  const patch: Fields = {};
  for (const [key, value] of Object.entries(next)) {
    const prior = previous[key];
    if (value === prior) continue;
    if (key === 'snapshot' && value && prior) {
      patch[key] = feedPatch(prior as Fields, value as Fields);
    } else if (Array.isArray(value) && Array.isArray(prior)) {
      patch[key] = value.map((row, i) => {
        if (row === prior[i]) return null;
        return prior[i] && (key === 'allies' || key === 'enemies') ? feedPatch(prior[i], row) : row;
      });
    } else patch[key] = value;
  }
  for (const key of Object.keys(previous)) if (!Object.hasOwn(next, key)) patch[key] = undefined;
  return patch;
}

function applyPatch<T extends Fields>(previous: T, patch: Fields): T {
  const next: Fields = { ...previous };
  for (const [key, value] of Object.entries(patch)) {
    const prior = previous[key];
    if (value === undefined) delete next[key];
    else if (key === 'snapshot' && value && prior) {
      next[key] = applyPatch(prior as Fields, value as Fields);
    } else if (Array.isArray(value) && Array.isArray(prior)) {
      next[key] = value.map((row, i) => {
        if (row === null) return prior[i];
        return prior[i] && (key === 'allies' || key === 'enemies') ? applyPatch(prior[i], row) : row;
      });
    } else next[key] = value;
  }
  return next as T;
}

// Each listener starts with its own baseline, including after page reload.
// A gap must never turn a partial patch into a complete new game state.
export function orderedFeed(callback: (batch: FeedBatch) => void, resync: () => void) {
  let revision = -1;
  let waiting = true;
  return (batch: FeedBatch) => {
    if (batch.revision <= revision) return;
    if ('patches' in batch) {
      if (waiting) return;
      if (batch.revision !== revision + 1) {
        waiting = true;
        resync();
        return;
      }
    }
    waiting = false;
    revision = batch.revision;
    callback(batch);
  };
}

export function watchFrames(watch: WatchFeed, receive: (frames: Feed[]) => void) {
  let current: Feed = { connection: 'connecting' };
  return watch(batch => {
    if ('feed' in batch) {
      current = batch.feed;
      receive([current]);
    } else {
      receive(batch.patches.map(patch => (current = applyPatch(current, patch))));
    }
  });
}
