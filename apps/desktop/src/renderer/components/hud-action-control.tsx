import { useState } from 'react';
import type { HudOrder, HudOrderReason, Snapshot } from '../../feed';
import { useSnapshotOrder } from '@/lib/use-snapshot-order';

const errors: Record<HudOrderReason, string> = {
  invalid_host: '无法连接本地启动器。',
  invalid_request: '指令无效。',
  invalid_point: '请检查游戏窗口内的坐标。',
  unsupported_source: '当前启动器不支持这项操作。',
  match_changed: '对局已切换。',
  snapshot_unavailable: '等待最新快照后再试。',
  protocol_unavailable: '当前协议不可释放。',
  not_contained: '该单位已离开驻军建筑或载具。',
  building_unavailable: '该建筑或载具已不可用。',
  game_not_foreground: '未在 3 秒内切回游戏，请重试。',
  input_busy: '已有指令正在处理。',
  command_unavailable: '当前游戏指令暂不可用。',
  command_unsupported_match: '此游戏模式不支持该指令。',
  command_rejected: '游戏拒绝了指令，请检查当前状态。',
  command_unconfirmed: '游戏未确认指令。',
  request_failed: '指令结果未确认，请检查游戏后再试。',
};

type Action = HudOrder['action'];

export function HudActionControl({ snapshot, action, label, points }: {
  snapshot: Snapshot;
  action: Action;
  label: string;
  points?: 'button' | 'selection_and_button';
}) {
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState(false);
  const { blocked, feedback, submit } = useSnapshotOrder<HudOrderReason>(snapshot, errors);

  function send(order: Action): void {
    void submit(async () => {
      setSent(false);
      const result = await window.ra3.orderHud({ matchId: snapshot.matchId, action: order });
      setSent(result.ok);
      return result;
    });
  }

  return (
    <div className="hud-action">
      <button className="unit-action-button" type="button" disabled={blocked}
        aria-expanded={points ? open : undefined}
        onClick={() => points ? setOpen(!open) : send(action)}>{label}</button>
      {points && open && (
        <form className="hud-action-form" onSubmit={event => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          const button = { x: Number(fields.get('button-x')), y: Number(fields.get('button-y')) };
          if (action.type === 'evacuate') {
            const selection = { x: Number(fields.get('selection-x')), y: Number(fields.get('selection-y')) };
            send({ ...action, selection, button });
          } else {
            send({ ...action, button });
          }
        }}>
          {points === 'selection_and_button' && <ClientPointFields name="selection" legend="驻军建筑或载具" disabled={blocked} />}
          <ClientPointFields name="button" legend={action.type === 'evacuate' ? '撤出按钮' : '协议按钮'} disabled={blocked} />
          <p className="hud-action-note">坐标从游戏窗口左上角算起。发送后 3 秒内切回游戏。</p>
          <button className="unit-action-button" type="submit" disabled={blocked}>发送</button>
        </form>
      )}
      <div className="hud-action-feedback" role="status">
        {feedback || (sent ? action.type === 'activate_protocol' && points
          ? '已发送。需要目标时，请在游戏内选取。' : '指令已发送。' : '')}
      </div>
    </div>
  );
}

function ClientPointFields({ name, legend, disabled }: { name: string; legend: string; disabled: boolean }) {
  return (
    <fieldset className="hud-action-point" disabled={disabled}>
      <legend>{legend}</legend>
      <label>X <input name={`${name}-x`} type="number" min={0} max={65535} step={1} required /></label>
      <label>Y <input name={`${name}-y`} type="number" min={0} max={65535} step={1} required /></label>
    </fieldset>
  );
}
