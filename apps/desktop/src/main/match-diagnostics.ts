import { randomUUID } from 'node:crypto';
import { mkdir, readdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Feed } from '../feed';
import type { CommandEntry } from '../command-history';
import type { AgentStatus } from '../agent-api';

type Sample = {
  connection: Feed['connection'];
  source?: 'demo' | 'native';
  build?: string | null;
  buildSupport?: string;
  phase?: string;
  matchId?: string | null;
  snapshot?: string;
  sequence?: number;
  ageMs?: number;
  pollMs?: number;
  game?: Extract<Feed, { connection: 'connected' }>['status']['captureHealth'];
};
type Fault =
  | 'bridge_disconnected'
  | 'window_unresponsive'
  | 'read_failed'
  | 'snapshot_stale'
  | 'game_exited'
  | 'bot_error'
  | 'command_timeout';
type ResourceSample = {
  at: number;
  rssBytes: number;
  cpuTimeMs: number;
  cpuPercent?: number;
  gameCpuPercent?: number;
  game?: Sample['game'];
};
type Row =
  | { at: number; type: 'feed'; sample: Sample }
  | ({ type: 'resources' } & ResourceSample)
  | {
      at: number;
      type: 'command';
      id: number;
      matchId: string;
      sequence?: number;
      source: string;
      action: string;
      state: string;
      reason?: string;
    }
  | { at: number; type: 'bot_error'; matchId: string | null; sequence?: number; message: string };
type Report = {
  schema: 1;
  reason: Fault | 'manual';
  savedAt: number;
  platform: NodeJS.Platform;
  arch: string;
  desktopVersion: string;
  timeline: Row[];
  resources: ResourceSample[];
};

const retentionMs = 2 * 60 * 1000;
const maximumRows = 3000;

export class MatchDiagnostics {
  private timeline: Row[] = [];
  private previous?: Sample;
  private resources: ResourceSample[] = [];
  private previousGameMetrics?: Sample['game'];
  private lastFeedAt = -Infinity;
  private lastResourcesAt = -Infinity;
  private readonly autoSaveTimes = new Map<Fault, number>();
  private feedFault?: Fault;
  private lastBotError?: string;
  private pending = Promise.resolve();

  constructor(
    private readonly directory: string,
    private readonly desktopVersion: string,
    private readonly now = Date.now,
  ) {}

  observe(feed: Feed, pollMs?: number, switchingMode = false) {
    const at = this.now();
    const last = this.previous;
    const sample: Sample = { connection: feed.connection, pollMs };
    if (feed.connection === 'connected') {
      const { status, snapshot } = feed;
      Object.assign(sample, {
        source: status.source,
        build: status.gameBuild,
        buildSupport: status.buildSupport,
        phase: status.gamePhase,
        matchId: status.matchId,
        snapshot: snapshot?.freshness ?? status.snapshotState,
        game: status.captureHealth,
      });
      if (snapshot?.matchId === status.matchId) {
        sample.sequence = snapshot.sequence;
        const captured = Date.parse(snapshot.capturedAt);
        if (Number.isFinite(captured)) sample.ageMs = Math.max(0, at - captured);
      }
    }
    const fault =
      switchingMode && feed.connection === 'disconnected' ? undefined : feedFault(sample, last, this.feedFault);
    const changed =
      !last ||
      sample.connection !== last.connection ||
      sample.phase !== last.phase ||
      sample.matchId !== last.matchId ||
      sample.snapshot !== last.snapshot ||
      sample.game?.window !== last.game?.window ||
      sample.game?.capture !== last.game?.capture ||
      sample.game?.pid !== last.game?.pid;
    if (changed || at - this.lastFeedAt >= 1000) {
      this.append({ at, type: 'feed', sample });
      this.lastFeedAt = at;
    }
    if (at - this.lastResourcesAt >= 5000) {
      const { user, system } = process.cpuUsage();
      const previous = this.resources.at(-1);
      const cpuTimeMs = (user + system) / 1000;
      const sampleResource: ResourceSample = { at, rssBytes: process.memoryUsage.rss(), cpuTimeMs, game: sample.game };
      if (previous && at > previous.at) {
        sampleResource.cpuPercent = Math.round((100 * (cpuTimeMs - previous.cpuTimeMs)) / (at - previous.at));
      }
      const game = sample.game,
        prior = this.previousGameMetrics;
      if (!game?.pid || game.pid !== prior?.pid) this.previousGameMetrics = undefined;
      if (game?.pid && game.metricsAtMs !== undefined && game.metricsAtMs !== this.previousGameMetrics?.metricsAtMs) {
        if (
          prior?.pid === game.pid &&
          prior.metricsAtMs !== undefined &&
          game.metricsAtMs > prior.metricsAtMs &&
          game.cpuTimeMs !== undefined &&
          prior.cpuTimeMs !== undefined &&
          game.cpuTimeMs >= prior.cpuTimeMs
        ) {
          sampleResource.gameCpuPercent = Math.round(
            (100 * (game.cpuTimeMs - prior.cpuTimeMs)) / (game.metricsAtMs - prior.metricsAtMs),
          );
        }
        this.previousGameMetrics = game;
      }
      this.resources.push(sampleResource);
      while (this.resources[0].at < at - 60 * 60 * 1000) this.resources.shift();
      this.append({ type: 'resources', ...sampleResource });
      this.lastResourcesAt = at;
    }
    if (fault && fault !== this.feedFault) this.autoSave(fault);
    this.feedFault = fault;
    this.previous = sample;
  }

  command(entry: CommandEntry) {
    const { id, matchId, source, action, state, reason } = entry;
    this.append({
      at: this.now(),
      type: 'command',
      id,
      matchId,
      sequence: this.previous?.matchId === matchId ? this.previous.sequence : undefined,
      source,
      action: action.slice(0, 120),
      state,
      reason,
    });
    if (this.previous?.source === 'native' && (reason === 'observation_timeout' || reason === 'request_failed')) {
      this.autoSave('command_timeout');
    }
  }

  agent(status: AgentStatus) {
    const message = status.bot?.error;
    if (message && message !== this.lastBotError) {
      this.append({
        at: this.now(),
        type: 'bot_error',
        matchId: status.matchId,
        sequence: status.bot?.sequence ?? this.previous?.sequence,
        message: message.slice(0, 500),
      });
      if (this.previous?.source === 'native') this.autoSave('bot_error');
    }
    this.lastBotError = message;
  }

  export(file: string) {
    return writeFile(file, JSON.stringify(this.report('manual'), null, 2) + '\n', { flag: 'wx' });
  }

  flush() {
    return this.pending;
  }

  private append(row: Row) {
    this.timeline.push(row);
    let discard = Math.max(0, this.timeline.length - maximumRows);
    while (discard < this.timeline.length && this.timeline[discard].at < row.at - retentionMs) discard++;
    if (discard) this.timeline.splice(0, discard);
  }

  private report(reason: Report['reason']): Report {
    const savedAt = this.now();
    return {
      schema: 1,
      reason,
      savedAt,
      desktopVersion: this.desktopVersion,
      platform: process.platform,
      arch: process.arch,
      timeline: this.timeline.filter(row => row.at >= savedAt - retentionMs),
      resources: this.resources.filter(row => row.at >= savedAt - 60 * 60 * 1000),
    };
  }

  private autoSave(reason: Fault) {
    const now = this.now();
    if (now - (this.autoSaveTimes.get(reason) ?? -Infinity) < 10000) return;
    this.autoSaveTimes.set(reason, now);
    const report = this.report(reason);
    const file = join(this.directory, 'incident-' + report.savedAt + '-' + randomUUID() + '.json');
    this.pending = this.pending
      .then(async () => {
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
        const files = (await readdir(this.directory))
          .filter(name => /^incident-\d+-[\da-f-]+\.json$/.test(name))
          .sort();
        for (const old of files.slice(0, -10)) await unlink(join(this.directory, old));
      })
      .catch(error => {
        console.error('Cannot save match diagnostics:', error);
      });
  }
}

function feedFault(sample: Sample, last: Sample | undefined, current?: Fault): Fault | undefined {
  if (sample.connection !== 'connected') {
    return current === 'bridge_disconnected' || (last?.source === 'native' && last.matchId)
      ? 'bridge_disconnected'
      : undefined;
  }
  if (sample.source !== 'native') return;
  if (sample.game?.window === 'unresponsive') return 'window_unresponsive';
  if (sample.game?.capture === 'read_failed' && (sample.matchId || last?.matchId || current === 'read_failed'))
    return 'read_failed';
  if (sample.matchId && sample.snapshot === 'stale') return 'snapshot_stale';
  if (last?.matchId && sample.phase === 'waiting_for_game') return 'game_exited';
}
