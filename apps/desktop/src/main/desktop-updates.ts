import type { AgentStatus } from '../agent-api';
import type { Feed, SoundStatus } from '../feed';
import { feedPatch, type FeedBatch } from '../feed-ipc';

type Connected = Extract<Feed, { connection: 'connected' }>;

function sameSound(before: SoundStatus | null, next: SoundStatus | null) {
  if (before === next) return true;
  if (before?.state === 'unavailable') return next?.state === 'unavailable' && next.reason === before.reason;
  return (
    before?.state === 'ready' &&
    next?.state === 'ready' &&
    before.sessionId === next.sessionId &&
    before.backgroundEnabled === next.backgroundEnabled &&
    before.output === next.output
  );
}

function urgent(previous: Connected, next: Connected) {
  const a = previous.status;
  const b = next.status;
  return (
    a.gamePhase !== b.gamePhase ||
    a.gameBuild !== b.gameBuild ||
    a.buildSupport !== b.buildSupport ||
    a.localPlayerId !== b.localPlayerId ||
    a.snapshotState !== b.snapshotState ||
    a.captureHealth?.window !== b.captureHealth?.window ||
    a.captureHealth?.capture !== b.captureHealth?.capture ||
    a.captureHealth?.pid !== b.captureHealth?.pid ||
    previous.snapshot?.freshness !== next.snapshot?.freshness ||
    previous.snapshotReason !== next.snapshotReason ||
    previous.mapReady !== next.mapReady ||
    !sameSound(previous.sound, next.sound)
  );
}

// Limit presentation only. The command journal, diagnostics, Bot and recorder
// all consume the original stream before any updates are batched for display.
export class DesktopUpdates {
  private current: Feed = { connection: 'connecting' };
  private revision = 0;
  private patches: ReturnType<typeof feedPatch>[] = [];
  private agent?: AgentStatus;
  private agentChanged = false;
  private timer?: NodeJS.Timeout;
  private sentAt = -Infinity;

  constructor(
    private readonly sendFeed: (batch: FeedBatch) => void,
    private readonly sendAgent: (agent: AgentStatus) => void,
    private readonly minimized: () => boolean,
  ) {}

  receive(feed: Feed) {
    const previous = this.current;
    if (feed === previous) return;
    if (
      previous.connection !== 'connected' ||
      feed.connection !== 'connected' ||
      previous.status.source !== feed.status.source ||
      previous.status.matchId !== feed.status.matchId
    ) {
      if (feed.connection !== 'connected' && feed.connection === previous.connection) return;
      this.flush();
      this.current = feed;
      this.sendFeed({ revision: ++this.revision, feed });
      return;
    }
    this.current = feed;
    const patch = feedPatch(previous, feed);
    if (!Object.keys(patch).length) return;
    this.patches.push(patch);
    this.schedule(urgent(previous, feed) || this.patches.length >= 16);
  }

  status(next: AgentStatus) {
    const previous = this.agent;
    this.agent = next;
    this.agentChanged = true;
    this.schedule(
      !previous ||
        previous.mode !== next.mode ||
        previous.matchId !== next.matchId ||
        previous.reason !== next.reason ||
        previous.canObserve !== next.canObserve ||
        previous.canControl !== next.canControl ||
        previous.bot?.name !== next.bot?.name ||
        previous.bot?.error !== next.bot?.error ||
        (previous.bot?.sequence === undefined) !== (next.bot?.sequence === undefined),
    );
  }

  private schedule(immediate: boolean) {
    const interval = this.minimized() ? 1000 : 200;
    const remaining = interval - (performance.now() - this.sentAt);
    if (immediate || remaining <= 0) this.flush();
    else this.timer ??= setTimeout(() => this.flush(), remaining);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.sentAt = performance.now();
    if (this.patches.length) {
      this.sendFeed({ revision: ++this.revision, patches: this.patches });
      this.patches = [];
    }
    if (this.agentChanged && this.agent) this.sendAgent(this.agent);
    this.agentChanged = false;
  }

  sync() {
    this.flush();
    this.sendFeed({ revision: this.revision, feed: this.current });
  }
}
