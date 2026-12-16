import { useEffect, useRef, useState } from 'react';
import type { AgentStatus, ReinforcementStatus, ScoutingStatus } from '../../agent-api';
import { OpeningControls } from './opening-controls';
import { placementHint } from './placement-hint';
import { StrategyScriptEditor } from './strategy-script-editor';
import { namedUnitLabel, type UnitRosterView } from '../../unit-roster';

const reasons: Record<AgentStatus['reason'], string> = {
  disconnected: '等待启动器',
  not_in_match: '等待对局',
  waiting_for_snapshot: '等待战场快照',
  stale: '等待新快照',
  no_squad: '暂无可指挥的盟军步兵',
  ready: '已暂停',
  running: '策略运行中',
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

const infantryNames = { peacekeeper: '维和步兵', javelin: '标枪导弹兵' };
const reinforcementStates: Record<ReinforcementStatus['state'], string> = {
  disabled: '',
  paused: '补员已暂停',
  ready: '准备补员',
  target_met: '兵力与在训单位已达标',
  insufficient_funds: '等待补员资金',
  waiting_for_queue: '等待训练营空闲',
  no_producer: '暂无可用的自动训练营',
  data_unavailable: '等待完整的生产数据',
  waiting_for_opening: '为开局建造预留资金',
  pending: '等待训练队列确认',
  unknown: '训练结果未确认，补员已暂停',
  unavailable: '本局暂不可自动训练',
  script_evaluating: '正在评估补员脚本',
  script_switching: '等待切换补员脚本',
  script_waiting: '补员脚本选择等待',
};

const scoutingStates: Record<ScoutingStatus['state'], string> = {
  idle: '',
  paused: '侦察已暂停',
  waiting_for_unit: '侦察等待空闲单位',
  patrolling: '正在巡逻',
  returning: '正在返回起点',
  unit_unavailable: '等待侦察单位观测',
  completed: '侦察已返回',
  stopped: '侦察已停止',
  manual: '侦察单位已交还手动控制',
  blocked: '侦察中止，请检查单位位置',
  lost: '侦察中止，单位观测已丢失',
};

function scoutingReport(scout: ScoutingStatus, observing: boolean): string {
  if (scout.state === 'patrolling') {
    return `${scout.unitName ?? '侦察单位'} · ${observing ? '计划巡逻' : '正在巡逻'} · ${scout.visited}/${scout.waypointCount} 个路点`;
  }
  if (scout.state === 'returning' || scout.state === 'completed') {
    const result = scoutingStates[scout.state];
    if (scout.returnReason === 'enemy_contact') return `发现敌军 · ${result}`;
    if (scout.returnReason === 'low_health') return `血量过低 · ${result}`;
    return result;
  }
  return scoutingStates[scout.state];
}

export function AgentControls({ roster }: { roster?: UnitRosterView }) {
  const [status, setStatus] = useState<AgentStatus>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const [scriptEditor, setScriptEditor] = useState<'initial' | 'open' | 'hidden'>('initial');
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

  async function updateStatus(change: (matchId: string | null) => Promise<AgentStatus>) {
    if (!status || pending) return;
    setPending(true);
    setError(false);
    const requestRevision = revision.current;
    try {
      const next = await change(status.matchId);
      if (revision.current === requestRevision) setStatus(next);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }

  const mode = status?.mode ?? 'paused';
  const bot = status?.bot;
  const placement = placementHint(status);
  const command = status?.command;
  const reinforcement = status?.reinforcement;
  const scouting = status?.scouting;
  const assault = status?.assault;
  const reason = assault?.active && status?.canObserve
    ? { paused: '进攻已暂停', observe: '观察进攻小队', control: '进攻指挥中' }[mode]
    : status ? reasons[status.reason] : '正在读取';
  const feedback = mode === 'control' && command
    ? `${command.action === 'move' ? '移动' : '固守'}${commandStates[command.state]}`
    : mode === 'observe' && status?.nextAction
      ? `计划${status.nextAction === 'move' ? '移动' : '固守'}`
      : null;
  const squads = roster && roster.matchId === status?.matchId ? roster.squads : [];
  const namedUnits = new Map(roster?.units.map(unit => [unit.id, unit]));
  const description = [status?.squadSize && !squads.length ? `${status.squadSize} 人` : null, reason, feedback].filter(Boolean).join(' · ');
  let reinforcementText = reinforcement ? reinforcementStates[reinforcement.state] : '';
  if (reinforcement?.next) reinforcementText = `计划训练${infantryNames[reinforcement.next]}`;
  if (reinforcement?.command?.state === 'observed' && reinforcement.state === 'target_met') {
    reinforcementText = `${infantryNames[reinforcement.command.unit]}已排产 · 储备达标`;
  }

  return (
    <section className="agent-controls" aria-labelledby="agent-heading">
      <div className="agent-info">
        <h2 id="agent-heading">{bot?.name ?? '小队指挥'}</h2>
        <div className="agent-detail" role="status" data-error={error || !!bot?.error || command?.state === 'unknown' || command?.state === 'rejected'}>
          {error ? '读取或切换失败，请重试' : bot?.error ?? description}
          {bot && status?.canObserve && mode !== 'paused' && !bot.error && (
            bot.sequence === undefined ? ' · 正在加载' : <> · 快照 {bot.sequence} · {bot.elapsedMs} ms</>
          )}
        </div>
      </div>
      <div className="agent-actions">
        {mode !== 'paused' && (
          <button className="agent-button" type="button"
            onClick={() => void updateStatus(id => window.ra3.setAgentMode('paused', id))} disabled={pending}>暂停</button>
        )}
        <button className="agent-button" type="button" onClick={() => void updateStatus(id => window.ra3.setAgentMode('observe', id))}
          aria-pressed={mode === 'observe'} disabled={pending || !status?.canObserve}>仅观察</button>
        <button className="agent-button" type="button" onClick={() => void updateStatus(id => window.ra3.setAgentMode('control', id))}
          aria-pressed={mode === 'control'} disabled={pending || !status?.canControl}>自动指挥</button>
        {!bot && <>
          <button className="agent-button" type="button"
            onClick={() => void updateStatus(id => window.ra3.setAgentAssault(!assault?.active, id))}
            disabled={pending || (!assault?.active && !assault?.canStart)}>{assault?.active ? '停止进攻' : '发起进攻'}</button>
          <button className="agent-button" type="button"
            onClick={() => void updateStatus(id => window.ra3.setAgentReinforcements(!reinforcement?.enabled, id))}
            aria-pressed={reinforcement?.enabled ?? false}
            disabled={pending || (!reinforcement?.enabled && !reinforcement?.canEnable)}>自动补员</button>
          <button className="agent-button" type="button"
            onClick={() => void updateStatus(id => window.ra3.setAgentScouting(!scouting?.active, id))}
            disabled={pending || (!scouting?.active && !scouting?.canStart)}>{scouting?.active ? '停止侦察' : '近程侦察'}</button>
          <button className="agent-button" type="button" aria-expanded={scriptEditor === 'open'}
            aria-controls={scriptEditor === 'initial' ? undefined : 'strategy-script-editor'}
            onClick={() => setScriptEditor(current => current === 'open' ? 'hidden' : 'open')}>策略脚本</button>
        </>}
      </div>
      {bot && status?.canObserve && mode !== 'paused' && bot.sequence !== undefined && (
        <div className="agent-detail agent-task-detail bot-report">
          {placement && <span className="placement-hint" role="status">{placement}</span>}
          {bot.actions.length ? <span>计划 {bot.actions.join('、')}</span> : !placement && <span>本次无需操作</span>}
          {!!bot.skipped.length && <details>
            <summary>跳过 {bot.skipped.length} 项</summary>
            {bot.skipped.map((item, index) => <div key={index}>{item}</div>)}
          </details>}
          {!!bot.logs.length && <details>
            <summary>运行日志</summary>
            {bot.logs.map((item, index) => <div key={index}>{item}</div>)}
          </details>}
        </div>
      )}
      {squads.map(squad => <details className="agent-squad" key={squad.id}>
        <summary>
          <strong>{squad.name}</strong><span>{squad.memberIds.length} 人</span>
        </summary>
        {squad.memberIds.length ? <ul>
          {squad.memberIds.map(id => {
            const unit = namedUnits.get(id);
            return <li key={id}>
              {unit ? namedUnitLabel(unit) : '未命名单位'}
              {unit?.availability === 'unobserved' && <span>暂未观测</span>}
              {unit?.availability === 'contained' && <span>驻防或搭乘中</span>}
            </li>;
          })}
        </ul> : <p>暂无队员</p>}
      </details>)}
      {reinforcement?.enabled && (
        <div className="agent-detail agent-task-detail" role="status"
          data-error={reinforcement.state === 'unknown' || reinforcement.state === 'unavailable'}>{reinforcementText}</div>
      )}
      {scouting && scouting.state !== 'idle' && (
        <div className="agent-detail agent-task-detail" role="status"
          data-error={scouting.state === 'blocked' || scouting.state === 'lost'}>{scoutingReport(scouting, mode === 'observe')}</div>
      )}
      {status && <OpeningControls key={status.matchId} status={status.opening} disabled={pending}
        onPlan={plan => void updateStatus(id => window.ra3.setAgentOpening(plan, id))} />}
      {scriptEditor !== 'initial' && <StrategyScriptEditor status={status} hidden={scriptEditor === 'hidden'} />}
    </section>
  );
}
