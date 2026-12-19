import type {
  CommandDraft,
  CommandEntry,
  CommandHistoryChange,
  CommandHistoryPage,
  CommandHistoryQuery,
  CommandUpdate,
} from '../command-history';

const PAGE_SIZE = 50;
const blockedReasons = new Set([
  'invalid_host',
  'invalid_request',
  'invalid_point',
  'input_busy',
  'input_failed',
  'input_unavailable',
  'unsupported_source',
  'match_changed',
  'snapshot_unavailable',
  'game_not_foreground',
  'unit_unavailable',
  'unit_contained',
  'target_unavailable',
  'building_unavailable',
  'queue_changed',
  'queue_full',
  'tech_locked',
  'mode_unavailable',
  'protocol_unavailable',
  'not_contained',
  'command_unavailable',
  'command_unsupported_match',
]);

export function manualCommandResult(
  result: { ok: true } | { ok: false; reason: string; clicksSent?: number },
  started: boolean,
): CommandUpdate {
  if (result.ok) return { state: 'submitted' };
  const { reason, clicksSent } = result;
  if (!started) return { state: 'not_sent', reason };
  if (clicksSent || reason === 'request_failed' || reason === 'command_unconfirmed') {
    return { state: 'unknown', reason, clicksSent };
  }
  return { state: blockedReasons.has(reason) ? 'not_sent' : 'rejected', reason };
}

export class CommandJournal {
  private matchId: string | null = null;
  private active = false;
  private nextId = 0;
  private revision = 0;
  private readonly entries = new Map<number, CommandEntry>();

  constructor(
    private readonly publish: (change: CommandHistoryChange) => void,
    private readonly now: () => number = Date.now,
  ) {}

  setMatch(matchId: string | null) {
    if (matchId === null) {
      if (!this.active) return;
      for (const entry of this.entries.values()) {
        if (entry.state === 'queued') this.update(entry.id, { state: 'not_sent', reason: 'match_ended' });
        if (entry.state === 'sending' || (entry.source === 'agent' && entry.state === 'submitted')) {
          this.update(entry.id, { state: 'unknown', reason: 'match_ended' });
        }
      }
    } else if (matchId !== this.matchId || !this.active) {
      this.entries.clear();
      this.matchId = matchId;
    } else if (this.active) {
      return;
    }
    this.active = matchId !== null;
    this.publish({ type: 'match', matchId: this.matchId, active: this.active, revision: ++this.revision });
  }

  add(draft: CommandDraft, update: CommandUpdate): number | undefined {
    if (!this.active || this.matchId !== draft.matchId) return;
    const id = ++this.nextId;
    this.save({ ...draft, ...update, id, createdAt: this.now() });
    return id;
  }

  update(id: number | undefined, { state, reason, clicksSent }: CommandUpdate) {
    if (!this.active || id === undefined) return;
    const entry = this.entries.get(id);
    if (!entry || (entry.state === state && entry.reason === reason && entry.clicksSent === clicksSent)) return;
    this.save({ ...entry, state, reason, clicksSent });
  }

  read(query: CommandHistoryQuery = {}): CommandHistoryPage {
    const entries: CommandEntry[] = [];
    let nextBeforeId: number | null = null;
    if (query.matchId === undefined || query.matchId === this.matchId) {
      // IDs are contiguous within a match, including when the page is filtered.
      const firstId = this.nextId - this.entries.size + 1;
      for (let id = Math.min(this.nextId, (query.beforeId ?? this.nextId + 1) - 1); id >= firstId; id--) {
        const entry = this.entries.get(id);
        if (!entry || (query.source && query.source !== entry.source) || (query.state && query.state !== entry.state))
          continue;
        if (entries.length === PAGE_SIZE) {
          nextBeforeId = entries[PAGE_SIZE - 1].id;
          break;
        }
        entries.push(entry);
      }
    }
    return { matchId: this.matchId, active: this.active, revision: this.revision, entries, nextBeforeId };
  }

  private save(entry: CommandEntry) {
    this.entries.set(entry.id, entry);
    this.publish({ type: 'entry', entry, revision: ++this.revision });
  }
}
