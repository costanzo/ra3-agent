import { useEffect, useRef, useState } from 'react';
import { Bot, History, Play, Settings, FolderOpen } from 'lucide-react';
import type { LocalBot, RecordingClip } from '../../bot-api';
import type { Feed } from '../../feed';
import { readObservations, saveObservation, type RecordRow } from '@/lib/battle-report';
import { botName, type Battle } from '@/lib/use-battle';
import type { OpenReplay } from './bot-inspector';
import { matchesMap } from '@/lib/map-label';
import { MapName } from './map-name';
import { clock } from './broadcasts';

const pages = [
  { id: 'play', label: '对战中心', icon: Play },
  { id: 'bots', label: '机器人', icon: Bot },
  { id: 'history', label: '对战记录', icon: History },
  { id: 'settings', label: '设置', icon: Settings },
] as const;
export type Page = (typeof pages)[number]['id'] | 'battle';

export function Sidebar({ page, navigate }: { page: Page; navigate: (page: Page) => void }) {
  return (
    <aside className="app-sidebar">
      <button className="brand" aria-label="RA3 Agent 首页" onClick={() => navigate('play')}>
        <i className="brand-mark" aria-hidden="true" />
        <span>RA3 Agent</span>
      </button>
      <nav aria-label="主导航">
        {pages.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            className={id === 'settings' ? 'nav-settings' : undefined}
            onClick={() => navigate(id)}
            aria-label={label}
            aria-current={id === page ? 'page' : undefined}
          >
            <Icon size={18} />
            <span>{label}</span>
          </button>
        ))}
      </nav>
    </aside>
  );
}

const recordsKey = 'desktop-observations';
function loadRecords(): RecordRow[] {
  try {
    return readObservations(JSON.parse(localStorage.getItem(recordsKey) ?? '[]'));
  } catch {
    return [];
  }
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
  const [records, setRecords] = useState(loadRecords);
  const previous = useRef<RecordRow | null>(null);
  useEffect(() => {
    const current = previous.current;
    const status = feed.connection === 'connected' ? feed.status : null;
    if (current && clip?.matchId === current.id && !current.clips?.some(c => c.file === clip.file)) {
      current.clips = [...(current.clips ?? []), clip];
    }
    if (current && (current.id !== id || current.source !== status?.source)) {
      const row = { ...current, interrupted: !status && !disconnecting };
      setRecords(old => saveObservation(old, row));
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
      bot: bot ? botName(bot) : (last?.bot ?? '手动对局'),
      map,
      source: status.source,
      started: last?.started ?? Date.now(),
      elapsed,
      interrupted: false,
    };
  }, [feed, id, elapsed, map, bot, disconnecting, clip]);
  useEffect(() => {
    try {
      // Older clients discard the whole row (including clips) without an events array.
      localStorage.setItem(recordsKey, JSON.stringify(records.map(row => ({ ...row, events: [] }))));
    } catch {
      /* Keep the current session usable without disk space. */
    }
  }, [records]);
  return records;
}

export function Records({ records, battle, onReplay }: { records: RecordRow[]; battle: Battle; onReplay: OpenReplay }) {
  const [search, setSearch] = useState('');
  const reading = battle.pending === 'view-recording';
  const disabled = battle.busy || reading;
  async function open(trigger: HTMLButtonElement, file?: string) {
    if (disabled) return;
    onReplay(await battle.request({ type: 'view-recording', file }), trigger);
  }
  const query = search.trim().toLowerCase();
  const shown = records.filter(row => row.bot.toLowerCase().includes(query) || matchesMap(row.map, search));
  return (
    <section className="history-page">
      <header className="workspace-title">
        <h1>对战记录</h1>
        <div className="bot-filters">
          <input
            type="search"
            value={search}
            onChange={e => setSearch(e.target.value)}
            aria-label="搜索记录"
            placeholder="机器人或地图"
          />
          <button className="agent-button" disabled={disabled} onClick={event => void open(event.currentTarget)}>
            <FolderOpen size={16} />
            打开录制
          </button>
        </div>
      </header>
      {reading && (
        <p className="workspace-muted" role="status">
          正在读取录制…
        </p>
      )}
      <div className="observations">
        {shown.map(({ clips = [], ...row }) => (
          <div className="history-row" key={row.source + '/' + row.id}>
            <div className="history-summary">
              <span>
                {row.source === 'demo' ? '演示' : '实机'} · {row.interrupted ? '连接中断' : '已结束'}
              </span>
              <strong title={row.bot}>{row.bot}</strong>
              <MapName value={row.map} />
              <time title="观测时长">{clock(row.elapsed)}</time>
              <span>
                {new Date(row.started).toLocaleString('zh-CN', {
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
            </div>
            {clips.length > 0 && (
              <div className="history-clips">
                {clips.map((clip, index) => (
                  <button
                    type="button"
                    key={clip.file}
                    className="agent-button"
                    disabled={disabled}
                    title={new Date(clip.started).toLocaleTimeString('zh-CN') + ' · ' + row.bot}
                    onClick={event => void open(event.currentTarget, clip.file)}
                  >
                    <Play size={13} />
                    {clips.length > 1 ? '回放 ' + (index + 1) : '回放'}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
        {!shown.length && (
          <p className="workspace-muted">{search ? '没有匹配的记录' : '对局结束后，这里会保留最近的观测记录。'}</p>
        )}
      </div>
    </section>
  );
}
