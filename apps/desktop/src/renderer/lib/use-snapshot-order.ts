import { useEffect, useState } from 'react';
import type { OrderReason, OrderResult, Snapshot } from '../../feed';

export const orderErrors: Record<OrderReason, string> = {
  control_lost: '指挥权已失效，请重新接管。',
  input_busy: '已有指令正在处理，请稍后再试。',
  invalid_host: '无法连接，请重新准备对战。',
  invalid_request: '指令无效，请确认 RA3 Agent 已更新。',
  invalid_point: '目标坐标无效或不可通行。',
  unsupported_source: '当前模式不支持这项操作。',
  match_changed: '对局已切换，操作未执行。',
  snapshot_unavailable: '快照暂不可用，等待更新后再操作。',
  unit_unavailable: '该单位已不可操作。',
  unit_contained: '该单位在载具或建筑内，离开后可操作。',
  not_contained: '该单位已离开驻军建筑或载具。',
  mode_unavailable: '该单位没有可切换的模式。',
  target_unavailable: '当前目标不可用。',
  input_unavailable: '暂时无法读取游戏对局或单位，请稍后再试。',
  building_unavailable: '该建筑或载具已不可用。',
  queue_changed: '队列已变化，请查看当前项目。',
  queue_full: '生产队列已满。',
  tech_locked: '当前科技条件不满足，请查看生产项的前置要求。',
  protocol_unavailable: '当前协议不可用。',
  command_unavailable: '游戏指令暂不可用。如果刚更新了 RA3 Agent，请重启游戏。',
  command_unsupported_match: '游戏操作仅支持 Steam 1.12 单机遭遇战。',
  command_rejected: '游戏拒绝了指令，请检查当前状态。',
  command_unconfirmed: '游戏未确认指令，请核对游戏状态后再操作。',
  request_failed: '指令结果未确认，请核对游戏状态后再操作。',
};

export function useSnapshotOrder(snapshot: Snapshot, success = '') {
  const [pending, setPending] = useState<number | 'sending' | null>(null);
  const [message, setMessage] = useState('');
  const awaitingUpdate = typeof pending === 'number' && snapshot.sequence < pending;
  const busy = pending === 'sending' || awaitingUpdate;
  const stale = snapshot.freshness === 'stale';
  const uncertain = orderErrors.request_failed;

  useEffect(() => {
    if (!awaitingUpdate) return;
    const timer = window.setTimeout(() => {
      setPending(null);
      setMessage(uncertain);
    }, 4_000);
    return () => window.clearTimeout(timer);
  }, [awaitingUpdate, pending, uncertain]);

  async function submit(request: () => Promise<OrderResult>): Promise<void> {
    if (busy || stale) return;
    setMessage('');
    setPending('sending');
    try {
      const result = await request();
      if (result.ok) {
        setMessage(success);
        setPending(result.receipt.sequence);
        return;
      }
      setMessage(orderErrors[result.reason] ?? uncertain);
    } catch {
      setMessage(uncertain);
    }
    setPending(null);
  }

  return {
    blocked: busy || stale,
    feedback: stale ? '快照已过期，操作暂不可用' : busy ? '确认中…' : message,
    submit,
  };
}
