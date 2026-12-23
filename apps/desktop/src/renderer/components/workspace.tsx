import { useEffect, useRef, useState } from 'react';
import { Bot, ChevronRight, History, PanelLeftClose, PanelLeftOpen, Play, Settings } from 'lucide-react';
import type { LocalBot } from '../../bot-api';
import type { Feed } from '../../feed';
import { saveObservation, type BattleReport, type RecordRow } from '@/lib/battle-report';
import { botName } from '@/lib/use-battle';
import { CommandHistory } from './command-history';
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
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('desktop-nav') === 'compact');
  const toggle = collapsed ? '展开侧边栏' : '收起侧边栏';
  const Toggle = collapsed ? PanelLeftOpen : PanelLeftClose;
  return (
    <aside className="app-sidebar" data-collapsed={collapsed}>
      <button className="brand" aria-label="RA3 Agent 首页" onClick={() => navigate('play')}>
        <i className="brand-mark" aria-hidden="true" />
        <span>RA3 Agent</span>
      </button>
      <nav id="navigation" aria-label="主导航">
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
        <button
          className="nav-toggle"
          aria-label={toggle}
          aria-controls="navigation"
          aria-expanded={!collapsed}
          onClick={() => {
            localStorage.setItem('desktop-nav', collapsed ? 'full' : 'compact');
            setCollapsed(!collapsed);
          }}
        >
          <Toggle size={18} />
          <span>{toggle}</span>
        </button>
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
) {
  const [records, setRecords] = useState(loadRecords);
  const previous = useRef<RecordRow | null>(null);
  useEffect(() => {
    const current = previous.current;
    const status = feed.connection === 'connected' ? feed.status : null;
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
      bot: bot ? botName(bot) : (last?.bot ?? '手动对局'),
      map,
      source: status.source,
      started: last?.started ?? Date.now(),
      elapsed: report.elapsed,
      events: report.events.slice(0, 50),
      interrupted: false,
    };
  }, [feed, id, report, map, bot, disconnecting]);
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

export function Records({ records }: { records: RecordRow[] }) {
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const shown = records.filter(row => row.bot.toLowerCase().includes(query) || matchesMap(row.map, search));
  return (
    <section className="observations">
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
      {shown.map(row => (
        <details key={row.source + '/' + row.id}>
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
      ))}
      {!shown.length && (
        <p className="workspace-muted">{search ? '没有匹配的记录' : '对局结束后，这里会保留最近的观测记录。'}</p>
      )}
      <CommandHistory hideEmpty />
    </section>
  );
}
