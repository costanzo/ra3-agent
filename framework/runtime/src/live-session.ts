import { readFrame, sendIntent } from './adapters/bridge-adapter';
import { BridgeClient } from './bridge-client';
import type { ControlError } from './control';
import { CommandGate, type AgentCommandObserver } from './core/command-executor';
import { hasBotControls, type AgentStatus, type Frame, type Intent } from './core/contracts';
import { AgentRuntime } from './core/runtime';
import type { Feed } from './feed';
import type { BotFactory } from './bot/manager';

interface Options {
  createBot?: BotFactory;
  autoControl?: boolean;
  offline?: () => boolean;
  confirmTakeover?: () => Promise<boolean>;
  onCommand?: AgentCommandObserver;
  onStatus: (status: AgentStatus) => void;
  onControlError: (reason: ControlError) => void;
  onCleanupError?: (error: unknown) => void;
  beforeFrame?: (feed: Feed, frame: Frame, pollMs?: number) => void;
  afterFrame?: (feed: Feed, frame: Frame) => void;
}

const native = process.platform === 'win32';

// Both hosts use this boundary for live updates, controller lifetime and order dispatch.
// Observation never takes a lease. Only the CLI can opt into automatic control.
export class LiveSession {
  readonly client: BridgeClient;
  readonly agent: AgentRuntime;
  private readonly gate = new CommandGate();
  private readonly stopping = new Set<Promise<void>>();
  private generation = 0;
  private closed = false;
  private enabled?: string;
  private controlling?: string;

  constructor(private readonly options: Options) {
    this.client = new BridgeClient(
      (feed, ms) => this.receive(feed, ms),
      reason => {
        this.pause();
        options.onControlError(reason);
      },
    );
    this.agent = new AgentRuntime(
      options.createBot,
      intent => this.submit(intent),
      status => {
        if (status.mode === 'control' && status.matchId && status.matchId !== this.controlling) {
          this.controlling = status.matchId;
          this.client.enableBackgroundSoundWhenReady();
        }
        if (status.mode === 'paused') this.client.cancelPendingSoundEnable();
        if (status.mode !== 'control' && this.controlling) {
          this.controlling = undefined;
          this.invalidate();
        }
        options.onStatus(status);
      },
      Date.now,
      options.onCommand,
    );
  }

  start() {
    this.client.start();
  }

  frame() {
    return readFrame(this.client.feed, Date.now(), native, this.client.matchMap);
  }

  private async receive(feed: Feed, ms?: number) {
    const frame = this.frame();
    this.options.beforeFrame?.(feed, frame, ms);
    // Dropping the stream revokes our local lease. Reconnecting to that same
    // match must not silently resume issuing orders with the previous grant.
    if (feed.connection === 'disconnected' && this.controlling) this.pause();
    let auto = false;
    if (this.options.autoControl && frame.world && this.enabled !== frame.matchId && hasBotControls(frame)) {
      const generation = this.generation;
      const error = await this.client.control.acquire(frame.matchId);
      if (this.closed || generation !== this.generation) return;
      if (error) {
        if (error !== 'match_changed') this.options.onControlError(error);
        return;
      }
      auto = true;
      this.enabled = frame.matchId;
    }
    this.agent.receive(frame, auto);
    this.options.afterFrame?.(feed, frame);
  }

  private get blocked() {
    return this.closed || this.options.offline?.();
  }

  private submit(intent: Intent) {
    const generation = this.generation;
    return this.gate.agent(async () => {
      if (generation !== this.generation || this.blocked || !this.client.control.token(intent.matchId)) {
        return { kind: 'busy', notSent: true, reason: 'input_busy' };
      }
      return sendIntent(this.client, intent, Date.now(), native);
    });
  }

  // The user may take time to confirm a takeover. Recheck the session after
  // the dialog and the Bridge response, even if an offline task already ended.
  private async claim(matchId: string, generation: number) {
    const valid = () => generation === this.generation && !this.blocked && this.current(matchId);
    if (!valid()) return false;
    const error = await this.client.control.acquire(matchId, this.options.confirmTakeover);
    if (generation !== this.generation) return false;
    if (error) {
      if (error !== 'control_busy') this.options.onControlError(error);
      return false;
    }
    if (valid()) return true;
    this.releaseIfIdle(generation);
    return false;
  }

  private releaseIfIdle(generation: number) {
    if (generation === this.generation && this.agent.status.mode !== 'control') this.client.control.release();
  }

  async enable(matchId: string | null, activate: () => AgentStatus): Promise<AgentStatus> {
    const generation = this.generation;
    if (!matchId || !(await this.claim(matchId, generation)) || generation !== this.generation)
      return this.agent.status;
    try {
      this.agent.receive(this.frame());
      return activate();
    } finally {
      this.releaseIfIdle(generation);
    }
  }

  private current(id: string) {
    const frame = this.frame();
    return frame.matchId === id && !!frame.world;
  }

  async manual<T>(matchId: string, run: () => Promise<T>, busy: T): Promise<T> {
    if (this.blocked) return busy;
    const generation = this.generation;
    return this.gate.manual(async () => {
      if (!(await this.claim(matchId, generation)) || generation !== this.generation) return busy;
      try {
        return await run();
      } finally {
        this.releaseIfIdle(generation);
      }
    }, busy);
  }

  private invalidate() {
    this.generation++;
    this.client.control.release();
  }

  observe(matchId: string | null) {
    if (!this.controlling && matchId && this.current(matchId)) this.invalidate();
    return this.agent.setMode('observe', matchId);
  }

  pause() {
    if (!this.controlling) this.invalidate();
    return this.agent.setMode('paused', null);
  }

  // Electron can terminate Node while the last worker is still running onEnd.
  // Each worker bounds its own shutdown and removes itself once it exits.
  readonly trackCleanup = (done: Promise<void>) => {
    const stopped = done.catch(this.options.onCleanupError ?? console.error);
    this.stopping.add(stopped);
    void stopped.finally(() => this.stopping.delete(stopped));
  };

  close() {
    if (this.closed) return;
    this.closed = true;
    this.generation++;
    const released = this.client.stop();
    this.agent.close();
    return Promise.all([released, ...this.stopping]);
  }
}
