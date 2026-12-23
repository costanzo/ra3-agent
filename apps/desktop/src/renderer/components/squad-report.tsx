import type { AgentStatus } from '../../agent-api';
import { namedUnitLabel, type UnitRosterView } from '../../unit-roster';
import { placementHint } from './placement-hint';

type Props = { agent: AgentStatus; status: string; roster?: UnitRosterView };

export function SquadReport({ agent, status, roster }: Props) {
  const { bot } = agent;
  if (!bot) return null;
  const placement = placementHint(agent);
  const squads = roster && roster.matchId === agent.matchId ? roster.squads : [];
  const namedUnits = new Map(roster?.units.map(unit => [unit.id, unit]));

  return (
    <section className="squad-report" aria-labelledby="agent-heading">
      <div className="agent-info">
        <h2 id="agent-heading">小队动态</h2>
        <div className="agent-detail" role="status" data-error={!!bot.error}>
          {bot.error ?? status}
        </div>
      </div>
      {agent.canObserve && agent.mode !== 'paused' && bot.sequence !== undefined && (
        <div className="agent-detail agent-task-detail bot-report">
          {placement && (
            <span className="placement-hint" role="status">
              {placement}
            </span>
          )}
          {bot.actions.length ? <span>计划 {bot.actions.join('、')}</span> : !placement && <span>本次无需操作</span>}
          {!!bot.skipped.length && (
            <details>
              <summary>跳过 {bot.skipped.length} 项</summary>
              {bot.skipped.map((item, index) => (
                <div key={index}>{item}</div>
              ))}
            </details>
          )}
          {!!bot.logs.length && (
            <details>
              <summary>运行日志</summary>
              {bot.logs.map((item, index) => (
                <div key={index}>{item}</div>
              ))}
            </details>
          )}
        </div>
      )}
      {squads.map(squad => (
        <details className="agent-squad" key={squad.id}>
          <summary>
            <strong>{squad.name}</strong>
            <span>{squad.memberIds.length} 人</span>
          </summary>
          {squad.memberIds.length ? (
            <ul>
              {squad.memberIds.map(id => {
                const unit = namedUnits.get(id);
                return (
                  <li key={id}>
                    {unit ? namedUnitLabel(unit) : '未命名单位'}
                    {unit?.availability === 'unobserved' && <span>暂未观测</span>}
                    {unit?.availability === 'contained' && <span>驻防或搭乘中</span>}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p>暂无队员</p>
          )}
        </details>
      ))}
    </section>
  );
}
