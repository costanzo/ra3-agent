import { plannedActions, skippedActions } from '../../i18n/orders';
import { unitDisplay, callsign } from '../../i18n/game';
import { tr } from '../../i18n';
import type { AgentStatus } from '../../agent-api';
import { type UnitRosterView } from '../../unit-roster';

type Props = { agent: AgentStatus; status: string; roster?: UnitRosterView };

export function SquadReport({ agent, status, roster }: Props) {
  const { bot } = agent;
  if (!bot) return null;
  const squads = roster && roster.matchId === agent.matchId ? roster.squads : [];
  const namedUnits = new Map(roster?.units.map(unit => [unit.id, unit]));

  return (
    <section className="squad-report" aria-labelledby="agent-heading">
      <div className="agent-info">
        <h2 id="agent-heading">{tr('squads.squadActivity')}</h2>
        <div className="agent-detail" role="status" data-error={!!bot.error}>
          {bot.error ?? status}
        </div>
      </div>
      {agent.canObserve && agent.mode !== 'paused' && bot.sequence !== undefined && (
        <div className="agent-detail agent-task-detail bot-report">
          <span>{plannedActions(bot)()}</span>
          {!!bot.skipped.length && (
            <details>
              <summary>
                {tr('common.skipped')} {bot.skipped.length} {tr('common.total')}
              </summary>
              {skippedActions(bot).map((item, index) => (
                <div key={index}>{item}</div>
              ))}
            </details>
          )}
          {!!bot.logs.length && (
            <details>
              <summary>{tr('common.activityLog')}</summary>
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
            <strong>{callsign(squad.name)}</strong>
            <span>
              {squad.memberIds.length} {tr('squads.members')}
            </span>
          </summary>
          {squad.memberIds.length ? (
            <ul>
              {squad.memberIds.map(id => {
                const unit = namedUnits.get(id);
                return (
                  <li key={id}>
                    {unit ? unitDisplay(unit) : tr('squads.unnamedUnit')}
                    {unit?.availability === 'unobserved' && <span>{tr('squads.notYetObserved')}</span>}
                    {unit?.availability === 'contained' && <span>{tr('squads.garrisonedOrTransported')}</span>}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p>{tr('squads.noSquadMembers')}</p>
          )}
        </details>
      ))}
    </section>
  );
}
