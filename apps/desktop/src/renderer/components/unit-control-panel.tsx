import { gameName } from '../../i18n/game';
import { tr } from '../../i18n';
import { useEffect, useRef } from 'react';
import type { Snapshot, UnitOrder } from '../../feed';
import { useSnapshotOrder } from '@/lib/use-snapshot-order';
import { TacticalOrders } from './tactical-orders';
import { UnitAbilityControls } from './unit-ability-controls';
import { HudActionControl } from './hud-action-control';

type Action = UnitOrder['action'];

const directions = [
  { direction: 'up', label: 'units.up', description: 'Y + 100' },
  { direction: 'down', label: 'units.down', description: 'Y − 100' },
  { direction: 'left', label: 'units.left', description: 'X − 100' },
  { direction: 'right', label: 'units.right', description: 'X + 100' },
] as const;
const stances = [
  { stance: 'aggressive', label: 'units.aggressive' },
  { stance: 'guard', label: 'common.guard' },
  { stance: 'hold_ground', label: 'units.holdGround' },
  { stance: 'hold_fire', label: 'units.holdFire' },
] as const;
export function UnitControlPanel({
  id,
  name,
  unit,
  native,
  snapshot,
  onClose,
}: {
  id: string;
  name: string;
  unit: Snapshot['units'][number];
  native: boolean;
  snapshot: Snapshot;
  onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const { blocked, feedback, submit } = useSnapshotOrder(
    snapshot,
    native ? tr('units.gameReceivedOrder') : tr('units.demoOrderSubmitted'),
  );
  const control = native ? undefined : unit.control;
  const nativeControl = native ? unit.nativeControl : undefined;
  const stance = nativeControl?.stance ?? control?.stance;
  const nativeMode = nativeControl?.mode;
  const nextMode = nativeMode?.nextLabel ?? control?.alternateMode;
  const contained = !!unit.containment;
  const disabled = contained || blocked;
  const identifier = native ? unit.nativeId?.toString() : control?.instanceId;
  const alternate = nativeMode?.alternate ?? control?.alternate;

  useEffect(() => {
    panel.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, []);

  function order(action: Action): void {
    if (!identifier || contained) return;
    void submit(() => window.ra3.orderUnit({ matchId: snapshot.matchId, unitId: identifier, action }));
  }

  return (
    <div
      ref={panel}
      id={id}
      className="unit-control"
      role="region"
      aria-label={tr('units.controls', { name })}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="unit-control-heading">
        <strong>{name}</strong>
        {identifier !== undefined && (
          <details className="unit-identifier">
            <summary>{tr('units.unitId')}</summary>
            <code>{identifier}</code>
          </details>
        )}
      </div>
      {contained ? (
        identifier === undefined || (native && unit.unloadContainerId === undefined) ? (
          <span className="hud-action-feedback">{tr('units.cannotExitThisContainerDirectly')}</span>
        ) : (
          <HudActionControl
            snapshot={snapshot}
            label={unit.containment === 'garrisoned' ? tr('units.evacuate') : tr('units.exitTransport')}
            request={() =>
              window.ra3.orderUnit({ matchId: snapshot.matchId, unitId: identifier, action: { type: 'unload' } })
            }
          />
        )
      ) : (
        <div className="unit-control-groups">
          {identifier && (
            <TacticalOrders
              key={snapshot.matchId + '-' + identifier}
              unitId={identifier}
              native={native}
              snapshot={snapshot}
              disabled={disabled}
              order={order}
            />
          )}
          <fieldset disabled={disabled}>
            <legend>{tr('units.quickOrders')}</legend>
            <div className="unit-control-buttons">
              <button type="button" className="unit-action-button" onClick={() => order({ type: 'stop' })}>
                {tr('common.stop')}
              </button>
              <button type="button" className="unit-action-button" onClick={() => order({ type: 'scatter' })}>
                {tr('common.scatter')}
              </button>
            </div>
          </fieldset>
          <fieldset disabled={disabled}>
            <legend>{tr('units.nudge100')}</legend>
            <div className="unit-control-buttons">
              {directions.map(({ direction, label: key, description }) => (
                <button
                  key={direction}
                  className="unit-action-button"
                  type="button"
                  aria-label={tr('units.move100', { label: tr(key) })}
                  title={description}
                  onClick={() => order({ type: 'move', direction })}
                >
                  {tr(key)}
                </button>
              ))}
            </div>
          </fieldset>
          {stance && (
            <fieldset disabled={disabled}>
              <legend>{tr('units.stance')}</legend>
              <div className="unit-control-buttons">
                {stances.map(({ stance: value, label: key }) => (
                  <button
                    key={value}
                    className="unit-action-button"
                    type="button"
                    aria-pressed={value === stance}
                    onClick={() => order({ type: 'set_stance', stance: value })}
                  >
                    {tr(key)}
                  </button>
                ))}
              </div>
            </fieldset>
          )}
          {nextMode && alternate !== undefined && (
            <fieldset disabled={disabled}>
              <legend>{tr('units.unitMode')}</legend>
              <button
                className="unit-action-button"
                type="button"
                onClick={() => order({ type: 'set_mode', alternate: !alternate })}
              >
                {tr('units.switchTo')} {gameName(nextMode)}
              </button>
            </fieldset>
          )}
          {!!nativeControl?.abilities?.length && (
            <UnitAbilityControls
              abilities={nativeControl.abilities}
              unit={unit}
              snapshot={snapshot}
              disabled={disabled}
              onUse={(abilityId, target) => order({ type: 'use_ability', abilityId, target })}
            />
          )}
        </div>
      )}
      {!contained && (
        <div className="unit-control-feedback" role="status">
          {feedback}
        </div>
      )}
    </div>
  );
}
