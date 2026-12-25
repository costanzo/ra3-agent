import { useEffect, useRef, useState } from 'react';
import { Bot, ChevronRight, History, Play, Settings, FolderOpen, X } from 'lucide-react';
import type { LocalBot, RecordingClip } from '../../bot-api';
import type { Feed } from '../../feed';
import { saveObservation, type BattleReport, type RecordRow } from '@/lib/battle-report';
import { botName, type Battle } from '@/lib/use-battle';
import { ReplayInspector, type Review } from './bot-inspector';
import { matchesMap } from '@/lib/map-label';
import { MapName } from './map-name';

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
    const records = JSON.parse(localStorage.getItem(recordsKey) ?? '[]');
    if (!Array.isArray(records)) return [];
    return records
      .filter(
        r =>
          typeof r?.id === 'string' &&
          typeof r.bot === 'string' &&
          typeof r.map === 'string' &&
          Number.isFinite(r.started) &&
          Number.isFinite(r.elapsed) &&
          typeof r.interrupted === 'boolean' &&
          (r.source === 'demo' || r.source === 'native') &&
          (r.clips === undefined ||
            (Array.isArray(r.clips) &&
              r.clips.every(
                (clip: RecordingClip) =>
                  clip?.matchId === r.id &&
                  typeof clip.file === 'string' &&
                  typeof clip.botId === 'string' &&
                  Number.isFinite(clip.started),
              ))) &&
          Array.isArray(r.events) &&
          r.events.every(
            (event: BattleReport['events'][number]) =>
              typeof event?.id === 'string' && typeof event.text === 'string' && Number.isFinite(event.time),
          ),
      )
      .slice(0, 30);
  } catch {
    return [];
  }
}

// A bounded summary, not a recording. It contains no command payloads, chat or model credentials.
export function useRecords(
  feed: Feed,
  id: string | null,
  report: BattleReport,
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
      elapsed: report.elapsed,
      events: report.events.slice(0, 50),
      interrupted: false,
    };
  }, [feed, id, report, map, bot, disconnecting, clip]);
  useEffect(() => {
    try {
      localStorage.setItem(recordsKey, JSON.stringify(records));
    } catch {
      /* Keep the current session usable without disk space. */
    }
  }, [records]);
  return records;
}

export function clock(value: number) {
  const seconds = Math.floor(value);
  return [Math.floor(seconds / 60), seconds % 60].map(v => String(v).padStart(2, '0')).join(':');
}

export function Records({ records, battle }: { records: RecordRow[]; battle: Battle }) {
  const [search, setSearch] = useState('');
  const [botId, setBotId] = useState('');
  const [review, setReview] = useState<Review>();
  const { library, active, busy, pending, request } = battle;
  const bot = !active && library?.items.find(item => item.id === botId);
  const running = pending === 'view-recording' || pending === 'replay' || pending === 'simulate';
  const disabled = busy || running;
  async function open(type: 'replay' | 'simulate', file?: string) {
    if (disabled) return;
    const reply = await request(
      !bot ? { type: 'view-recording', file } : type === 'simulate' ? { type, id: bot.id } : { type, id: bot.id, file },
    );
    if (reply.ok && reply.frames?.length) {
      setReview({ ...reply, frames: reply.frames, strategy: bot ? botName(bot) : undefined });
      window.scrollTo(0, 0);
    }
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
        </div>
      </header>
      <div className="bot-filters replay-tools">
        <label>
          回放方式
          <select
            value={bot ? bot.id : ''}
            disabled={disabled || !!active}
            onChange={event => {
              setBotId(event.target.value);
              setReview(undefined);
            }}
          >
            <option value="">原始决策</option>
            {library?.items.map(item => (
              <option key={item.id} value={item.id}>
                重算 · {botName(item)}
              </option>
            ))}
          </select>
        </label>
        <button className="agent-button" disabled={disabled} onClick={() => void open('replay')}>
          <FolderOpen size={16} />
          打开录制
        </button>
        {bot && (
          <button className="bot-text-button" disabled={disabled} onClick={() => void open('simulate')}>
            离线模拟两局
          </button>
        )}
      </div>
      {active && <p className="workspace-muted">停止机器人后可重算策略。</p>}
      {running && <p role="status">{pending === 'view-recording' ? '正在读取录制…' : '正在重新计算决策…'}</p>}
      {review && !running && (
        <div className="replay-panel bot-diagnostic-body">
          <header>
            <strong title={review.file}>
              {review.summary ? '离线模拟' : '决策回放'}
              {review.strategy && ' · ' + review.strategy}
            </strong>
            <button className="agent-button" onClick={() => setReview(undefined)}>
              <X size={15} />
              关闭回放
            </button>
          </header>
          <ReplayInspector key={review.file} review={review} />
        </div>
      )}
      <div className="observations">
        {shown.map(({ clips = [], ...row }) => (
          <div className="history-row" key={row.source + '/' + row.id}>
            <details>
              <summary>
                <span>
                  {row.source === 'demo' ? '演示' : '实机'} · {row.interrupted ? '连接中断' : '已结束'}
                </span>
                <strong>{row.bot}</strong>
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
                <ChevronRight size={16} />
              </summary>
              <ol>
                {row.events.map(event => (
                  <li key={event.id}>
                    <time>{clock(event.time)}</time>
                    {event.text}
                  </li>
                ))}
              </ol>
            </details>
            {clips.length > 0 && (
              <div className="history-clips">
                {clips.map((clip, index) => (
                  <button
                    type="button"
                    key={clip.file}
                    className="agent-button"
                    disabled={disabled}
                    title={new Date(clip.started).toLocaleTimeString('zh-CN') + ' · ' + row.bot}
                    onClick={() => void open('replay', clip.file)}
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
