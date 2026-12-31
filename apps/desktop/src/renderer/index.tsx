import { useTranslation } from 'react-i18next';
import { resolveLanguage, type LanguageState } from '../i18n/languages';
import { i18n, tr } from '../i18n';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { joinedMatchId, type Feed } from '../feed';
import type { UnitRosterView } from '../unit-roster';
import { BattleBar, BattleSetup, Settings } from '@/components/battle';
import { useBattle } from '@/lib/use-battle';
import { useGameDock } from '@/lib/use-game-dock';
import { BotManagerPage } from '@/components/bot-manager';
import { emptyMap, MatchMapTracker, type MapObjects } from '@/lib/map-objects';
import { BattleReportTracker, emptyReport, type BattleReport } from '@/lib/battle-report';
import { BattleScreen } from '@/components/battle-screen';
import { Records, Sidebar, useRecords, type Page } from '@/components/workspace';
import { ReplayPage, type OpenReplay, type Review } from '@/components/bot-inspector';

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

function MatchOverview({ initial }: { initial: LanguageState }) {
  useTranslation(undefined, { i18n });
  const [language, setLanguage] = useState(initial);
  const { feed, objects, report } = useRa3Feed();
  const roster = useUnitRoster();
  const battle = useBattle(feed);
  const [screen, setScreen] = useState<Page | Review>('play');
  const page = typeof screen === 'string' ? screen : 'replay';
  const replayPosition = useRef<{ top: number; trigger: HTMLButtonElement } | null>(null);
  const replayOrigin = typeof screen !== 'string' && screen.simulationBot ? 'bots' : 'history';
  const closeReplay = useCallback(() => setScreen(replayOrigin), [replayOrigin]);
  const resumeBattle = useCallback(() => setScreen('battle'), []);
  const [visitedBots, setVisitedBots] = useState(false);
  const [theme, setTheme] = useState(() => localStorage.getItem('desktop-theme') || 'dark');
  const main = useRef<HTMLElement>(null);
  const status = feed.connection === 'connected' ? feed.status : null;
  const [joined, setJoined] = useState<string | null>(null);
  const id = joinedMatchId(feed, !!battle.active, joined);
  useEffect(() => {
    setJoined(id);
  }, [id]);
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
  const history = useRecords(
    feed,
    id,
    report.elapsed,
    name,
    battle.active,
    battle.pending === 'switch-mode',
    battle.library?.lastRecording,
  );

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('desktop-theme', theme);
  }, [theme]);
  useEffect(() => {
    setScreen(previous => (id && previous === 'play' ? 'battle' : !id && previous === 'battle' ? 'play' : previous));
  }, [id]);
  useLayoutEffect(() => {
    const previous = page === 'history' || page === 'bots' ? replayPosition.current : null;
    if (page !== 'replay') replayPosition.current = null;
    window.scrollTo(0, previous?.top ?? 0);
    const target = previous?.trigger.isConnected ? previous.trigger : main.current;
    target?.focus({ preventScroll: true });
  }, [page, page === 'replay' ? null : id]);
  const openReplay: OpenReplay = (reply, trigger, simulationBot) => {
    if (!reply.ok || !reply.frames?.length || !reply.battles?.length) return;
    // The robot page stays mounted when hidden. A late result must not interrupt another page.
    if (!trigger.isConnected || trigger.closest('[hidden]')) return;
    replayPosition.current = { top: window.scrollY, trigger };
    setScreen({ ...reply, frames: reply.frames, battles: reply.battles, simulationBot });
  };
  function navigate(next: Page) {
    if (next === 'bots') setVisitedBots(true);
    setScreen(next);
  }
  const bar = (
    <BattleBar
      feed={feed}
      battle={battle}
      back={id && !inBattle ? () => navigate('battle') : undefined}
      setup={inBattle ? () => navigate('play') : undefined}
    />
  );
  return (
    <div
      className={inBattle ? 'desktop-battle' : page === 'replay' ? 'desktop-replay' : 'desktop-workspace'}
      data-docked={!!dock.size}
      style={dock.style}
    >
      {!inBattle && page !== 'replay' && <Sidebar page={page} navigate={navigate} />}
      <div className="workspace-body" data-page={page}>
        {!inBattle && page !== 'replay' && bar}
        <main ref={main} tabIndex={-1}>
          {(battle.error || (inBattle && dock.error)) && (
            <div className="battle-error" role="alert">
              <span>{battle.error || dock.error}</span>
              <button className="bot-text-button" onClick={battle.error ? battle.clearError : dock.clearError}>
                {tr('common.close')}
              </button>
            </div>
          )}
          {page === 'play' && (
            <>
              <header className="workspace-title">
                <h1>{tr('common.battleCenter')}</h1>
              </header>
              <BattleSetup
                battle={battle}
                feed={feed}
                inMatch={!!id}
                manage={() => navigate('bots')}
                resume={() => navigate('battle')}
                settings={() => navigate('settings')}
              />
            </>
          )}
          {visitedBots && (
            <div hidden={page !== 'bots'}>
              <header className="workspace-title">
                <h1>{tr('common.bots')}</h1>
              </header>
              <BotManagerPage feed={feed} battle={battle} onReplay={openReplay} />
            </div>
          )}
          {(page === 'history' || (page === 'replay' && replayOrigin === 'history')) && (
            <div hidden={page === 'replay'}>
              <Records {...history} battle={battle} onReplay={openReplay} />
            </div>
          )}
          {typeof screen !== 'string' && (
            <ReplayPage review={screen} onBack={closeReplay} onResume={id ? resumeBattle : undefined} />
          )}
          {page === 'settings' && (
            <Settings
              language={language}
              onLanguage={setLanguage}
              feed={feed}
              battle={battle}
              theme={theme}
              setTheme={setTheme}
              dock={dock}
            />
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
                gameSettings={() => navigate('settings')}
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
  if (feed.connection !== 'connected') return tr('common.preparingMatch');
  if (feed.status.buildSupport === 'unsupported') return tr('setup.thisGameBuildIsUnsupported');
  if (feed.status.gamePhase === 'waiting_for_game') return tr('setup.waitingForRedAlert3On');
  if (feed.status.source === 'native' && feed.status.gamePhase === 'unknown') {
    return tr('setup.gameDetectedCheckingMatchStatusLabel');
  }
  if (feed.status.gamePhase === 'in_match') {
    if (feed.snapshotReason === 'capture_unavailable') {
      return feed.status.localPlayerCredits === undefined
        ? tr('setup.liveCreditsAndUnitDataUnavailable')
        : tr('setup.unitDataUnavailable');
    }
    return feed.snapshotReason === 'temporarily_unavailable'
      ? tr('setup.currentSnapshotTemporarilyUnavailable')
      : tr('setup.waitingForTheFirstSnapshotOf');
  }
  return tr('setup.creditsAndUnitsAppearWhenA');
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing React root');
async function mount(element: HTMLElement) {
  const fallback = () => resolveLanguage('system', navigator.languages);
  const initial = (await window.ra3?.getLanguage?.().catch(fallback)) ?? fallback();
  document.documentElement.lang = initial.locale;
  await i18n.changeLanguage(initial.locale);
  createRoot(element).render(<MatchOverview initial={initial} />);
}
void mount(root);
