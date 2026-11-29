import { useEffect, useRef, useState } from 'react';
import type { NativeMoveFailure, NativeMoveRequest, Snapshot, UnitOrder, UnitOrderReason } from '../../feed';
import { useSnapshotOrder } from '@/lib/use-snapshot-order';

type Action = UnitOrder['action'];
type Direction = NativeMoveRequest['unitMove']['direction'];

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
  invalid_host: '无法连接本地单位指令接口。',
  invalid_request: '单位指令无效。',
  unsupported_source: '当前模式的单位操作暂不可用。',
  match_changed: '对局已切换，操作未执行。',
  snapshot_unavailable: '快照暂不可用，等待更新后再操作。',
  unit_unavailable: '该单位已不可操作。',
  mode_unavailable: '该单位没有可切换的模式。',
  request_failed: '指令结果未确认，请查看单位状态后再操作。',
};

const moveErrors: Record<NativeMoveFailure, string> = {
  invalid_host: '无法连接本地移动接口。',
  invalid_request: '移动请求无效，请确认 Launcher 已更新。',
  unsupported_source: '当前 Launcher 不支持后台移动，请更新并重启。',
  match_changed: '对局已切换，请重新选择单位。',
  snapshot_unavailable: '等待当前对局的最新快照后再试。',
  unit_unavailable: '该单位已不可操作。',
  target_unavailable: '该单位的目标坐标暂不可用。',
  game_not_foreground: 'Launcher 仍在使用旧版移动方式，请更新并重启。',
  invalid_point: '移动目标无效。',
  input_busy: '已有指令正在处理，请稍后再试。',
  input_unavailable: '暂时无法读取游戏对局或单位，请稍后再试。',
  input_failed: '发送移动指令失败。',
  command_unavailable: '当前游戏的原生移动入口暂不可用。',
  command_unsupported_match: '后台移动目前只支持 Steam 1.12 单机遭遇战。',
  command_rejected: '游戏拒绝了这条移动指令。',
  command_unconfirmed: '游戏没有确认移动。请检查游戏是否暂停，以及单位的位置。',
  request_failed: '移动结果未确认，请查看游戏中的单位。',
};

export function UnitControlPanel({ id, name, unit, native, snapshot, onClose }: {
  id: string;
  name: string;
  unit: Snapshot['units'][number];
  native: boolean;
  snapshot: Snapshot;
  onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const { blocked, feedback, submit } = useSnapshotOrder<UnitOrderReason>(snapshot, errors);
  const movePending = useRef(false);
  const [moving, setMoving] = useState(false);
  const [moveFeedback, setMoveFeedback] = useState('');
  const stale = snapshot.freshness === 'stale';
  const control = native ? undefined : unit.control;

  useEffect(() => {
    panel.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, []);

  function order(action: Action): void {
    if (!control) return;
    void submit(() => window.ra3.orderUnit({ matchId: snapshot.matchId, unitId: control.instanceId, action }));
  }

  async function move(direction: Direction): Promise<void> {
    if (!native) {
      order({ type: 'move', direction });
      return;
    }
    const unitId = unit.nativeId;
    if (movePending.current || stale || unitId === undefined) return;
    movePending.current = true;
    setMoving(true);
    setMoveFeedback('');
    try {
      const result = await window.ra3.moveNativeUnit({ matchId: snapshot.matchId, unitMove: { unitId, direction } });
        setMoveFeedback(result.ok ? '游戏已收到移动指令。' : moveErrors[result.reason] ?? moveErrors.request_failed);
    } catch {
      setMoveFeedback(moveErrors.request_failed);
    } finally {
      movePending.current = false;
      setMoving(false);
    }
  }

  return (
    <div ref={panel} id={id} className="unit-control" role="region" aria-label={`${name}操作面板`}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
      }}>
      <div className="unit-control-groups">
        <fieldset disabled={native ? stale || moving : blocked}>
          <legend>{native ? '按地图坐标移动' : '移动'}</legend>
          <div className="unit-control-buttons">
            {directions.map(({ direction, label, description }) => (
              <button key={direction} className="unit-action-button" type="button"
                aria-label={`向${label}移动 100`} title={description}
                onClick={() => void move(direction)}>{label}</button>
            ))}
          </div>
        </fieldset>
        {control && <fieldset disabled={blocked}>
          <legend>战斗姿态</legend>
          <div className="unit-control-buttons">
            {stances.map(({ stance, label }) => (
              <button key={stance} className="unit-action-button" type="button" aria-pressed={stance === control.stance}
                onClick={() => order({ type: 'set_stance', stance })}>{label}</button>
            ))}
          </div>
        </fieldset>}
        {control?.alternateMode && (
          <fieldset disabled={blocked}>
            <legend>单位模式</legend>
            <button className="unit-action-button" type="button" onClick={() => order({ type: 'switch_mode' })}>
              切换为{control.alternateMode}
            </button>
          </fieldset>
        )}
      </div>
      <div className="unit-control-feedback" role="status">
        {native ? (moving ? '等待游戏确认移动…' : stale ? '快照已过期，操作暂不可用。' : moveFeedback) : feedback}
      </div>
    </div>
  );
}
