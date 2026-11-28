import { useEffect, useState } from 'react';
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
  const currentCredits = snapshot?.player.credits ?? status?.localPlayerCredits;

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
        <Card className="metrics-panel gap-0 p-0 shadow-none">
          <dl className="metrics">
            <div>
              <dt>对局状态</dt>
              <dd id="phase">{status ? phases[status.gamePhase] : '—'}</dd>
            </div>
            <div>
              <dt>己方资金</dt>
              <dd id="credits" className="number">{currentCredits === undefined ? '—' : counts.format(currentCredits)}</dd>
            </div>
            <div>
              <dt>己方单位</dt>
              <dd id="unit-count" className="number">{snapshot ? counts.format(snapshot.unitCount) : '—'}</dd>
            </div>
            <div>
              <dt>游戏构建</dt>
              <dd id="build" className="build">{status?.gameBuild ?? '—'}</dd>
            </div>
          </dl>
        </Card>
        <UnitsPanel snapshot={snapshot} waiting={waitingMessage(feed)} />
      </main>
    </>
  );
}

function UnitsPanel({ snapshot, waiting }: { snapshot: Snapshot | null; waiting: string }) {
  return (
    <section aria-labelledby="units-heading">
      <Card className="units gap-0 p-0 shadow-none">
        <CardHeader className="units-header">
          <h2 id="units-heading">己方单位</h2>
          {snapshot && (
            <span id="sample-info" className="sample-info" data-stale={snapshot.freshness === 'stale'}>
              {snapshot.freshness === 'stale' ? '快照已过期 · ' : '更新于 '}
              {sampleTime.format(new Date(snapshot.capturedAt))}
            </span>
          )}
        </CardHeader>
        {snapshot?.units.length ? (
          <>
            <Table id="units-table" aria-labelledby="units-heading">
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">类型</TableHead>
                  <TableHead scope="col">X</TableHead>
                  <TableHead scope="col">Y</TableHead>
                  <TableHead scope="col">Z</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody id="units-body">
                {snapshot.units.map((unit, index) => (
                  <TableRow key={index}>
                    <TableCell title={unit.typeId}>{unit.name === '?' ? unit.typeId : unit.name}</TableCell>
                    <TableCell>{coordinate.format(unit.position.x)}</TableCell>
                    <TableCell>{coordinate.format(unit.position.y)}</TableCell>
                    <TableCell>{coordinate.format(unit.position.z)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {snapshot.unitCount > snapshot.units.length && (
              <p id="unit-limit" className="unit-limit">
                已显示 {snapshot.units.length} / {snapshot.unitCount} 个单位
              </p>
            )}
          </>
        ) : (
          <p id="notice" className="notice">
            {snapshot ? (snapshot.unitCount > 0 ? '这一份快照暂时没有可显示的单位坐标。' : '当前没有己方单位。') : waiting}
          </p>
        )}
      </Card>
    </section>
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
  return '进入对局后会显示己方资金和单位。';
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing React root');
createRoot(root).render(<MatchOverview />);
