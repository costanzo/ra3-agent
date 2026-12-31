import { gameName } from '../../i18n/game';
import { translatedLabels, tr } from '../../i18n';
import type { Protocol, Snapshot } from '../../feed';
import { HudActionControl } from './hud-action-control';

const stateLabels = translatedLabels({
  active: 'protocols.active',
  passive: 'protocols.passive',
  superseded: 'protocols.upgraded',
  cooling_down: 'protocols.coolingDown',
}) satisfies Record<Protocol['state'], string>;

export function ProtocolPanel({
  protocols,
  snapshot,
  local,
  native,
}: {
  protocols: Protocol[] | undefined;
  snapshot: Snapshot;
  local: boolean;
  native: boolean;
}) {
  return (
    <details className="protocol-panel">
      <summary>
        <span className="unit-group-chevron" aria-hidden="true" />
        {tr('protocols.selectedProtocols')}
      </summary>
      {protocols?.length ? (
        <ul>
          {protocols.map(protocol => (
            <li key={protocol.id}>
              <div>
                <strong>{gameName(protocol.name)}</strong>
                <span className="protocol-state">
                  {protocol.cooldownSeconds === undefined
                    ? stateLabels[protocol.state]
                    : tr('protocols.cooldownS', { cooldownSeconds: protocol.cooldownSeconds })}
                </span>
              </div>
              {local && !native && protocol.state === 'active' && (
                <HudActionControl
                  snapshot={snapshot}
                  request={() =>
                    window.ra3.orderPlayer({
                      matchId: snapshot.matchId,
                      action: { type: 'activate_protocol', protocolId: protocol.id },
                    })
                  }
                  label={tr('protocols.activate')}
                />
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="notice">
          {protocols ? tr('protocols.noProtocolsSelected') : tr('protocols.selectedProtocolsUnavailable')}
        </p>
      )}
    </details>
  );
}
