import { useEffect, useState } from 'react';
import type { AgentMode, AgentStatus } from '../../agent-api';
import type { BotLibrary, BotReply, BotRequest } from '../../bot-api';
import type { Feed } from '../../feed';

export { botLabel as botName } from '../../bot-label';

export function battleStatus(feed: Feed, agent?: AgentStatus) {
  if (feed.connection === 'connecting') return '正在准备对局';
  if (feed.connection !== 'connected') return '正在恢复对局';
  if (feed.status.buildSupport === 'unsupported') return '游戏版本不支持';
  switch (feed.status.gamePhase) {
    case 'waiting_for_game':
      return '等待游戏启动';
    case 'unknown':
      return '等待识别游戏';
    case 'menu':
      return '等待进入对局';
    case 'loading':
      return '正在载入对局';
  }
  if (agent?.bot?.error) return '运行失败';
  if (!feed.snapshot || feed.status.matchId !== agent?.matchId) return '等待战场数据';
  if (feed.snapshot.freshness === 'stale') return '快照已过期';
  if (!agent?.canObserve) return '等待新快照';
  if (!agent.bot) return '对局中';
  if (agent.mode === 'paused') return '已暂停';
  if (agent.bot.sequence === undefined) return '等待首次决策';
  if (!agent.canControl) return '暂无可指挥对象';
  return agent.mode === 'control' ? '自动指挥中' : '仅观察';
}

export function canTakeControl(feed: Feed, agent?: AgentStatus) {
  return (
    feed.connection === 'connected' &&
    feed.status.gamePhase === 'in_match' &&
    feed.status.buildSupport === 'supported' &&
    feed.snapshot?.freshness === 'fresh' &&
    !!agent?.canControl &&
    agent.canObserve &&
    agent.matchId === feed.status.matchId &&
    agent.matchId === feed.snapshot.matchId &&
    agent.bot?.sequence !== undefined
  );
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
        if (active) setError('无法读取机器人列表。');
      },
    );
    void api.getAgentStatus().then(
      value => {
        if (active && !agentUpdated) setAgent(value);
      },
      () => {
        if (active) setError('无法读取机器人状态。');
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
      const reason = '操作失败，请重试。';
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
      if (next.mode !== mode) setError('对局状态已变化，请核对当前对局。');
    } catch {
      setError('切换指挥模式失败，请重试。');
    } finally {
      setChangingMode(false);
    }
  }

  const selected = library?.items.find(item => item.id === library.selectedId);
  const active = library?.items.find(item => item.id === library.activeId);
  const busy = !!pending || !!library?.busy || changingMode;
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
