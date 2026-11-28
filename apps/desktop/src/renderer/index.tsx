import { type KeyboardEvent, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

import type { Feed, Snapshot, Status } from '../feed';
import { Card, CardHeader } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

const phases: Record<Status['gamePhase'], string> = {
  waiting_for_game: '等待游戏',
  unknown: '未识别',
  menu: '游戏菜单',
  loading: '载入中',
  in_match: '对局中',
};
const connections: Record<Feed['connection'], string> = {
  connecting: '正在连接',
  disconnected: '启动器未连接',
  connected: '启动器已连接',
};

const counts = new Intl.NumberFormat('zh-CN');
const coordinate = new Intl.NumberFormat('zh-CN', { useGrouping: false, maximumFractionDigits: 1 });
const sampleTime = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium', hour12: false });

function useRa3Feed(): Feed {
  const [feed, setFeed] = useState<Feed>({ connection: 'connecting' });

  useEffect(() => {
    const api = window.ra3;
    if (!api) return;

    let active = true;
    let receivedUpdate = false;
    const unsubscribe = api.onFeedChanged((nextFeed) => {
      if (!active) return;
      receivedUpdate = true;
      setFeed(nextFeed);
    });

    // A pushed feed takes precedence over the initial read if they overlap.
    void api.getFeed().then(
      (currentFeed) => {
        if (active && !receivedUpdate) setFeed(currentFeed);
      },
      () => {
        if (active && !receivedUpdate) setFeed({ connection: 'disconnected' });
      },
    );

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return feed;
}

function MatchOverview() {
  const feed = useRa3Feed();
  const status = feed.connection === 'connected' ? feed.status : null;
  const snapshot = feed.connection === 'connected' ? feed.snapshot : null;

  return (
    <>
      <header className="topbar">
        <div className="brand">RA3 <span>Agent</span></div>
        <div className="connection" id="connection" data-state={feed.connection} role="status">
          {connections[feed.connection]}
        </div>
      </header>
      <main>
        <div className="page-heading">
          <h1>对局概览</h1>
          {status && (
            <span id="source-label" className="source-label">
              {status.source === 'demo' ? '演示数据' : '原生检测'}
            </span>
          )}
        </div>
        <PlayerOverview key={status?.matchId ?? 'no-match'} status={status} snapshot={snapshot} waiting={waitingMessage(feed)} />
      </main>
    </>
  );
}

function PlayerOverview({ status, snapshot, waiting }: { status: Status | null; snapshot: Snapshot | null; waiting: string }) {
  const [selectedAlly, setSelectedAlly] = useState<number | null>(null);
  const allies = snapshot?.allies ?? [];
  const ally = allies.find(({ player }) => player.id === selectedAlly);
  const selectedId = ally?.player.id ?? null;
  const currentCredits = ally ? ally.player.credits : snapshot?.player.credits ?? status?.localPlayerCredits;
  const unitData = ally ?? snapshot;
  const hasTabs = allies.length > 0;

  return (
    <>
      {hasTabs && (
        <div className="player-tabs" role="tablist" aria-label="查看玩家" onKeyDown={navigatePlayerTabs}>
          {[null, ...allies.map(({ player }) => player.id)].map((playerId) => (
            <button
              key={playerId ?? 'local'}
              id={playerTabId(playerId)}
              className="player-tab"
              type="button"
              role="tab"
              aria-controls="player-panel"
              aria-selected={playerId === selectedId}
              tabIndex={playerId === selectedId ? 0 : -1}
              onClick={() => setSelectedAlly(playerId)}
            >
              {playerId === null ? '我' : `玩家 ${playerId}`}
            </button>
          ))}
        </div>
      )}
      <div
        id={hasTabs ? 'player-panel' : undefined}
        role={hasTabs ? 'tabpanel' : undefined}
        aria-labelledby={hasTabs ? playerTabId(selectedId) : undefined}
        tabIndex={hasTabs ? 0 : undefined}
      >
        <Card className="metrics-panel gap-0 p-0 shadow-none">
          <dl className="metrics">
            <div>
              <dt>对局状态</dt>
              <dd id="phase">{status ? phases[status.gamePhase] : '—'}</dd>
            </div>
            <div>
              <dt>资金</dt>
              <dd id="credits" className="number">{currentCredits == null ? '—' : counts.format(currentCredits)}</dd>
            </div>
            <div>
              <dt>单位</dt>
              <dd id="unit-count" className="number">{unitData ? counts.format(unitData.unitCount) : '—'}</dd>
            </div>
            <div>
              <dt>游戏构建</dt>
              <dd id="build" className="build">{status?.gameBuild ?? '—'}</dd>
            </div>
          </dl>
        </Card>
        <UnitsPanel
          snapshot={snapshot}
          unitData={unitData}
          label={selectedId === null ? '我的单位' : `玩家 ${selectedId} 的单位`}
          waiting={waiting}
        />
      </div>
    </>
  );
}

function playerTabId(playerId: number | null): string {
  return `player-tab-${playerId ?? 'local'}`;
}

function navigatePlayerTabs(event: KeyboardEvent<HTMLDivElement>): void {
  if (!(event.target instanceof HTMLButtonElement)) return;
  const tabs = Array.from(event.currentTarget.querySelectorAll('button'));
  const index = tabs.indexOf(event.target);
  let next: number;
  switch (event.key) {
    case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break;
    case 'ArrowRight': next = (index + 1) % tabs.length; break;
    case 'Home': next = 0; break;
    case 'End': next = tabs.length - 1; break;
    default: return;
  }
  event.preventDefault();
  tabs[next]?.focus();
  tabs[next]?.click();
}

function UnitsPanel({ snapshot, unitData, label, waiting }: {
  snapshot: Snapshot | null;
  unitData: Pick<Snapshot, 'units' | 'unitCount'> | null;
  label: string;
  waiting: string;
}) {
  return (
    <section aria-labelledby="units-heading">
      <Card className="units gap-0 p-0 shadow-none">
        <CardHeader className="units-header">
          <h2 id="units-heading">单位坐标</h2>
          {snapshot && (
            <span id="sample-info" className="sample-info" data-stale={snapshot.freshness === 'stale'}>
              {snapshot.freshness === 'stale' ? '快照已过期 · ' : '更新于 '}
              {sampleTime.format(new Date(snapshot.capturedAt))}
            </span>
          )}
        </CardHeader>
        {unitData ? (
          <UnitTable units={unitData.units} count={unitData.unitCount} label={label} />
        ) : (
          <p id="notice" className="notice">{waiting}</p>
        )}
      </Card>
    </section>
  );
}

function UnitTable({ units, count, label }: { units: Snapshot['units']; count: number; label: string }) {
  if (units.length === 0) {
    return <p className="notice">{count > 0 ? '暂时没有可显示的单位坐标。' : '当前没有已识别单位。'}</p>;
  }

  return (
    <>
      <Table aria-label={label}>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">类型</TableHead>
            <TableHead scope="col">X</TableHead>
            <TableHead scope="col">Y</TableHead>
            <TableHead scope="col">Z</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {units.map((unit, index) => (
            <TableRow key={index}>
              <TableCell title={unit.typeId}>{unit.name === '?' ? unit.typeId : unit.name}</TableCell>
              <TableCell>{coordinate.format(unit.position.x)}</TableCell>
              <TableCell>{coordinate.format(unit.position.y)}</TableCell>
              <TableCell>{coordinate.format(unit.position.z)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {count > units.length && <p className="unit-limit">已显示 {units.length} / {count} 个单位</p>}
    </>
  );
}

function waitingMessage(feed: Feed): string {
  if (feed.connection === 'connecting') return '正在连接本地启动器…';
  if (feed.connection === 'disconnected') return '请启动 RA3 Agent Launcher。连接建立后会自动更新。';
  if (feed.status.buildSupport === 'unsupported') return '当前游戏构建暂未适配。';
  if (feed.status.gamePhase === 'waiting_for_game') return '等待 Windows 上的红色警戒 3 游戏进程。';
  if (feed.status.source === 'native' && feed.status.gamePhase === 'unknown') {
    return '已检测到游戏进程，当前对局状态待确认。';
  }
  if (feed.status.gamePhase === 'in_match') {
    if (feed.snapshotReason === 'capture_unavailable') {
      return feed.status.localPlayerCredits === undefined
        ? '实时资金和单位数据尚不可用。'
        : '单位数据尚不可用。';
    }
    return feed.snapshotReason === 'temporarily_unavailable' ? '暂时无法取得当前快照。' : '正在等待当前对局的第一份快照。';
  }
  return '进入对局后会显示资金和单位。';
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing React root');
createRoot(root).render(<MatchOverview />);
