import { useEffect, useRef } from 'react';
import type { Snapshot, UnitOrder, UnitOrderReason } from '../../feed';
import { useSnapshotOrder } from '@/lib/use-snapshot-order';

type Action = UnitOrder['action'];
type Control = NonNullable<Snapshot['units'][number]['control']>;

const directions = [
  { direction: 'up', label: '上', description: 'Y − 100' },
  { direction: 'down', label: '下', description: 'Y + 100' },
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

export function UnitControlPanel({ id, name, control, snapshot, onClose }: {
  id: string;
  name: string;
  control: Control;
  snapshot: Snapshot;
  onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const { blocked, feedback, submit } = useSnapshotOrder<UnitOrderReason>(snapshot, errors);

  useEffect(() => {
    panel.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, []);

  function order(action: Action): void {
    void submit(() => window.ra3.orderUnit({ matchId: snapshot.matchId, unitId: control.instanceId, action }));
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
        <fieldset disabled={blocked}>
          <legend>移动</legend>
          <div className="unit-control-buttons">
            {directions.map(({ direction, label, description }) => (
              <button key={direction} className="unit-action-button" type="button"
                aria-label={`向${label}移动 100`} title={description} onClick={() => order({ type: 'move', direction })}>{label}</button>
            ))}
          </div>
        </fieldset>
        <fieldset disabled={blocked}>
          <legend>战斗姿态</legend>
          <div className="unit-control-buttons">
            {stances.map(({ stance, label }) => (
              <button key={stance} className="unit-action-button" type="button" aria-pressed={stance === control.stance}
                onClick={() => order({ type: 'set_stance', stance })}>{label}</button>
            ))}
          </div>
        </fieldset>
        {control.alternateMode && (
          <fieldset disabled={blocked}>
            <legend>单位模式</legend>
            <button className="unit-action-button" type="button" onClick={() => order({ type: 'switch_mode' })}>
              切换为{control.alternateMode}
            </button>
          </fieldset>
        )}
      </div>
      <div className="unit-control-feedback" role="status">{feedback}</div>
    </div>
  );
}
