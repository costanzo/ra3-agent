import { gameName } from '../../i18n/game';
import { tr, numberFormat } from '../../i18n';
import { useEffect, useId, useRef, useState } from 'react';
import { abilityTargets } from '../../ability-targets';
import type { NativeAbility, AbilityTarget, Snapshot } from '../../feed';

const format = numberFormat({ maximumFractionDigits: 0, useGrouping: false });
const axes = ['x', 'y', 'z'] as const;

export function UnitAbilityControls({
  abilities,
  unit,
  snapshot,
  disabled,
  onUse,
}: {
  abilities: NativeAbility[];
  unit: Snapshot['units'][number];
  snapshot: Snapshot;
  disabled: boolean;
  onUse: (abilityId: string, target: AbilityTarget) => void;
}) {
  const targetFormId = useId();
  const targetForm = useRef<HTMLFormElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [selectedId, setSelectedId] = useState('');
  const [targetId, setTargetId] = useState('');
  const [position, setPosition] = useState({ x: '', y: '', z: '' });
  const selected = abilities.find(ability => ability.id === selectedId);
  const infantry = selected?.target === 'infantry';
  const targets = abilityTargets(snapshot, unit, selected);
  const target = targets.find(candidate => String(candidate.targetId) === targetId)?.targetId;
  const positionValid = axes.every(
    axis =>
      position[axis].trim() !== '' &&
      Number.isFinite(Number(position[axis])) &&
      Math.abs(Number(position[axis])) <= 65536,
  );

  useEffect(() => {
    if (!selectedId) return;
    targetForm.current?.querySelector<HTMLElement>('input, select')?.focus({ preventScroll: true });
    targetForm.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selectedId]);

  function choose(ability: NativeAbility, button: HTMLButtonElement): void {
    if (ability.target === 'none') {
      setSelectedId('');
      onUse(ability.id, { type: 'none' });
      return;
    }
    trigger.current = button;
    setTargetId('');
    setPosition({
      x: format.format(unit.position.x),
      y: format.format(unit.position.y),
      z: format.format(unit.position.z),
    });
    setSelectedId(ability.id);
  }

  function useOnTarget(): void {
    if (!selected) return;
    if (selected.target === 'position' && positionValid) {
      onUse(selected.id, { type: 'position', x: Number(position.x), y: Number(position.y), z: Number(position.z) });
    } else if (target !== undefined) {
      onUse(selected.id, { type: 'unit', targetId: String(target) });
    }
  }

  return (
    <fieldset disabled={disabled}>
      <legend>{tr('units.secondaryAbility')}</legend>
      <div className="unit-control-buttons">
        {abilities.map(ability => (
          <button
            key={ability.id}
            type="button"
            className="unit-action-button"
            aria-expanded={ability.target === 'none' ? undefined : selectedId === ability.id}
            aria-controls={selectedId === ability.id ? targetFormId : undefined}
            onClick={event => choose(ability, event.currentTarget)}
          >
            {gameName(ability.label)}
          </button>
        ))}
      </div>
      {selected && (
        <form
          ref={targetForm}
          id={targetFormId}
          className="unit-ability-target"
          aria-label={tr('units.target', { label: gameName(selected.label) })}
          onSubmit={event => {
            event.preventDefault();
            useOnTarget();
          }}
        >
          {selected.target === 'position' ? (
            <div className="unit-ability-coordinates">
              {axes.map(axis => (
                <label key={axis}>
                  {axis.toUpperCase()}
                  <input
                    type="number"
                    step="any"
                    min="-65536"
                    max="65536"
                    required
                    value={position[axis]}
                    onChange={event => {
                      const value = event.currentTarget.value;
                      setPosition(current => ({ ...current, [axis]: value }));
                    }}
                  />
                </label>
              ))}
            </div>
          ) : (
            <label className="unit-ability-select">
              {infantry ? tr('units.infantryTarget') : tr('units.enemyVehicle')}
              <select
                value={target === undefined ? '' : targetId}
                onChange={event => setTargetId(event.currentTarget.value)}
              >
                <option value="">{targets.length ? tr('units.chooseTarget') : tr('units.noAvailableTargets')}</option>
                {targets.map(candidate => (
                  <option key={candidate.targetId} value={candidate.targetId}>
                    {gameName(candidate.name)} ({axes.map(axis => format.format(candidate.position[axis])).join(', ')})
                    #{candidate.targetId}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="unit-control-buttons">
            <button
              type="submit"
              className="unit-action-button"
              disabled={selected.target === 'position' ? !positionValid : target === undefined}
            >
              {tr('units.use')}
            </button>
            <button
              type="button"
              className="unit-action-button"
              onClick={() => {
                trigger.current?.focus();
                setSelectedId('');
              }}
            >
              {tr('common.cancel')}
            </button>
          </div>
        </form>
      )}
    </fieldset>
  );
}
