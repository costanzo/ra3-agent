import { tr } from '../../i18n';
import { useEffect, useState } from 'react';
import type { AgentMode, AgentStatus } from '../../agent-api';
import type { BotLibrary, BotReply, BotRequest } from '../../bot-api';
import type { Feed } from '../../feed';

export { botName } from '../../i18n/game';
export { canTakeControl } from '../../feed';

export function battleStatusKey(feed: Feed, agent?: AgentStatus) {
  if (feed.connection === 'connecting') return 'setup.preparingMatch';
  if (feed.connection !== 'connected') return 'setup.reconnecting';
  if (feed.status.buildSupport === 'unsupported') return 'setup.unsupportedGameVersion';
  switch (feed.status.gamePhase) {
    case 'waiting_for_game':
      return 'setup.waitingForGame';
    case 'unknown':
      return 'setup.detectingGame';
    case 'menu':
      return 'setup.waitingForMatch';
    case 'loading':
      return 'setup.loadingMatch';
  }
  if (agent?.bot?.error) return 'common.runFailed';
  if (!feed.snapshot || feed.status.matchId !== agent?.matchId) return 'setup.waitingForBattleData';
  if (feed.snapshot.freshness === 'stale') return 'common.snapshotExpired';
  if (!agent?.canObserve) return 'common.waitingForFreshData';
  if (!agent.bot) return 'common.inMatch';
  if (agent.mode === 'paused') return 'common.paused';
  if (agent.bot.sequence === undefined) return 'setup.waitingForFirstDecision';
  if (!agent.canControl) return 'setup.noControllableUnits';
  return agent.mode === 'control' ? 'setup.autoControlActive' : 'common.observeOnly';
}
export function battleStatus(feed: Feed, agent?: AgentStatus) {
  return tr(battleStatusKey(feed, agent));
}

export function useBattle(feed: Feed) {
  const [library, setLibrary] = useState<BotLibrary>();
  const [demo, setDemo] = useState(() => localStorage.getItem('desktop-demo') === 'true');
  const [agent, setAgent] = useState<AgentStatus>();
  const [pending, setPending] = useState<BotRequest['type']>();
  const [changingMode, setChangingMode] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const api = window.ra3;
    if (!api?.getBotLibrary) return;
    let active = true;
    let libraryUpdated = false;
    let agentUpdated = false;
    const unsubscribeLibrary = api.onBotLibraryChanged(value => {
      libraryUpdated = true;
      setLibrary(value);
    });
    const unsubscribeAgent = api.onAgentStatusChanged(value => {
      agentUpdated = true;
      setAgent(value);
    });
    void api.getBotLibrary().then(
      value => {
        if (active && !libraryUpdated) setLibrary(value);
      },
      () => {
        if (active) setError(tr('setup.cannotLoadBots'));
      },
    );
    void api.getAgentStatus().then(
      value => {
        if (active && !agentUpdated) setAgent(value);
      },
      () => {
        if (active) setError(tr('setup.cannotReadBotStatus'));
      },
    );
    return () => {
      active = false;
      unsubscribeLibrary();
      unsubscribeAgent();
    };
  }, []);

  async function request(value: BotRequest): Promise<BotReply> {
    // Cancel and finish requests may run while the original task is pending.
    const interrupt = value.type === 'cancel-benchmark' || value.type === 'finish-record' || value.type === 'stop';
    if (!interrupt) setPending(value.type);
    setError('');
    try {
      const reply = await window.ra3.requestBot(value);
      if (!reply.ok) setError(reply.reason);
      return reply;
    } catch {
      const reason = tr('setup.operationFailedTryAgain');
      setError(reason);
      return { ok: false, reason };
    } finally {
      if (!interrupt) setPending(undefined);
    }
  }

  async function changeMode(mode: AgentMode) {
    setChangingMode(true);
    setError('');
    try {
      const next = await window.ra3.setAgentMode(mode, agent?.matchId ?? null);
      if (next.mode !== mode) setError(tr('setup.matchStatusChangedCheckTheCurrent'));
    } catch {
      setError(tr('setup.cannotChangeControlModeTryAgain'));
    } finally {
      setChangingMode(false);
    }
  }

  const selected = library?.items.find(item => item.id === library.selectedId);
  const active = library?.items.find(item => item.id === library.activeId);
  const busy = (!!pending && pending !== 'record' && pending !== 'view-recording') || !!library?.busy || changingMode;
  const connectedMode = feed.connection === 'connected' ? feed.status.source : library?.ownedLauncher;
  const launchMode: 'demo' | 'native' =
    connectedMode ?? (demo || library?.nativeAvailable === false ? 'demo' : 'native');
  const external = feed.connection === 'connected' && !library?.ownedLauncher;
  const canSwitchMode =
    !!library?.nativeAvailable && !library.switchingMode && !busy && !external && feed.connection !== 'connecting';
  return {
    agent,
    library,
    active,
    selected,
    pending,
    request,
    changeMode,
    changingMode,
    busy,
    launchMode,
    external,
    canSwitchMode,
    async setDemoMode(enabled: boolean) {
      if (!canSwitchMode) return;
      const reply = await request({ type: 'switch-mode', mode: enabled ? 'demo' : 'native' });
      if (!reply.ok) return;
      localStorage.setItem('desktop-demo', String(enabled));
      setDemo(enabled);
    },
    error,
    clearError: () => setError(''),
  };
}

export type Battle = ReturnType<typeof useBattle>;
