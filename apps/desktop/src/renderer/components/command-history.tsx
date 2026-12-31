import { commandText } from '../../i18n/orders';
import { translatedLabels, tr, timeFormat } from '../../i18n';
import { useEffect, useRef, useState } from 'react';
import { commandStates, type CommandEntry, type CommandSource, type CommandState } from '../../command-history';
import { useCommandHistory } from '@/lib/use-command-history';
import { ListChecks, ChevronRight } from 'lucide-react';

const MIN_DISPLAY_MS = 1500;
const time = timeFormat({ timeStyle: 'medium', hour12: false });
const sourceLabels = translatedLabels({ agent: 'common.auto', manual: 'common.manual' });
const stateLabels: Record<CommandState, string> = translatedLabels({
  queued: 'common.queued',
  sending: 'common.sending',
  submitted: 'common.submitted',
  confirmed: 'common.confirmed',
  not_sent: 'common.notSent',
  rejected: 'common.rejected',
  unknown: 'common.unconfirmed',
});
const reasonLabels: Record<string, string> = translatedLabels({
  control_lost: 'common.controlExpiredTakeControlAgain',
  disconnected: 'orders.disconnected',
  invalid_host: 'orders.invalidAddress',
  invalid_request: 'orders.invalidRequest',
  invalid_point: 'orders.invalidTargetCoordinates',
  input_busy: 'orders.orderInProgress',
  input_unavailable: 'orders.gameInputUnavailable',
  unsupported_source: 'orders.unsupportedInThisMode',
  match_changed: 'orders.matchChanged',
  match_ended: 'orders.matchEnded',
  snapshot_unavailable: 'orders.snapshotUnavailable',
  snapshot_stale: 'common.snapshotExpired',
  snapshot_changed: 'orders.snapshotChanged',
  unit_unavailable: 'orders.unitUnavailable',
  unit_contained: 'orders.unitStillInsideATransportOr',
  target_unavailable: 'orders.targetUnavailable',
  building_unavailable: 'orders.buildingUnavailable',
  production_unavailable: 'orders.cannotProduceThisItem',
  queue_changed: 'orders.queueChanged',
  queue_full: 'orders.queueFull',
  tech_locked: 'orders.techRequirementsNotMet',
  mode_unavailable: 'orders.cannotSwitchUnitMode',
  protocol_unavailable: 'orders.protocolUnavailable',
  not_contained: 'orders.unitHasLeftTheTransportOr',
  command_unavailable: 'orders.cannotExecuteOrderNow',
  command_unsupported_match: 'orders.unsupportedMatchType',
  command_rejected: 'orders.gameRejectedOrder',
  command_unconfirmed: 'orders.noGameConfirmation',
  observation_timeout: 'orders.noChangeObservedInLaterSnapshots',
  request_failed: 'orders.noReceiptReceived',
});

type History = ReturnType<typeof useCommandHistory>;

export function RecentCommands({ matchId, open }: { matchId: string; open: () => void }) {
  const { page, entries, error, loading } = useCommandHistory(undefined, undefined, 32);
  const recent = page?.active && page.matchId === matchId ? entries : [];
  return (
    <section className="recent-commands">
      <h2>
        <ListChecks size={17} />
        {tr('common.orderDetails')}
        <button className="bot-text-button" onClick={open}>
          {tr('common.activityLog')}
          <ChevronRight size={14} />
        </button>
      </h2>
      {recent.length ? (
        <ol tabIndex={0} aria-label={tr('orders.recentOrders')}>
          {recent.map(entry => (
            <li key={entry.id}>
              <CommandTime entry={entry} />
              <CommandText entry={entry} />
              <CommandStatus entry={entry} />
            </li>
          ))}
        </ol>
      ) : (
        <p className="command-empty">
          {error
            ? tr('orders.orderHistoryUnavailable')
            : loading
              ? tr('orders.loadingHistory')
              : tr('orders.noOrdersThisMatch')}
        </p>
      )}
    </section>
  );
}

function CommandTime({ entry }: { entry: CommandEntry }) {
  return (
    <time className="command-time" dateTime={new Date(entry.createdAt).toISOString()}>
      {time.format(entry.createdAt)}
    </time>
  );
}

function CommandStatus({ entry }: { entry: CommandEntry }) {
  return (
    <span className="command-state" data-state={entry.state}>
      {stateLabels[entry.state]}
    </span>
  );
}

function CommandText({ entry: original }: { entry: CommandEntry }) {
  const entry = commandText(original);
  return (
    <span className="command-text" title={`${entry.target} → ${entry.action}`}>
      <span>{entry.target}</span>
      <span className="command-arrow" aria-hidden="true">
        →
      </span>
      <strong>{entry.action}</strong>
    </span>
  );
}

function DirectionButton({ older, disabled, onClick }: { older: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className="agent-button command-direction"
      aria-label={older ? tr('orders.previous') : tr('orders.next')}
      title={older ? tr('orders.previous') : tr('orders.next')}
      disabled={disabled}
      onClick={onClick}
    >
      <span className="command-chevron" data-older={older} aria-hidden="true" />
    </button>
  );
}

function CommandCarousel({
  history,
  expanded,
  onToggle,
}: {
  history: History;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { entries, page, loading, error } = history;
  const newestId = entries[0]?.id;
  const [currentId, setCurrentId] = useState(newestId);
  const [pinned, setPinned] = useState<{ id: number; newestId: number }>();
  const lastAdvance = useRef(Date.now());

  useEffect(() => {
    if (pinned || newestId === undefined || newestId === currentId) return;
    const wait = currentId === undefined ? 0 : Math.max(0, MIN_DISPLAY_MS - (Date.now() - lastAdvance.current));
    const timer = window.setTimeout(() => {
      lastAdvance.current = Date.now();
      setCurrentId(newestId);
    }, wait);
    return () => window.clearTimeout(timer);
  }, [currentId, newestId, pinned]);

  const index = Math.max(
    0,
    entries.findIndex(entry => entry.id === (pinned?.id ?? currentId)),
  );
  const entry = entries[index];
  const newCount = pinned ? entries.findIndex(entry => entry.id === pinned.newestId) : 0;

  function select(entry: CommandEntry) {
    if (newestId !== undefined) setPinned({ id: entry.id, newestId: pinned?.newestId ?? newestId });
  }

  function resume() {
    setPinned(undefined);
    lastAdvance.current = Date.now();
    setCurrentId(newestId);
  }

  return (
    <div className="command-strip">
      <h2 id="command-history-heading">{tr('orders.orderActivity')}</h2>
      {entry ? (
        <div className="command-preview" aria-live={pinned ? 'polite' : 'off'}>
          <span className="command-meta">
            {page && !page.active && <span>{tr('orders.previousMatch')}</span>}
            <CommandTime entry={entry} />
            <span>{sourceLabels[entry.source]}</span>
          </span>
          <CommandText entry={entry} />
          <CommandStatus entry={entry} />
        </div>
      ) : (
        <span className="command-empty">
          {error
            ? tr('orders.orderHistoryUnavailable')
            : loading
              ? tr('orders.loadingHistory')
              : page?.active
                ? tr('orders.noOrdersThisMatch')
                : tr('orders.noMatchOrdersYet')}
        </span>
      )}
      <div className="command-controls">
        {error && !entry && (
          <button type="button" className="agent-button" onClick={history.retry}>
            {tr('common.retry')}
          </button>
        )}
        {pinned && (
          <button type="button" className="agent-button command-follow" onClick={resume}>
            {newCount > 0 ? tr('orders.latestNewOrders', { newCount }) : tr('orders.latest')}
          </button>
        )}
        <div className="command-pagination">
          <DirectionButton older disabled={index + 1 >= entries.length} onClick={() => select(entries[index + 1])} />
          <DirectionButton older={false} disabled={!entry || index === 0} onClick={() => select(entries[index - 1])} />
        </div>
        <button
          type="button"
          className="agent-button"
          aria-expanded={expanded}
          aria-controls={expanded ? 'command-history-log' : undefined}
          onClick={onToggle}
        >
          {expanded ? tr('orders.collapseHistory') : tr('orders.allRecords')}
        </button>
      </div>
    </div>
  );
}

function HistoryRow({ entry }: { entry: CommandEntry }) {
  const reason = entry.reason && (reasonLabels[entry.reason] ?? tr('orders.orderIncomplete'));
  const details = [...(commandText(entry).details ?? [])];
  if (reason) details.push(reason);
  if (entry.targetId) details.push(tr('orders.objectId', { targetId: entry.targetId }));
  return (
    <li>
      <details className="command-row">
        <summary>
          <CommandTime entry={entry} />
          <span className="command-source">{sourceLabels[entry.source]}</span>
          <CommandText entry={entry} />
          <CommandStatus entry={entry} />
          <span className="command-chevron" aria-hidden="true" />
        </summary>
        <div className="command-entry-details">{details.join(' · ')}</div>
      </details>
    </li>
  );
}

function HistoryEntries({ history, filtered }: { history: History; filtered?: boolean }) {
  const { entries, loading, error, page } = history;
  return (
    <>
      {entries.length > 0 && (
        <ol className="command-list" aria-label={tr('orders.orderHistory')}>
          {entries.map(entry => (
            <HistoryRow key={entry.id} entry={entry} />
          ))}
        </ol>
      )}
      {error ? (
        <div className="command-log-footer">
          <span>{tr('orders.couldNotLoadOrderHistory')}</span>
          <button type="button" className="agent-button" onClick={history.retry}>
            {tr('common.retry')}
          </button>
        </div>
      ) : page?.nextBeforeId ? (
        <div className="command-log-footer">
          <button type="button" className="agent-button" disabled={loading} onClick={history.loadOlder}>
            {loading ? tr('orders.loading') : tr('orders.loadEarlierOrders')}
          </button>
        </div>
      ) : (
        entries.length === 0 && (
          <p className="command-log-empty">
            {loading
              ? tr('orders.loadingHistory')
              : filtered
                ? tr('orders.noMatchingOrders')
                : tr('orders.noOrderHistory')}
          </p>
        )
      )}
    </>
  );
}

function FilteredHistory({ source, state }: { source?: CommandSource; state?: CommandState }) {
  const history = useCommandHistory(source, state);
  return <HistoryEntries history={history} filtered />;
}

function HistoryLog({ recent }: { recent: History }) {
  const [source, setSource] = useState<CommandSource>();
  const [state, setState] = useState<CommandState>();
  return (
    <div id="command-history-log" className="command-log">
      <div className="command-filters">
        <select
          aria-label={tr('orders.orderSource')}
          value={source ?? ''}
          onChange={event => setSource((event.target.value || undefined) as CommandSource | undefined)}
        >
          <option value="">{tr('orders.allSources')}</option>
          <option value="agent">{tr('common.auto')}</option>
          <option value="manual">{tr('common.manual')}</option>
        </select>
        <select
          aria-label={tr('orders.orderStatus')}
          value={state ?? ''}
          onChange={event => setState((event.target.value || undefined) as CommandState | undefined)}
        >
          <option value="">{tr('orders.allStates')}</option>
          {commandStates.map(state => (
            <option key={state} value={state}>
              {stateLabels[state]}
            </option>
          ))}
        </select>
      </div>
      {source || state ? (
        <FilteredHistory key={`${source}/${state}`} source={source} state={state} />
      ) : (
        <HistoryEntries history={recent} />
      )}
    </div>
  );
}

export function CommandHistory() {
  const history = useCommandHistory();
  const [expanded, setExpanded] = useState(false);
  const matchKey = history.page?.matchId ?? 'waiting';
  return (
    <section className="command-history" aria-labelledby="command-history-heading">
      <CommandCarousel
        key={matchKey}
        history={history}
        expanded={expanded}
        onToggle={() => setExpanded(open => !open)}
      />
      {expanded && <HistoryLog key={matchKey} recent={history} />}
    </section>
  );
}
