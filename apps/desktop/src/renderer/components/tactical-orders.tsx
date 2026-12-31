import { gameName } from '../../i18n/game';
import { tr } from '../../i18n';
import { useState, type ReactNode } from 'react';
import { orders } from '../../i18n/orders';
import type { Snapshot, UnitOrder } from '../../feed';

type Action = UnitOrder['action'];
type Route = Extract<Action, { type: 'route' }>;
type Step = Route['steps'][number];
type Point = { x: number; y: number };
type Kind = 'single' | Route['mode'] | 'formation';

export function DestinationForm({
  label,
  disabled,
  onPoint,
  children,
}: {
  label: string;
  disabled: boolean;
  onPoint: (point: Point) => void;
  children?: ReactNode;
}) {
  const [draft, setDraft] = useState({ x: '', y: '' });
  const valid = Object.values(draft).every(v => v !== '' && Number.isFinite(+v) && +v >= 0 && +v <= 65536);
  return (
    <form
      className="unit-destination"
      onSubmit={event => {
        event.preventDefault();
        if (!disabled && valid) onPoint({ x: +draft.x, y: +draft.y });
      }}
    >
      {children}
      {(['x', 'y'] as const).map(axis => (
        <label key={axis}>
          {axis.toUpperCase()}
          <input
            type="number"
            step="any"
            required
            min={0}
            max={65536}
            disabled={disabled}
            value={draft[axis]}
            onChange={event => setDraft({ ...draft, [axis]: event.currentTarget.value })}
          />
        </label>
      ))}
      <button className="unit-action-button" type="submit" disabled={disabled || !valid}>
        {label}
      </button>
    </form>
  );
}

function enemies(snapshot: Snapshot, native: boolean) {
  return (snapshot.enemies ?? []).flatMap(({ playerId, units, buildings }) => {
    const options: { name: string; step: Omit<Extract<Step, { type: 'attack' }>, 'unitId'> }[] = [];
    for (const u of units) {
      const targetId = native ? u.targetId?.toString() : u.observationId;
      if (targetId && u.localVisibility === 'visible' && (u.health?.current ?? 0) > 0)
        options.push({
          name: gameName(u.name, u.typeId),
          step: { type: 'attack', targetType: 'unit', playerId, targetId },
        });
    }
    if (native)
      for (const b of buildings ?? []) {
        if (b.instanceId && b.localVisibility === 'visible' && (b.health?.current ?? 0) > 0)
          options.push({
            name: gameName(b.name, b.typeId),
            step: { type: 'attack', targetType: 'building', playerId, targetId: b.instanceId },
          });
      }
    return options;
  });
}

export function TacticalOrders({
  unitId,
  native,
  snapshot,
  disabled,
  order,
}: {
  unitId: string;
  native: boolean;
  snapshot: Snapshot;
  disabled: boolean;
  order: (action: Action) => void;
}) {
  const [kind, setKind] = useState<Kind>('single');
  const { moveLabels, routeLabels } = orders();
  const kinds = { single: tr('units.singleMove'), ...routeLabels, formation: tr('units.formationMove') };
  const [mode, setMode] = useState<keyof typeof moveLabels | ''>('');
  const [actor, setActor] = useState(unitId);
  const [steps, setSteps] = useState<Step[]>([]);
  const [enemy, setEnemy] = useState('');
  const [members, setMembers] = useState<string[]>([]);
  const [cols, setCols] = useState('2');
  const [degrees, setDegrees] = useState('0');
  const available = new Map(
    snapshot.units.flatMap(unit => {
      const id = native ? unit.nativeId?.toString() : unit.control?.instanceId;
      return id && !unit.containment && (unit.health?.current ?? 1) > 0 ? [[id, unit] as const] : [];
    }),
  );
  const name = (id: string) => gameName(available.get(id)?.name ?? tr('units.unavailable')) + ' · ' + id;
  const targets = enemies(snapshot, native);
  const keyOf = (step: Extract<Step, { type: 'attack' }> | (typeof targets)[number]['step']) =>
    [step.playerId, step.targetType, step.targetId].join('/');
  const target = targets.find(t => keyOf(t.step) === enemy);
  const route = kind !== 'single' && kind !== 'formation';
  const filled = steps.length >= 31;
  const selected = kind === 'plan' && steps.length ? actor : unitId;
  const actorKind = available.get(selected)?.targetKind;
  const reverse = actorKind !== 'infantry' && actorKind !== 'aircraft';
  const validGroup =
    members.length > 0 &&
    members.every(id => available.has(id)) &&
    Number.isInteger(+cols) &&
    +cols >= 1 &&
    +cols <= members.length + 1 &&
    degrees !== '' &&
    Math.abs(+degrees) <= 180;
  const stale = steps.some(
    s => !available.has(s.unitId) || (s.type === 'attack' && !targets.some(t => keyOf(t.step) === keyOf(s))),
  );
  const clear = () => {
    setSteps([]);
    setActor(unitId);
    setEnemy('');
  };
  function addPoint(point: Point) {
    if (kind === 'formation')
      return order({ type: 'formation', members, target: point, angle: (+degrees * Math.PI) / 180, columns: +cols });
    const move = { type: 'move' as const, target: point, ...(mode && { mode }) };
    if (kind === 'single') order(move);
    else setSteps([...steps, { ...move, unitId: selected }]);
  }
  return (
    <fieldset className="tactical-orders" disabled={disabled}>
      <legend>{tr('units.movementAndFormation')}</legend>
      <div className="unit-control-buttons">
        {Object.entries(kinds).map(([value, label]) => (
          <button
            className="unit-action-button"
            type="button"
            key={value}
            aria-pressed={kind === value}
            disabled={!!steps.length && kind !== value}
            onClick={() => setKind(value as Kind)}
          >
            {label}
          </button>
        ))}
      </div>
      {kind === 'plan' && (
        <div className="unit-destination">
          <label>
            {tr('units.actingUnit')}
            <select
              disabled={!steps.length}
              value={selected}
              onChange={e => {
                setActor(e.target.value);
                setMode('');
              }}
            >
              {[...available.keys()].map(id => (
                <option key={id} value={id}>
                  {name(id)}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {kind === 'formation' && (
        <>
          <div className="formation-members">
            {[...available.keys()]
              .filter(id => id !== unitId)
              .map(id => (
                <label key={id}>
                  <input
                    type="checkbox"
                    checked={members.includes(id)}
                    disabled={members.length >= 31 && !members.includes(id)}
                    onChange={e => setMembers(e.target.checked ? [...members, id] : members.filter(m => m !== id))}
                  />
                  {name(id)}
                </label>
              ))}
            {available.size < 2 && <span>{tr('units.oneMoreControllableUnitIsRequired')}</span>}
          </div>
          <div className="unit-destination">
            <label>
              {tr('units.columns')}
              <input
                type="number"
                min={1}
                max={members.length + 1}
                value={cols}
                onChange={e => setCols(e.target.value)}
              />
            </label>
            <label>
              {tr('units.headingDegrees')}
              <input type="number" min={-180} max={180} value={degrees} onChange={e => setDegrees(e.target.value)} />
            </label>
            <button type="button" className="unit-action-button" onClick={() => setMembers([])}>
              {tr('units.clearMembers')}
            </button>
          </div>
        </>
      )}
      <DestinationForm
        label={
          kind === 'single'
            ? tr('units.moveTo')
            : kind === 'formation'
              ? tr('units.moveFormationTo')
              : tr('units.addWaypoint')
        }
        onPoint={addPoint}
        disabled={
          disabled ||
          !available.has(selected) ||
          (kind === 'formation' ? !validGroup : filled || (mode === 'reverse' && !reverse))
        }
      >
        {kind !== 'formation' && (
          <select aria-label={tr('units.moveMode')} value={mode} onChange={e => setMode(e.target.value as typeof mode)}>
            <option value="">{tr('units.normalMove')}</option>
            {Object.entries(moveLabels).map(([value, label]) => (
              <option key={value} value={value} disabled={value === 'reverse' && !reverse}>
                {label}
              </option>
            ))}
          </select>
        )}
      </DestinationForm>
      {(kind === 'waypoints' || kind === 'plan') && (
        <div className="unit-destination">
          <select aria-label={tr('units.attackTarget')} value={enemy} onChange={e => setEnemy(e.target.value)}>
            <option value="">{targets.length ? tr('units.selectVisibleTarget') : tr('units.noVisibleTargets')}</option>
            {targets.map(t => (
              <option key={keyOf(t.step)} value={keyOf(t.step)}>
                {t.name} · {t.step.targetId}
              </option>
            ))}
          </select>
          <button
            className="unit-action-button"
            type="button"
            disabled={!target || filled || !available.has(selected)}
            onClick={() => target && setSteps([...steps, { ...target.step, unitId: selected }])}
          >
            {tr('units.addAttack')}
          </button>
        </div>
      )}
      {route && (
        <>
          {steps.length > 0 && (
            <ol className="route-steps">
              {steps.map((s, i) => (
                <li key={i}>
                  {kind === 'plan' && name(s.unitId) + '　'}
                  {s.type === 'move'
                    ? (s.mode ? moveLabels[s.mode] : tr('common.move')) + ' (' + s.target.x + ', ' + s.target.y + ')'
                    : tr('common.attack') + ' ' + s.targetId}
                </li>
              ))}
            </ol>
          )}
          {kind === 'patrol' && (
            <span>
              {tr('units.returnsToTheStartingPointAfter')}
              {native && tr('units.patrolBehaviorInGameIsUnverified')}
            </span>
          )}
          {stale && <span role="alert">{tr('units.unitOrTargetUnavailableUndoThe')}</span>}
          <div className="unit-control-buttons">
            <button
              className="unit-action-button"
              type="button"
              disabled={!steps.length || stale}
              onClick={() => order({ type: 'route', mode: kind, steps })}
            >
              {tr('orders.executeRoute', { name: routeLabels[kind], count: steps.length })}
            </button>
            <button
              className="unit-action-button"
              type="button"
              disabled={!steps.length}
              onClick={() => (steps.length === 1 ? clear() : setSteps(steps.slice(0, -1)))}
            >
              {tr('units.undoLastStep')}
            </button>
            <button className="unit-action-button" type="button" disabled={!steps.length} onClick={clear}>
              {tr('units.clearDraft')}
            </button>
          </div>
        </>
      )}
    </fieldset>
  );
}
