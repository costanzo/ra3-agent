import { useEffect, useRef, useState } from 'react';
import type { NativeUnitFailure, NativeUnitOrder, Snapshot, UnitOrder, UnitOrderReason } from '../../feed';
import { useSnapshotOrder } from '@/lib/use-snapshot-order';
import { UnitAbilityControls } from './unit-ability-controls';
import { HudActionControl } from './hud-action-control';

type Action = UnitOrder['action'];
type Move = Extract<Action, { type: 'move' }>;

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
const errors: Record<UnitOrderReason, string> = {
  control_lost: '指挥权已失效，请重新接管。',
  input_busy: '已有指令正在处理，请稍后再试。',
  invalid_host: '无法连接，请重新准备对战。',
  invalid_request: '单位指令无效。',
  invalid_point: '移动目标不可通行。',
  unsupported_source: '当前模式的单位操作暂不可用。',
  match_changed: '对局已切换，操作未执行。',
  snapshot_unavailable: '快照暂不可用，等待更新后再操作。',
  unit_unavailable: '该单位已不可操作。',
  mode_unavailable: '该单位没有可切换的模式。',
  request_failed: '指令结果未确认，请查看单位状态后再操作。',
};

const nativeErrors: Record<NativeUnitFailure, string> = {
  control_lost: '指挥权已失效，请重新接管。',
  invalid_host: '无法连接，请重新准备对战。',
  invalid_request: '单位指令无效，请确认 RA3 Agent 已更新。',
  unsupported_source: '当前版本不支持此操作，请更新并重启 RA3 Agent。',
  match_changed: '对局已切换，请重新选择单位。',
  snapshot_unavailable: '等待当前对局的最新快照后再试。',
  unit_unavailable: '该单位已不可操作。',
  target_unavailable: '该单位的目标坐标暂不可用。',
  unit_contained: '该单位在载具或建筑内，离开后可操作。',
  invalid_point: '移动目标无效。',
  input_busy: '已有指令正在处理，请稍后再试。',
  input_unavailable: '暂时无法读取游戏对局或单位，请稍后再试。',
  command_unavailable: '游戏指令暂不可用。如果刚更新了 RA3 Agent，请重启游戏。',
  command_unsupported_match: '后台单位操作支持 Steam 1.12 单机遭遇战。',
  command_rejected: '当前单位无法执行这条指令。请检查单位状态或技能冷却。',
  command_unconfirmed: '游戏未确认指令，请检查游戏是否暂停。',
  request_failed: '指令结果未确认，请查看游戏中的单位。',
};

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
  const { blocked, feedback, submit } = useSnapshotOrder<UnitOrderReason>(snapshot, errors);
  const nativePending = useRef(false);
  const [sending, setSending] = useState(false);
  const [nativeFeedback, setNativeFeedback] = useState('');
  const [destination, setDestination] = useState({ x: '', y: '' });
  const target = { x: Number(destination.x), y: Number(destination.y) };
  const validTarget =
    destination.x !== '' &&
    destination.y !== '' &&
    [target.x, target.y].every(value => Number.isFinite(value) && value >= 0 && value <= 65536);
  const stale = snapshot.freshness === 'stale';
  const control = native ? undefined : unit.control;
  const nativeControl = native ? unit.nativeControl : undefined;
  const stance = nativeControl?.stance ?? control?.stance;
  const nativeMode = nativeControl?.mode;
  const nextMode = nativeMode?.nextLabel ?? control?.alternateMode;
  const contained = !!unit.containment;
  const disabled = contained || (native ? stale || sending : blocked);
  const identifier = native ? unit.nativeId : control?.instanceId;

  useEffect(() => {
    panel.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, []);

  function order(action: Action): void {
    if (!control || contained) return;
    void submit(() => window.ra3.orderUnit({ matchId: snapshot.matchId, unitId: control.instanceId, action }));
  }

  async function orderNative(action: NativeUnitOrder['action'] | Move): Promise<void> {
    const unitId = unit.nativeId;
    if (nativePending.current || stale || contained || unitId === undefined) return;
    nativePending.current = true;
    setSending(true);
    setNativeFeedback('');
    try {
      const matchId = snapshot.matchId;
      const result = await window.ra3.orderNativeUnit(
        action.type === 'move'
          ? {
              matchId,
              unitMove:
                'target' in action ? { unitId, target: action.target } : { unitId, direction: action.direction },
            }
          : { matchId, unitId, action },
      );
      setNativeFeedback(result.ok ? '游戏已收到指令。' : (nativeErrors[result.reason] ?? nativeErrors.request_failed));
    } catch {
      setNativeFeedback(nativeErrors.request_failed);
    } finally {
      nativePending.current = false;
      setSending(false);
    }
  }

  function move(action: Move): void {
    if (native) void orderNative(action);
    else order(action);
  }

  function setStance(value: NonNullable<typeof stance>): void {
    const action = { type: 'set_stance', stance: value } as const;
    if (native) void orderNative(action);
    else order(action);
  }

  function switchMode(): void {
    if (nativeMode) {
      void orderNative({ type: 'set_mode', alternate: !nativeMode.alternate });
    } else {
      order({ type: 'switch_mode' });
    }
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
            action={{ type: 'evacuate', unitId: String(identifier) }}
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
                if (!disabled && validTarget) move({ type: 'move', target });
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
                  onClick={() => move({ type: 'move', direction })}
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
                    onClick={() => setStance(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </fieldset>
          )}
          {nextMode && (
            <fieldset disabled={disabled}>
              <legend>单位模式</legend>
              <button className="unit-action-button" type="button" onClick={switchMode}>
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
              onUse={(abilityId, target) => void orderNative({ type: 'use_ability', abilityId, target })}
            />
          )}
        </div>
      )}
      {!contained && (
        <div className="unit-control-feedback" role="status">
          {native ? (sending ? '等待游戏确认…' : stale ? '快照已过期，操作暂不可用。' : nativeFeedback) : feedback}
        </div>
      )}
    </div>
  );
}
