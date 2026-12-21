import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Feed } from '../feed';
import type { UnitRosterView } from '../unit-roster';
import { BattleBar, BattleSetup, Settings } from '@/components/battle';
import { useBattle } from '@/lib/use-battle';
import { useGameDock } from '@/lib/use-game-dock';
import { AgentControls } from '@/components/agent-controls';
import { BotManagerPage } from '@/components/bot-manager';
import { emptyMap, MatchMapTracker, type MapObjects } from '@/lib/map-objects';
import { BattleReportTracker, emptyReport, type BattleReport } from '@/lib/battle-report';
import { BattleScreen } from '@/components/battle-screen';
import { HomePreview, Records, Sidebar, useRecords, type Page } from '@/components/workspace';

function useRa3Feed() {
  const [view, setView] = useState<{ feed: Feed; objects: MapObjects; report: BattleReport }>({
    feed: { connection: 'connecting' },
    objects: emptyMap,
    report: emptyReport,
  });

  useEffect(() => {
    const api = window.ra3;
    if (!api) return;

    let active = true;
    let receivedUpdate = false;
    const map = new MatchMapTracker();
    const tracker = new BattleReportTracker();
    const receive = (feed: Feed) => setView({ feed, objects: map.receive(feed), report: tracker.receive(feed) });
    const unsubscribe = api.onFeedChanged(nextFeed => {
      if (!active) return;
      receivedUpdate = true;
      receive(nextFeed);
    });

    // A pushed feed takes precedence over the initial read if they overlap.
    void api.getFeed().then(
      currentFeed => {
        if (active && !receivedUpdate) receive(currentFeed);
      },
      () => {
        if (active && !receivedUpdate) receive({ connection: 'disconnected' });
      },
    );

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return view;
}

function useUnitRoster(): UnitRosterView | undefined {
  const [roster, setRoster] = useState<UnitRosterView>();
  useEffect(() => {
    const api = window.ra3;
    if (!api) return;
    let active = true;
    let receivedUpdate = false;
    const unsubscribe = api.onUnitRosterChanged(next => {
      receivedUpdate = true;
      if (active) setRoster(next);
    });
    void api.getUnitRoster().then(
      current => {
        if (active && !receivedUpdate) setRoster(current);
      },
      () => {},
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  return roster;
}

function MatchOverview() {
  const { feed, objects, report } = useRa3Feed();
  const roster = useUnitRoster();
  const battle = useBattle(feed);
  const [page, setPage] = useState<Page>('play');
  const [visitedBots, setVisitedBots] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'game' | 'advisor'>('game');
  const [theme, setTheme] = useState(() => localStorage.getItem('desktop-theme') || 'dark');
  const main = useRef<HTMLElement>(null);
  const status = feed.connection === 'connected' ? feed.status : null;
  const id = status?.gamePhase === 'in_match' ? status.matchId : null;
  const snapshot = feed.connection === 'connected' && id && feed.snapshot?.matchId === id ? feed.snapshot : null;
  const currentRoster = id && roster?.matchId === id ? roster : undefined;
  const inBattle = !!id && page === 'battle';
  const dock = useGameDock(inBattle && status?.source === 'native' && battle.library?.nativeAvailable ? id : null);
  const matchKey = id && status ? status.source + '/' + id : null;
  const [mapName, setMapName] = useState<{ key: string; name: string }>();
  const updateName = useCallback(
    (name: string) => {
      if (matchKey) setMapName({ key: matchKey, name });
    },
    [matchKey],
  );
  const name = mapName?.key === matchKey ? mapName.name : status?.source === 'demo' ? '演示地图' : '对局地图';
  const records = useRecords(feed, report, name, battle.active, battle.pending === 'stop-launcher');
  const connection = status
    ? status.source === 'demo'
      ? '演示已连接'
      : '实机已连接'
    : feed.connection === 'connecting'
      ? '正在连接'
      : '启动器未连接';

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('desktop-theme', theme);
  }, [theme]);
  useEffect(() => {
    setPage(previous => (id && previous === 'play' ? 'battle' : !id && previous === 'battle' ? 'play' : previous));
  }, [id]);
  useEffect(() => {
    window.scrollTo(0, 0);
    main.current?.focus({ preventScroll: true });
  }, [page, id]);
  function navigate(next: Page, tab: 'game' | 'advisor' = 'game') {
    if (next === 'bots') setVisitedBots(true);
    if (next === 'settings') setSettingsTab(tab);
    setPage(next);
  }
  const connect = (
    <button
      className="connection"
      id="connection"
      data-state={feed.connection}
      title="查看连接设置"
      onClick={() => navigate('settings')}
    >
      <span id="source-label" role="status">
        {connection}
      </span>
    </button>
  );
  const bar = (
    <BattleBar
      feed={feed}
      battle={battle}
      back={id && !inBattle ? () => navigate('battle') : undefined}
      setup={inBattle ? () => navigate('play') : undefined}
    />
  );
  return (
    <div className={inBattle ? 'desktop-battle' : 'desktop-workspace'} data-docked={!!dock.size} style={dock.style}>
      {!inBattle && <Sidebar page={page} navigate={navigate} />}
      <div className="workspace-body">
        {!inBattle && bar}
        <main ref={main} tabIndex={-1}>
          {(battle.error || (inBattle && dock.error)) && (
            <div className="battle-error" role="alert">
              <span>{battle.error || dock.error}</span>
              <button className="bot-text-button" onClick={battle.error ? battle.clearError : dock.clearError}>
                关闭
              </button>
            </div>
          )}
          {page === 'play' && (
            <>
              <header className="workspace-title">
                <h1>对战中心</h1>
                {connect}
              </header>
              <div className="launch">
                <BattleSetup
                  battle={battle}
                  feed={feed}
                  manage={() => navigate('bots')}
                  resume={() => navigate('battle')}
                  settings={() => navigate('settings')}
                />
                <HomePreview battle={battle} manage={() => navigate('bots')} />
              </div>
              <Records records={records} showAll={() => navigate('history')} />
            </>
          )}
          <div hidden={page !== 'play' || !!battle.active}>
            {!battle.active && (
              <details className="squad-tools">
                <summary>内置小队指挥</summary>
                <AgentControls roster={currentRoster} status={battle.agent} />
              </details>
            )}
          </div>
          {visitedBots && (
            <div hidden={page !== 'bots'}>
              <header className="workspace-title">
                <h1>机器人</h1>
                {connect}
              </header>
              <BotManagerPage feed={feed} battle={battle} />
            </div>
          )}
          {page === 'history' && <Records records={records} />}
          {page === 'settings' && (
            <Settings feed={feed} battle={battle} initial={settingsTab} theme={theme} setTheme={setTheme} dock={dock} />
          )}
          {id && status && (
            <div hidden={!inBattle} className="match-view">
              <BattleScreen
                key={matchKey}
                matchId={id}
                feed={feed}
                status={status}
                snapshot={snapshot}
                roster={currentRoster}
                objects={objects}
                report={report}
                battle={battle}
                visible={inBattle}
                waiting={waitingMessage(feed)}
                mapName={name}
                onMapName={updateName}
                back={() => navigate('play')}
                settings={() => navigate('settings', 'advisor')}
                connection={connect}
                dock={dock}
              />
            </div>
          )}
        </main>
        {inBattle && !dock.size && bar}
      </div>
    </div>
  );
}

function waitingMessage(feed: Feed): string {
  if (feed.connection === 'connecting') return '正在连接本地启动器…';
  if (feed.connection === 'disconnected') return '在「对战中心」准备对战，连接后即可查看地图。';
  if (feed.status.buildSupport === 'unsupported') return '当前游戏构建暂未适配。';
  if (feed.status.gamePhase === 'waiting_for_game') return '等待 Windows 上的红色警戒 3 游戏进程。';
  if (feed.status.source === 'native' && feed.status.gamePhase === 'unknown') {
    return '已检测到游戏进程，当前对局状态待确认。';
  }
  if (feed.status.gamePhase === 'in_match') {
    if (feed.snapshotReason === 'capture_unavailable') {
      return feed.status.localPlayerCredits === undefined ? '实时资金和单位数据尚不可用。' : '单位数据尚不可用。';
    }
    return feed.snapshotReason === 'temporarily_unavailable'
      ? '暂时无法取得当前快照。'
      : '正在等待当前对局的第一份快照。';
  }
  return '进入对局后会显示资金和单位。';
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing React root');
createRoot(root).render(<MatchOverview />);
