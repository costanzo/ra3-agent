import { botLabel } from '../../bot-label';
import { historyBot } from '../../i18n/game';
import { tr, locale } from '../../i18n';
import { useEffect, useRef, useState } from 'react';
import { Bot, History, Play, Settings, FolderOpen, Trash2 } from 'lucide-react';
import type { LocalBot, RecordingClip } from '../../bot-api';
import type { Feed } from '../../feed';
import type { RecordRow } from '../../match-history';
import { type Battle } from '@/lib/use-battle';
import type { OpenReplay } from './bot-inspector';
import { matchesMap } from '@/lib/map-label';
import { MapName } from './map-name';
import { clock } from './broadcasts';

const pages = [
  { id: 'play', label: 'common.battleCenter', icon: Play },
  { id: 'bots', label: 'common.bots', icon: Bot },
  { id: 'history', label: 'common.matchHistory', icon: History },
  { id: 'settings', label: 'common.settings', icon: Settings },
] as const;
export type Page = (typeof pages)[number]['id'] | 'battle';

export function Sidebar({ page, navigate }: { page: Page; navigate: (page: Page) => void }) {
  return (
    <aside className="app-sidebar">
      <button className="brand" aria-label={tr('history.ra3AgentHome')} onClick={() => navigate('play')}>
        <i className="brand-mark" aria-hidden="true" />
        <span>RA3 Agent</span>
      </button>
      <nav aria-label={tr('history.mainNavigation')}>
        {pages.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            className={id === 'settings' ? 'nav-settings' : undefined}
            onClick={() => navigate(id)}
            aria-label={tr(label)}
            aria-current={id === page ? 'page' : undefined}
          >
            <Icon size={18} />
            <span>{tr(label)}</span>
          </button>
        ))}
      </nav>
    </aside>
  );
}

// A bounded summary, not a recording. It contains no command payloads, chat or model credentials.
export function useRecords(
  feed: Feed,
  id: string | null,
  elapsed: number,
  map: string,
  bot: LocalBot | undefined,
  disconnecting: boolean,
  clip?: RecordingClip,
) {
  const [records, setRecords] = useState<RecordRow[]>();
  const [historyError, setHistoryError] = useState('');
  const previous = useRef<RecordRow | null>(null);
  useEffect(() => {
    void window.ra3.getMatchHistory().then(setRecords, () => {
      setHistoryError(tr('history.cannotLoadMatchHistoryCheckHistory'));
    });
  }, []);
  useEffect(() => {
    const current = previous.current;
    const status = feed.connection === 'connected' ? feed.status : null;
    if (current && clip?.matchId === current.id && !current.clips?.some(c => c.file === clip.file)) {
      current.clips = [...(current.clips ?? []), clip];
    }
    if (current && (current.id !== id || current.source !== status?.source)) {
      const row = { ...current, interrupted: !status && !disconnecting };
      void window.ra3.archiveMatch(row).then(setRecords, () => {
        setHistoryError(tr('history.cannotSaveThisMatchCloseOther'));
      });
      previous.current = null;
    }
    if (
      !id ||
      !status ||
      feed.connection !== 'connected' ||
      feed.snapshot?.matchId !== id ||
      feed.snapshot.freshness !== 'fresh'
    )
      return;
    const last = previous.current;
    previous.current = {
      id,
      clips: last?.clips ?? (clip?.matchId === id ? [clip] : undefined),
      bot: bot ? botLabel(bot) : (last?.bot ?? '手动对局'),
      map,
      source: status.source,
      started: last?.started ?? Date.now(),
      elapsed,
      interrupted: false,
    };
  }, [feed, id, elapsed, map, bot, disconnecting, clip]);
  return { records, setRecords, historyError };
}

export function Records({
  records,
  setRecords,
  historyError,
  battle,
  onReplay,
}: ReturnType<typeof useRecords> & { battle: Battle; onReplay: OpenReplay }) {
  const [search, setSearch] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const reading = battle.pending === 'view-recording';
  const disabled = battle.busy || reading;
  async function open(trigger: HTMLButtonElement, file?: string) {
    if (disabled) return;
    onReplay(await battle.request({ type: 'view-recording', file }), trigger);
  }
  const query = search.trim().toLowerCase();
  const displayBot = (row: RecordRow) => historyBot(row.bot, battle.library?.items ?? []);
  const shown = (records ?? []).filter(
    row =>
      displayBot(row).toLowerCase().includes(query) ||
      row.bot.toLowerCase().includes(query) ||
      matchesMap(row.map, search),
  );
  async function deleteRows(trigger: HTMLButtonElement, selected: RecordRow[]) {
    if (disabled || !selected.length) return;
    const answer = await battle.request({ type: 'delete-history', selected });
    if (answer.ok && answer.history) setRecords(answer.history);
    requestAnimationFrame(() => {
      if (trigger.isConnected && !trigger.disabled) trigger.focus();
      else searchInput.current?.focus({ preventScroll: true });
    });
  }
  return (
    <section className="history-page">
      <header className="workspace-title">
        <h1>{tr('common.matchHistory')}</h1>
        <div className="bot-filters">
          <input
            ref={searchInput}
            type="search"
            value={search}
            onChange={e => setSearch(e.target.value)}
            aria-label={tr('history.searchHistory')}
            placeholder={tr('history.botOrMap')}
          />
          <button className="agent-button" disabled={disabled} onClick={event => void open(event.currentTarget)}>
            <FolderOpen size={16} />
            {tr('common.openRecording')}
          </button>
          <button
            type="button"
            className="agent-button history-clear"
            disabled={disabled || !shown.length}
            onClick={event => void deleteRows(event.currentTarget, shown)}
          >
            {query ? tr('history.deleteMatches') : tr('history.clearHistory')}
          </button>
        </div>
      </header>
      {historyError && <p role="alert">{historyError}</p>}
      {!records && !historyError && (
        <p className="workspace-muted" role="status">
          {tr('history.loadingMatchHistory')}
        </p>
      )}
      {reading && (
        <p className="workspace-muted" role="status">
          {tr('history.readingRecording')}
        </p>
      )}
      <div className="observations">
        {shown.map(row => (
          <div className="history-row" key={row.source + '/' + row.id}>
            <div className="history-summary">
              <span>
                {row.source === 'demo' ? tr('history.demo') : tr('history.live')} ·{' '}
                {row.interrupted ? tr('history.disconnected') : tr('history.ended')}
              </span>
              <strong title={displayBot(row)}>{displayBot(row)}</strong>
              <MapName value={row.map} />
              <time title={tr('history.timeObserved')}>{clock(row.elapsed)}</time>
              <span>
                {new Date(row.started).toLocaleString(locale(), {
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
            </div>
            {!!row.clips?.length && (
              <div className="history-clips">
                {row.clips.map((clip, index, clips) => (
                  <button
                    type="button"
                    key={clip.file}
                    className="agent-button"
                    disabled={disabled}
                    title={new Date(clip.started).toLocaleTimeString(locale()) + ' · ' + displayBot(row)}
                    onClick={event => void open(event.currentTarget, clip.file)}
                  >
                    <Play size={13} />
                    {clips.length > 1 ? tr('history.replay') + ' ' + (index + 1) : tr('history.replay')}
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              className="agent-button history-delete"
              aria-label={tr('history.deleteMatchRecordFrom', {
                date: new Date(row.started).toLocaleString(locale()),
                bot: displayBot(row),
              })}
              title={tr('history.deleteRecord')}
              disabled={disabled}
              onClick={event => void deleteRows(event.currentTarget, [row])}
            >
              <Trash2 size={16} />
            </button>
          </div>
        ))}
        {records && !shown.length && !historyError && (
          <p className="workspace-muted">
            {query ? tr('history.noMatchingRecords') : tr('history.recentMatchesWillAppearHereAfter')}
          </p>
        )}
      </div>
    </section>
  );
}
