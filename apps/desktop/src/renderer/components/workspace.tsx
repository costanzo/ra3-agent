import { useEffect, useRef, useState } from 'react';
import { Bot, ChevronLeft, ChevronRight, History, Play, Settings } from 'lucide-react';
import type { LocalBot } from '../../bot-api';
import type { Feed } from '../../feed';
import type { BattleReport } from '@/lib/battle-report';
import { botName, type Battle } from '@/lib/use-battle';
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
  const Arrow = collapsed ? ChevronRight : ChevronLeft;
  return (
    <aside className="app-sidebar" data-collapsed={collapsed}>
      <button className="brand" aria-label="RA3 Agent 首页" onClick={() => navigate('play')}>
        <i className="brand-mark" aria-hidden="true" />
        <span>RA3 Agent</span>
      </button>
      <button
        className="nav-toggle"
        aria-label={toggle}
        title={toggle}
        aria-controls="navigation"
        aria-expanded={!collapsed}
        onClick={() => {
          localStorage.setItem('desktop-nav', collapsed ? 'full' : 'compact');
          setCollapsed(!collapsed);
        }}
      >
        <Arrow size={16} />
      </button>
      <nav id="navigation" aria-label="主导航">
        {pages.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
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

export function HomePreview({ battle, manage }: { battle: Battle; manage: () => void }) {
  const bot = battle.active ?? battle.selected;
  const rush = bot?.id === 'allied-infantry-rush';
  const needsSelection = bot?.id !== battle.selected?.id;

  async function openDetails() {
    if (!bot) return;
    if (needsSelection) {
      const reply = await battle.request({ type: 'select', id: bot.id });
      if (!reply.ok) return;
    }
    manage();
  }

  return (
    <figure className="home-preview">
      <div>
        <svg viewBox="0 0 760 540" aria-hidden="true">
          <path
            fill="#ff9a81"
            stroke="#542d23"
            strokeWidth="3"
            d="M635 114l18 18-18 18-18-18zM596 132l10 10-10 10-10-10zM649 166l10 10-10 10-10-10z"
          />
          <path
            d={'M129 385 Q153 315 235 338 ' + (rush ? 'Q401 227 571 196' : 'Q302 267 370 267')}
            fill="none"
            stroke="#e3f8ac"
            strokeWidth="3"
            strokeDasharray="9 7"
          />
          <path
            d="M115 370h28v28h-28zM86 378h16v16h-16zM122 411h16v16h-16z"
            fill="#d6ec99"
            stroke="#233c22"
            strokeWidth="3"
          />
          <g transform={rush ? 'translate(571 196)' : 'translate(370 267)'}>
            <circle r="44" fill="#d6ec99" fillOpacity=".12" stroke="#d6ec99" strokeWidth="2" />
            <circle r="8" fill="#ebffb9" stroke="#243918" strokeWidth="2" />
            <path d="M0-55v22M0 55v-22M-55 0h22M55 0h-22" stroke="#e3f8ac" strokeWidth="3" />
          </g>
        </svg>
        <span>战术示意图</span>
      </div>
      {bot && (
        <figcaption>
          <h2>
            <button
              type="button"
              aria-label={`查看${botName(bot)}的详情`}
              disabled={needsSelection && battle.busy}
              onClick={openDetails}
            >
              {botName(bot)}
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          </h2>
          {bot.metadata?.description && <p>{bot.metadata.description}</p>}
        </figcaption>
      )}
    </figure>
  );
}

type RecordRow = {
  id: string;
  bot: string;
  map: string;
  source: 'demo' | 'native';
  started: number;
  elapsed: number;
  events: BattleReport['events'];
  interrupted: boolean;
};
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
    const id = status?.gamePhase === 'in_match' ? status.matchId : null;
    if (current && current.id !== id) {
      const row = { ...current, interrupted: !status && !disconnecting };
      setRecords(old => [row, ...old.filter(item => item.id !== row.id)].slice(0, 30));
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
    const last = current?.id === id ? current : null;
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
  }, [feed, report, map, bot, disconnecting]);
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

export function Records({ records, showAll }: { records: RecordRow[]; showAll?: () => void }) {
  const [search, setSearch] = useState('');
  const shown = showAll
    ? records.slice(0, 3)
    : records.filter(row => row.bot.toLowerCase().includes(search.trim().toLowerCase()) || matchesMap(row.map, search));
  return (
    <section className="observations">
      <header className="workspace-title">
        {showAll ? (
          <>
            <h2>最近对战</h2>
            <button className="bot-text-button" onClick={showAll}>
              全部记录 <ChevronRight size={15} />
            </button>
          </>
        ) : (
          <>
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
          </>
        )}
      </header>
      {shown.map(row => (
        <details key={row.id}>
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
      {!showAll && <CommandHistory hideEmpty />}
    </section>
  );
}
