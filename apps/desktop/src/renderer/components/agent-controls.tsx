import { useEffect, useRef, useState } from 'react';
import type { AgentMode, AgentStatus } from '../../agent-api';

const reasons: Record<AgentStatus['reason'], string> = {
  disconnected: '等待启动器',
  not_in_match: '等待对局',
  waiting_for_snapshot: '等待战场快照',
  stale: '等待新快照',
  no_squad: '暂无可指挥的盟军步兵',
  ready: '已暂停',
  rally: '正在集结',
  holding: '固守阵地',
  retreat: '正在撤回',
  command_unavailable: '当前无法提交指令',
};

const commandStates = {
  sending: '提交中',
  submitted: '等待效果',
  observed: '已确认',
  unknown: '结果待确认',
  rejected: '已拒绝',
};

export function AgentControls() {
  const [status, setStatus] = useState<AgentStatus>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const revision = useRef(0);

  useEffect(() => {
    const api = window.ra3;
    if (!api) return;
    let active = true;
    const initial = revision.current;
    const unsubscribe = api.onAgentStatusChanged(next => {
      ++revision.current;
      setStatus(next);
    });
    void api.getAgentStatus().then(
      next => { if (active && revision.current === initial) setStatus(next); },
      () => { if (active && revision.current === initial) setError(true); },
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  async function setMode(mode: AgentMode) {
    if (!status || pending) return;
    setPending(true);
    setError(false);
    const requestRevision = revision.current;
    try {
      const next = await window.ra3.setAgentMode(mode, status.matchId);
      if (revision.current === requestRevision) setStatus(next);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }

  const mode = status?.mode ?? 'paused';
  const command = status?.command;
  const reason = status ? reasons[status.reason] : '正在读取';
  const feedback = mode === 'control' && command
    ? `${command.action === 'move' ? '移动' : '固守'}${commandStates[command.state]}`
    : mode === 'observe' && status?.nextAction
      ? `计划${status.nextAction === 'move' ? '移动' : '固守'}`
      : null;
  const description = [status?.squadSize ? `${status.squadSize} 人` : null, reason, feedback].filter(Boolean).join(' · ');

  return (
    <section className="agent-controls" aria-labelledby="agent-heading">
      <div className="agent-info">
        <h2 id="agent-heading">小队指挥</h2>
        <div className="agent-detail" role="status" data-error={error || command?.state === 'unknown' || command?.state === 'rejected'}>
          {error ? '读取或切换失败，请重试' : description}
        </div>
      </div>
      <div className="agent-actions">
        {mode !== 'paused' && (
          <button className="agent-button" type="button" onClick={() => void setMode('paused')} disabled={pending}>暂停</button>
        )}
        <button className="agent-button" type="button" onClick={() => void setMode('observe')}
          aria-pressed={mode === 'observe'} disabled={pending || !status?.canObserve}>仅观察</button>
        <button className="agent-button" type="button" onClick={() => void setMode('control')}
          aria-pressed={mode === 'control'} disabled={pending || !status?.canControl}>自动指挥</button>
      </div>
    </section>
  );
}
