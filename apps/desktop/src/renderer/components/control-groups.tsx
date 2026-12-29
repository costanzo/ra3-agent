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

type Aim = '移动' | '行进攻击' | '指定攻击';
const stances = { 警戒: 'guard', 侵略: 'aggressive', 固守: 'hold_ground', 停火: 'hold_fire' } as const;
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
  const group = useMemo(() => selectionGroup(state.current, snapshot), [state.current, snapshot]);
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
      setNotice('最多选择 32 个单位，请缩小选区。');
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
        setNotice('请先框选可操作的己方单位。');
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
    if (aim === '指定攻击') {
      if (enemy?.side !== 'enemy' || !enemy.targetId) {
        setNotice('请选择可见且可攻击的敌方目标。');
        return;
      }
      issue(
        aim,
        { type: 'attack', targetType: enemy.kind, targetId: enemy.targetId, playerId: enemy.owner },
        '攻击 ' + enemy.name + ' · ' + enemy.targetId,
      );
    } else {
      if (!point || ![point.x, point.y].every(v => Number.isFinite(v) && v >= 0 && v <= 65536)) {
        setNotice('请在地图范围内选择目的地。');
        return;
      }
      issue(
        aim,
        { type: 'move', target: point, ...(aim === '行进攻击' && { mode: 'attack' as const }) },
        aim + '到（' + Math.round(point.x) + '，' + Math.round(point.y) + '）',
      );
    }
  }
  const hint =
    notice ||
    (aim === '指定攻击'
      ? '点击可见敌方目标'
      : aim
        ? '点击目的地'
        : actors.length
          ? (slot === undefined ? '已选' : slot + ' 号编组') + ' × ' + actors.length
          : '拖动框选己方单位');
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
        <strong>{group ? group.unit + ' × ' + group.count : '在地图上框选'}</strong>
        <button
          className="bot-text-button"
          disabled={!actors.length || blocked}
          onClick={() => control.choose([], false)}
        >
          清空
        </button>
      </div>
      <div className="manual-slots" role="group" aria-label="数字编组">
        {digits.map(n => {
          const count = saved.get(n)?.length;
          const save = saving || !count;
          const label = (save ? '保存到' : '选择') + n + ' 号编组';
          return (
            <button
              key={n}
              className="agent-button"
              aria-pressed={slot === n}
              data-saved={!!count}
              disabled={blocked || (save && !ready)}
              aria-label={label}
              title={label + (count ? ' · ' + count + ' 个单位' : '')}
              onClick={() => control.activate(n, save)}
            >
              {n}
            </button>
          );
        })}
      </div>
      <div className="manual-toolbar">
        <button className="bot-text-button" disabled={!ready || blocked} onClick={control.save}>
          {saving ? '取消保存' : '保存到…'}
        </button>
        {slot !== undefined && (
          <button className="bot-text-button" disabled={blocked} onClick={control.forget}>
            解散 {slot} 组
          </button>
        )}
      </div>
      <p role="status">
        {notice ||
          (saving
            ? '请选择要写入的编号。'
            : actors.length && !ready
              ? '部分成员暂不可用。'
              : aim
                ? '在地图上选取目标。'
                : 'Ctrl + 数字保存，数字键选组。')}
      </p>
      <fieldset disabled={blocked || !ready || !canPlan} className="manual-actions" aria-label="手动编组指令">
        {(['移动', '行进攻击', '指定攻击'] as const).map(task => (
          <button
            key={task}
            className="agent-button"
            disabled={!mapReady && task !== '指定攻击'}
            title={!mapReady && task !== '指定攻击' ? '等待本局地图' : undefined}
            aria-pressed={aim === task}
            onClick={() => control.point(task)}
          >
            {task}
          </button>
        ))}
        <button className="agent-button" onClick={() => control.issue('停止', { type: 'stop' }, '停止当前行动')}>
          停止
        </button>
        <button className="agent-button" onClick={() => control.issue('散开', { type: 'scatter' }, '分散队形')}>
          散开
        </button>
        {(Object.keys(stances) as (keyof typeof stances)[]).map(task => (
          <button
            key={task}
            className="agent-button"
            onClick={() =>
              control.issue(task, { type: 'set_stance', stance: stances[task] }, '切换战斗姿态为「' + task + '」')
            }
          >
            {task}
          </button>
        ))}
      </fieldset>
      {!canPlan && <p>启动机器人后可下达编组指令。</p>}
    </div>
  );
}
