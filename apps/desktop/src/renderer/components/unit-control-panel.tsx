import { useEffect, useRef, useState } from 'react';
import type { Snapshot, UnitOrder } from '../../feed';
import { useSnapshotOrder } from '@/lib/use-snapshot-order';
import { UnitAbilityControls } from './unit-ability-controls';
import { HudActionControl } from './hud-action-control';

type Action = UnitOrder['action'];

const directions = [
  { direction: 'up', label: '上', description: 'Y + 100' },
  { direction: 'down', label: '下', description: 'Y − 100' },
  { direction: 'left', label: '左', description: 'X − 100' },
  { direction: 'right', label: '右', description: 'X + 100' },
] as const;
const stances = [
  { stance: 'aggressive', label: '侵略' },
  { stance: 'guard', label: '警戒' },
  { stance: 'hold_ground', label: '固守' },
  { stance: 'hold_fire', label: '停火' },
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
  const { blocked, feedback, submit } = useSnapshotOrder(snapshot, native ? '游戏已收到指令。' : '');
  const [destination, setDestination] = useState({ x: '', y: '' });
  const target = { x: Number(destination.x), y: Number(destination.y) };
  const validTarget =
    destination.x !== '' &&
    destination.y !== '' &&
    [target.x, target.y].every(value => Number.isFinite(value) && value >= 0 && value <= 65536);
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
      aria-label={`${name}操作面板`}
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
            <summary>单位编号</summary>
            <code>{identifier}</code>
          </details>
        )}
      </div>
      {contained ? (
        identifier === undefined || (native && unit.unloadContainerId === undefined) ? (
          <span className="hud-action-feedback">当前容器不支持直接撤出</span>
        ) : (
          <HudActionControl
            snapshot={snapshot}
            label={unit.containment === 'garrisoned' ? '撤出驻军' : '离开载具'}
            request={() =>
              window.ra3.orderUnit({ matchId: snapshot.matchId, unitId: identifier, action: { type: 'unload' } })
            }
          />
        )
      ) : (
        <div className="unit-control-groups">
          <fieldset disabled={disabled}>
            <legend>目标坐标</legend>
            <form
              className="unit-destination"
              onSubmit={event => {
                event.preventDefault();
                if (!disabled && validTarget) order({ type: 'move', target });
              }}
            >
              {(['x', 'y'] as const).map(axis => (
                <label key={axis}>
                  {axis.toUpperCase()}
                  <input
                    type="number"
                    step="any"
                    min="0"
                    max="65536"
                    required
                    value={destination[axis]}
                    onChange={event => {
                      const value = event.currentTarget.value;
                      setDestination(current => ({ ...current, [axis]: value }));
                    }}
                  />
                </label>
              ))}
              <button className="unit-action-button" type="submit" disabled={!validTarget}>
                移动到
              </button>
            </form>
          </fieldset>
          <fieldset disabled={disabled}>
            <legend>微调 100</legend>
            <div className="unit-control-buttons">
              {directions.map(({ direction, label, description }) => (
                <button
                  key={direction}
                  className="unit-action-button"
                  type="button"
                  aria-label={`向${label}移动 100`}
                  title={description}
                  onClick={() => order({ type: 'move', direction })}
                >
                  {label}
                </button>
              ))}
            </div>
          </fieldset>
          {stance && (
            <fieldset disabled={disabled}>
              <legend>战斗姿态</legend>
              <div className="unit-control-buttons">
                {stances.map(({ stance: value, label }) => (
                  <button
                    key={value}
                    className="unit-action-button"
                    type="button"
                    aria-pressed={value === stance}
                    onClick={() => order({ type: 'set_stance', stance: value })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </fieldset>
          )}
          {nextMode && alternate !== undefined && (
            <fieldset disabled={disabled}>
              <legend>单位模式</legend>
              <button
                className="unit-action-button"
                type="button"
                onClick={() => order({ type: 'set_mode', alternate: !alternate })}
              >
                切换为{nextMode}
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
