import type { Protocol, Snapshot } from '../../feed';
import { HudActionControl } from './hud-action-control';

const stateLabels = {
  active: '主动',
  passive: '被动',
  superseded: '已升级',
  cooling_down: '冷却中',
} satisfies Record<Protocol['state'], string>;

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
        已选协议
      </summary>
      {protocols?.length ? (
        <ul>
          {protocols.map(protocol => (
            <li key={protocol.id}>
              <div>
                <strong>{protocol.name}</strong>
                <span className="protocol-state">
                  {protocol.cooldownSeconds === undefined
                    ? stateLabels[protocol.state]
                    : `冷却 ${protocol.cooldownSeconds} 秒`}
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
                  label="释放"
                />
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="notice">{protocols ? '当前没有已选协议。' : '暂时无法读取已选协议。'}</p>
      )}
    </details>
  );
}
