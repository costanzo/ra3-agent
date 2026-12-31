import { useTranslation } from 'react-i18next';
import { botName } from '../../i18n/game';
import { commandText, plannedActions } from '../../i18n/orders';
import { translatedLabels, i18n, tr, timeFormat } from '../../i18n';
import { memo, useEffect, useRef, useState } from 'react';
import type { CommandEntry, CommandState } from '../../command-history';
import type { Feed } from '../../feed';
import type { UnitRosterView } from '../../unit-roster';
import { battleStatusKey, type Battle } from '@/lib/use-battle';
import { useCommandHistory } from '@/lib/use-command-history';
import { SquadReport } from './squad-report';
import { CommandHistory } from './command-history';

type Props = { feed: Feed; battle: Battle; roster?: UnitRosterView };
const kinds = {
  all: 'logs.all',
  status: 'logs.status',
  sample: 'logs.sampling',
  bot: 'common.bots',
  command: 'logs.orders',
} as const;
const filters = ['all', 'status', 'sample', 'bot', 'command'] as const;
type Filter = (typeof filters)[number];
type Line = {
  id: string;
  time: number;
  kind: Exclude<Filter, 'all'>;
  text: string | (() => string);
  warning?: boolean;
};
const limit = 200;
const sampleInterval = 5000;
const timestamp = timeFormat({ timeStyle: 'medium', hour12: false });
const commandStates: Record<CommandState, string> = translatedLabels({
  queued: 'common.queued',
  sending: 'common.sending',
  submitted: 'common.submitted',
  confirmed: 'common.confirmed',
  not_sent: 'common.notSent',
  rejected: 'common.rejected',
  unknown: 'common.unconfirmed',
});

function commandLine(entry: CommandEntry): Line {
  const { target, action } = commandText(entry);
  return {
    id: 'command-' + entry.id,
    kind: 'command',
    time: entry.createdAt,
    text: [
      entry.source === 'agent' ? tr('common.auto') : tr('common.manual'),
      target,
      action,
      commandStates[entry.state],
    ].join(' · '),
    warning: ['rejected', 'not_sent', 'unknown'].includes(entry.state),
  };
}

// Runtime publishes a sliding window of eight log strings, not a delta.
function additions(previous: string[], next: string[]) {
  let overlap = Math.min(previous.length, next.length);
  while (overlap && !previous.slice(-overlap).every((text, i) => text === next[i])) overlap--;
  return next.slice(overlap);
}

export function RuntimeLog({ feed, battle, roster }: Props) {
  // The parent keys this component by matchId and keeps it mounted across tabs.
  const matchId = feed.connection === 'connected' ? feed.status.matchId : null;
  const snapshot = feed.connection === 'connected' && feed.snapshot?.matchId === matchId ? feed.snapshot : null;
  const agent = matchId && battle.agent?.matchId === matchId ? battle.agent : undefined;
  const bot = agent?.bot;
  const statusKey = battleStatusKey(feed, agent);
  const status = tr(statusKey);
  const [lines, setLines] = useState<Line[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const cursor = useRef({
    id: 0,
    status: '',
    error: '',
    sample: 0,
    sequence: 0,
    bot: '',
    decision: 0,
    decisionAt: 0,
    logs: [] as string[],
  });

  useEffect(() => {
    const prev = cursor.current;
    const batch: Line[] = [];
    const now = Date.now();
    function append(kind: Line['kind'], text: Line['text'], warning = false, time = now) {
      batch.unshift({ id: 'event-' + ++prev.id, time, kind, text, warning });
    }
    if (prev.status !== statusKey) {
      append('status', () => tr(statusKey), !!bot?.error || snapshot?.freshness === 'stale');
      prev.status = statusKey;
    }
    const error = battle.error || bot?.error || '';
    if (error && error !== prev.error) append('status', error, true);
    prev.error = error;
    if (snapshot?.freshness === 'fresh' && snapshot.sequence !== prev.sequence && now - prev.sample >= sampleInterval) {
      const { sequence, unitCount, buildingCount, capturedAt } = snapshot;
      const visible = snapshot.enemies?.reduce(
        (count, enemy) => count + enemy.units.filter(u => u.localVisibility === 'visible').length,
        0,
      );
      append(
        'sample',
        () => {
          const counts = [tr('common.frameNumber', { sequence }), tr('logs.friendlyUnits', { count: unitCount })];
          if (buildingCount !== undefined) counts.push(tr('logs.buildingCount', { count: buildingCount }));
          if (visible !== undefined) counts.push(tr('logs.visibleUnits', { count: visible }));
          return counts.join(' · ');
        },
        false,
        Date.parse(capturedAt),
      );
      prev.sample = now;
      prev.sequence = snapshot.sequence;
    }
    if (bot) {
      if (
        snapshot?.freshness === 'fresh' &&
        agent?.mode !== 'paused' &&
        agent?.canObserve &&
        bot.sequence !== undefined &&
        (prev.bot !== bot.name || (prev.decision !== bot.sequence && now - prev.decisionAt >= sampleInterval))
      ) {
        const plan = plannedActions(bot);
        const { name: original, sequence } = bot;
        const active = battle.active?.kind === 'example' ? battle.active : undefined;
        append('bot', () => tr('logs.frame', { name: active ? botName(active) : original, sequence, plan: plan() }));
        prev.decision = bot.sequence;
        prev.decisionAt = now;
      }
      for (const line of additions(prev.bot === bot.name ? prev.logs : [], bot.logs)) append('bot', line);
      prev.bot = bot.name;
      prev.logs = bot.logs;
    }
    if (batch.length) setLines(current => [...batch, ...current].slice(0, limit));
  }, [statusKey, snapshot, agent, bot, battle.error, battle.active]);

  return (
    <section aria-label={tr('common.activityLog')} className="runtime-log">
      <LogLines lines={lines} matchId={matchId} status={status} />
      <details className="runtime-detail" onToggle={event => setShowHistory(event.currentTarget.open)}>
        <summary>{tr('common.orderDetails')}</summary>
        {showHistory && <CommandHistory />}
      </details>
      {battle.active && agent?.bot && (
        <details className="runtime-detail">
          <summary>{tr('logs.squadsAndDebugging')}</summary>
          <SquadReport roster={roster} agent={agent} status={status} />
        </details>
      )}
    </section>
  );
}

const LogLines = memo(function LogLines({
  lines,
  matchId,
  status,
}: {
  lines: Line[];
  matchId: string | null;
  status: string;
}) {
  useTranslation(undefined, { i18n });
  const [filter, setFilter] = useState<Filter>('all');
  const { entries, error, retry } = useCommandHistory();
  // One current state per command, even if the receipt changes several times.
  const commands = entries
    .slice(0, limit)
    .filter(entry => entry.matchId === matchId)
    .map(commandLine);
  const visible = [...lines, ...commands]
    .filter(line => filter === 'all' || line.kind === filter)
    .sort((a, b) => b.time - a.time)
    .slice(0, limit);
  const list = useRef<HTMLOListElement>(null);
  return (
    <>
      <div className="runtime-toolbar">
        <div role="group" aria-label={tr('logs.logType')}>
          {filters.map(kind => (
            <button
              key={kind}
              type="button"
              aria-pressed={filter === kind}
              onClick={() => {
                setFilter(kind);
                list.current?.scrollTo(0, 0);
              }}
            >
              {tr(kinds[kind])}
            </button>
          ))}
        </div>
        <span>{status}</span>
      </div>
      {error && (filter === 'all' || filter === 'command') && (
        <p role="alert">
          {tr('logs.failedToLoadOrders')}
          <button className="bot-text-button" type="button" onClick={retry}>
            {tr('common.retry')}
          </button>
        </p>
      )}
      {visible.length ? (
        <ol ref={list} className="runtime-lines" aria-label={tr('logs.latestActivity')} tabIndex={0}>
          {visible.map(({ id, time, kind, text, warning }) => (
            <li key={id}>
              <time>{timestamp.format(time)}</time>
              <span data-kind={kind} data-warning={warning}>
                {tr(kinds[kind])}
              </span>
              <span>{typeof text === 'string' ? text : text()}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="notice" role="status">
          {tr('logs.noEntries', { kind: filter === 'all' ? tr('logs.activity') : tr(kinds[filter]) })}
        </p>
      )}
    </>
  );
});
