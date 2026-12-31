import { locale } from '../../i18n';
import { taskLabel } from '@/lib/field-order';
import { gameName } from '../../i18n/game';
import { tr } from '../../i18n';
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useState } from 'react';
import type { Snapshot } from '../../feed';
import {
  availableMembers,
  matchesMember,
  refreshSelections,
  selectionGroup,
  type ScreenPoint,
  type Selections,
} from '@/lib/control-groups';
import type { FieldOrder, GroupCommand } from '@/lib/field-order';
import type { Marker } from '@/lib/map-objects';

type Aim = 'move' | 'attack_move' | 'attack';
const stances = {
  guard: 'common.guard',
  aggressive: 'orders.aggressive',
  hold_ground: 'orders.shortHold',
  hold_fire: 'orders.shortCease',
} as const;
const digits = [1, 2, 3, 4, 5, 6, 7, 8, 9, 0];

export type GroupPicker = {
  enabled: boolean;
  selected: Set<string>;
  aim?: Aim;
  hint: string;
  choose: (ids: string[], toggle: boolean) => void;
  target: (point?: ScreenPoint, enemy?: Marker) => void;
};

export function useControlGroups(
  snapshot: Snapshot | null,
  native: boolean,
  enabled: boolean,
  reset: () => void,
  prepare: (order: FieldOrder, name: string) => void,
) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<Selections>(() => ({ current: { actors: [] }, saved: new Map() }));
  const [aim, setAim] = useState<Aim>();
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const available = useMemo(() => availableMembers(snapshot, native), [snapshot, native]);
  useLayoutEffect(() => {
    if (snapshot?.freshness === 'fresh') setState(previous => refreshSelections(previous, snapshot, available));
  }, [snapshot, available]);
  useLayoutEffect(() => {
    if (!enabled) {
      setAim(undefined);
      setSaving(false);
      setNotice('');
    }
  }, [enabled]);
  const { actors, slot } = state.current;
  const ready = enabled && actors.length > 0 && actors.every(actor => matchesMember(actor, available));
  const group = useMemo(() => selectionGroup(state.current, snapshot), [state.current, snapshot, locale()]);
  function cancel() {
    setAim(undefined);
    setNotice('');
    setSaving(false);
    reset();
  }
  function toggle() {
    cancel();
    setOpen(!open);
  }
  function choose(ids: string[], toggle: boolean) {
    cancel();
    const selected = new Map(toggle ? actors.map(a => [a.id, a]) : []);
    for (const id of ids) {
      const actor = available.get(id);
      if (!actor) continue;
      if (toggle && selected.has(id)) selected.delete(id);
      else selected.set(id, actor);
    }
    if (selected.size > 32) {
      setState({ ...state, current: { actors: [] } });
      setNotice(tr('groups.selectUpTo32UnitsReduce'));
      return;
    }
    setState({ ...state, current: { actors: [...selected.values()] } });
  }
  function activate(number: number, save: boolean) {
    const saved = new Map(state.saved);
    const stored = saved.get(number);
    if (!enabled || (!save && !stored)) return;
    cancel();
    setOpen(true);
    if (save) {
      if (!ready) {
        setNotice(tr('groups.selectYourControllableUnitsFirst'));
        return;
      }
      saved.set(number, actors);
    }
    setState({ saved, current: { slot: number, actors: save ? actors : stored! } });
  }
  function forget() {
    if (slot === undefined) return;
    const saved = new Map(state.saved);
    saved.delete(slot);
    setState({ saved, current: { actors } });
    cancel();
  }
  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      event.altKey ||
      event.metaKey ||
      event.shiftKey ||
      (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable=true]'))
    )
      return;
    if (!/^\d$/.test(event.key) || (event.ctrlKey && !open)) return;
    const number = Number(event.key);
    if (!event.ctrlKey && !state.saved.has(number)) return;
    event.preventDefault();
    activate(number, event.ctrlKey);
  });
  useEffect(() => {
    if (!enabled) return;
    const listener = (event: KeyboardEvent) => shortcut(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [enabled]);

  function issue(task: string, action: GroupCommand, description: string) {
    if (!ready || !snapshot || !group) return;
    cancel();
    prepare(
      {
        matchId: snapshot.matchId,
        groupId: group.id,
        task,
        action,
        description,
        count: actors.length,
        members: actors,
      },
      group.name,
    );
  }
  function target(point?: ScreenPoint, enemy?: Marker) {
    if (!aim || !ready) return;
    if (aim === 'attack') {
      if (enemy?.side !== 'enemy' || !enemy.targetId) {
        setNotice(tr('groups.chooseAVisibleEnemyYouCan'));
        return;
      }
      issue(
        aim,
        { type: 'attack', targetType: enemy.kind, targetId: enemy.targetId, playerId: enemy.owner },
        tr('common.attack') + ' ' + gameName(enemy.name) + ' · ' + enemy.targetId,
      );
    } else {
      if (!point || ![point.x, point.y].every(v => Number.isFinite(v) && v >= 0 && v <= 65536)) {
        setNotice(tr('groups.chooseADestinationWithinTheMap'));
        return;
      }
      issue(
        aim,
        { type: 'move', target: point, ...(aim === 'attack_move' && { mode: 'attack' as const }) },
        tr('groups.orderPoint', { task: taskLabel(aim), x: Math.round(point.x), y: Math.round(point.y) }),
      );
    }
  }
  const hint =
    notice ||
    (aim === 'attack'
      ? tr('groups.clickAVisibleEnemy')
      : aim
        ? tr('groups.clickADestination')
        : actors.length
          ? (slot === undefined ? tr('groups.selected') : tr('groups.slot', { slot })) + ' × ' + actors.length
          : tr('groups.dragToSelectYourUnits'));
  const picker: GroupPicker | undefined = open
    ? { enabled, selected: new Set(actors.map(a => a.id)), aim, hint, choose, target }
    : undefined;
  return {
    open,
    toggle,
    group,
    picker,
    actors,
    slot,
    saved: state.saved,
    ready,
    aim,
    cancel,
    choose,
    activate,
    forget,
    saving,
    notice,
    save: () => {
      cancel();
      setSaving(!saving);
    },
    point: (value: Aim) => {
      cancel();
      if (value !== aim) setAim(value);
    },
    issue,
  };
}

export function ControlGroups({
  control,
  blocked,
  canPlan,
  mapReady,
}: {
  control: ReturnType<typeof useControlGroups>;
  blocked: boolean;
  canPlan: boolean;
  mapReady: boolean;
}) {
  const { slot, actors, ready, saved, saving, aim, notice, group } = control;
  return (
    <div className="manual-groups">
      <div className="manual-toolbar">
        <strong>{group ? group.unit + ' × ' + group.count : tr('groups.selectOnTheMap')}</strong>
        <button
          className="bot-text-button"
          disabled={!actors.length || blocked}
          onClick={() => control.choose([], false)}
        >
          {tr('groups.clear')}
        </button>
      </div>
      <div className="manual-slots" role="group" aria-label={tr('groups.controlGroups')}>
        {digits.map(n => {
          const count = saved.get(n)?.length;
          const save = saving || !count;
          const label = tr(save ? 'groups.saveTo' : 'groups.choose', { slot: n });
          return (
            <button
              key={n}
              className="agent-button"
              aria-pressed={slot === n}
              data-saved={!!count}
              disabled={blocked || (save && !ready)}
              aria-label={label}
              title={label + (count ? ' · ' + count + ' ' + tr('common.units') : '')}
              onClick={() => control.activate(n, save)}
            >
              {n}
            </button>
          );
        })}
      </div>
      <div className="manual-toolbar">
        <button className="bot-text-button" disabled={!ready || blocked} onClick={control.save}>
          {saving ? tr('groups.cancelSave') : tr('groups.saveToLabel')}
        </button>
        {slot !== undefined && (
          <button className="bot-text-button" disabled={blocked} onClick={control.forget}>
            {tr('orders.slotDisband', { slot })}
          </button>
        )}
      </div>
      <p role="status">
        {notice ||
          (saving
            ? tr('groups.chooseAGroupNumber')
            : actors.length && !ready
              ? tr('groups.someMembersAreUnavailable')
              : aim
                ? tr('groups.chooseATargetOnTheMap')
                : tr('groups.ctrlNumberSavesNumberKeysSelect'))}
      </p>
      <fieldset
        disabled={blocked || !ready || !canPlan}
        className="manual-actions"
        aria-label={tr('groups.manualGroupOrders')}
      >
        {(['move', 'attack_move', 'attack'] as const).map(task => (
          <button
            key={task}
            className="agent-button"
            disabled={!mapReady && task !== 'attack'}
            title={!mapReady && task !== 'attack' ? tr('groups.waitingForMap') : undefined}
            aria-pressed={aim === task}
            onClick={() => control.point(task)}
          >
            {taskLabel(task)}
          </button>
        ))}
        <button
          className="agent-button"
          onClick={() => control.issue('stop', { type: 'stop' }, tr('groups.stopCurrentAction'))}
        >
          {tr('common.stop')}
        </button>
        <button
          className="agent-button"
          onClick={() => control.issue('scatter', { type: 'scatter' }, tr('groups.spreadOut'))}
        >
          {tr('common.scatter')}
        </button>
        {(Object.keys(stances) as (keyof typeof stances)[]).map(task => (
          <button
            key={task}
            className="agent-button"
            onClick={() =>
              control.issue(
                task,
                { type: 'set_stance', stance: task },
                tr('groups.changeStanceToLabel', { task: tr(stances[task]) }),
              )
            }
          >
            {tr(stances[task])}
          </button>
        ))}
      </fieldset>
      {!canPlan && <p>{tr('groups.startABotToIssueGroup')}</p>}
    </div>
  );
}
