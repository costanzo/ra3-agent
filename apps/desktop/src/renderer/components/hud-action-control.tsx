import { useState } from 'react';
import type { HudOrder, HudOrderReason, Snapshot } from '../../feed';
import { useSnapshotOrder } from '@/lib/use-snapshot-order';

const errors: Record<HudOrderReason, string> = {
  control_lost: '指挥权已失效，请重新接管。',
  invalid_host: '无法连接，请重新准备对战。',
  invalid_request: '指令无效。',
  invalid_point: '目标无效。',
  unsupported_source: '当前模式不支持这项操作。',
  match_changed: '对局已切换。',
  snapshot_unavailable: '等待最新快照后再试。',
  protocol_unavailable: '当前协议不可释放。',
  not_contained: '该单位已离开驻军建筑或载具。',
  building_unavailable: '该建筑或载具已不可用。',
  input_busy: '已有指令正在处理。',
  command_unavailable: '当前游戏指令暂不可用。',
  command_unsupported_match: '此游戏模式不支持该指令。',
  command_rejected: '游戏拒绝了指令，请检查当前状态。',
  command_unconfirmed: '游戏未确认指令。',
  request_failed: '指令结果未确认，请检查游戏后再试。',
};

type Action = HudOrder['action'];

export function HudActionControl({ snapshot, action, label }: { snapshot: Snapshot; action: Action; label: string }) {
  const [sent, setSent] = useState(false);
  const { blocked, feedback, submit } = useSnapshotOrder<HudOrderReason>(snapshot, errors);

  function send(): void {
    void submit(async () => {
      setSent(false);
      const result = await window.ra3.orderHud({ matchId: snapshot.matchId, action });
      setSent(result.ok);
      return result;
    });
  }

  return (
    <div className="hud-action">
      <button className="unit-action-button" type="button" disabled={blocked} onClick={send}>
        {label}
      </button>
      <div className="hud-action-feedback" role="status">
        {feedback || (sent ? '指令已发送。' : '')}
      </div>
    </div>
  );
}
