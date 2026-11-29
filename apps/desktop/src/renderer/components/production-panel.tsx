import { useEffect, useRef, useState } from 'react';
import type { ProductionOrder, ProductionReason, Snapshot } from '../../feed';

type Building = NonNullable<Snapshot['buildings']>[number];
type Action = ProductionOrder['action'];
type QueueItem = NonNullable<Building['production']>[number];
type ProductionRow = { name: string; count: number; cost?: number };

const number = new Intl.NumberFormat('zh-CN');
const errors: Record<ProductionReason, string> = {
  invalid_host: '无法连接本地生产接口。',
  invalid_request: '生产请求无效。',
  unsupported_source: '当前模式的生产控制暂不可用。',
  match_changed: '对局已切换，操作未执行。',
  snapshot_unavailable: '快照暂不可用，等待更新后再操作。',
  building_unavailable: '这座建筑的生产控制已不可用。',
  unit_unavailable: '这座建筑暂时无法训练该单位。',
  queue_changed: '队列已变化，请查看当前项目。',
  queue_full: '生产队列已满。',
  request_failed: '请求结果未确认，请查看队列后再操作。',
};

export function ProductionPanel({ id, building, snapshot, onClose }: {
  id: string;
  building: Building;
  snapshot: Snapshot;
  onClose: () => void;
}) {
  const [pending, setPending] = useState<number | 'sending' | null>(null);
  const [message, setMessage] = useState('');
  const [confirmCancel, setConfirmCancel] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const active = building.production?.[0];
  const awaitingUpdate = typeof pending === 'number' && snapshot.sequence < pending;
  const busy = pending === 'sending' || awaitingUpdate;
  const stale = snapshot.freshness === 'stale';
  const blocked = busy || stale;
  const canManage = !!building.instanceId && building.trainable !== undefined;
  const rows = productionRows(building);

  useEffect(() => {
    panel.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, []);

  useEffect(() => {
    if (!awaitingUpdate) return;
    const timer = window.setTimeout(() => {
      setPending(null);
      setMessage(errors.request_failed);
    }, 4_000);
    return () => window.clearTimeout(timer);
  }, [awaitingUpdate, pending]);

  async function order(action: Action): Promise<void> {
    if (!building.instanceId || blocked || !canManage) return;
    setConfirmCancel(null);
    setMessage('');
    setPending('sending');
    try {
      const result = await window.ra3.orderProduction({ matchId: snapshot.matchId, buildingId: building.instanceId, action });
      if (result.ok) {
        setPending(result.receipt.sequence);
        return;
      }
      setMessage(errors[result.reason] ?? errors.request_failed);
    } catch {
      setMessage(errors.request_failed);
    }
    setPending(null);
  }

  return (
    <div ref={panel} id={id} className="building-production" role="region" aria-label={`${building.name}生产面板`}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        if (active?.id && confirmCancel === active.id) setConfirmCancel(null);
        else onClose();
      }}>
      <h3 id={`${id}-list`}>{canManage ? '单位生产' : '生产队列'}</h3>
      {rows.size > 0 ? (
        <ul className="production-list" data-controls={canManage} aria-labelledby={`${id}-list`}>
          {Array.from(rows, ([typeId, row]) => {
            const item = active?.typeId === typeId ? active : undefined;
            const itemId = canManage ? item?.id : undefined;
            const progress = item?.progress;
            const confirming = itemId !== undefined && confirmCancel === itemId;
            const paused = item?.state === 'paused';
            const status = productionStatus(item, row.count);
            return (
              <li className="production-line" key={typeId}>
                <div className="production-name">
                  <strong>{row.name}</strong>
                  {row.cost !== undefined && <span className="production-note">{number.format(row.cost)} 资金</span>}
                </div>
                <div className="production-progress">
                  {progress != null && (
                    <div className="production-meter">
                      <progress value={progress} max={100} aria-label={`${row.name}生产进度`} />
                      <span className="production-percent">{Math.round(progress)}%</span>
                    </div>
                  )}
                  {status && <span className="production-note">{status}</span>}
                </div>
                {itemId && !confirming && (
                  <div className="production-actions">
                    <button className="production-button" type="button" disabled={blocked}
                      onClick={() => void order({ type: paused ? 'resume' : 'pause', itemId })}>{paused ? '继续' : '暂停'}</button>
                    <button className="production-button" type="button" disabled={blocked} onClick={() => {
                      if ((progress ?? 0) > 0) setConfirmCancel(itemId);
                      else void order({ type: 'cancel', itemId });
                    }}>取消生产</button>
                  </div>
                )}
                <span className="production-count" data-empty={row.count === 0}>
                  {building.production ? <><span className="sr-only">队列数量 </span>×{number.format(row.count)}</> : '—'}
                </span>
                {canManage && row.cost !== undefined && (
                  <button className="production-button production-train" data-tone="primary" type="button"
                    aria-label={`训练 ${row.name}`} disabled={blocked}
                    onClick={() => void order({ type: 'train', typeId })}>训练</button>
                )}
                {itemId && confirming && (
                  <div className="production-actions production-confirm">
                    <span className="production-note">取消当前生产的{row.name}？</span>
                    <button className="production-button" data-tone="warn" type="button" autoFocus disabled={blocked}
                      onClick={() => void order({ type: 'cancel', itemId })}>确认取消</button>
                    <button className="production-button" type="button" onClick={() => setConfirmCancel(null)}>保留</button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      ) : <p className="production-note">{building.production ? '队列为空' : '生产状态暂不可用'}</p>}
      {canManage ? (
        <div className="production-feedback" role="status">
          {stale ? '快照已过期，操作暂不可用' : busy ? '确认中…' : message}
        </div>
      ) : building.production && <p className="production-note production-read-only">当前建筑的生产控制暂不可用</p>}
    </div>
  );
}

function productionStatus(item: QueueItem | undefined, count: number): string {
  if (!item) return count > 0 ? '排队中' : '';
  if (item.state === 'paused') return '已暂停';
  if (item.state === 'waiting_for_funds') return '等待资金';
  return item.progress == null ? '生产中' : '';
}

function productionRows(building: Building): Map<string, ProductionRow> {
  const rows = new Map<string, ProductionRow>();
  for (const unit of building.trainable ?? []) {
    rows.set(unit.typeId, { name: unit.name, cost: unit.cost, count: 0 });
  }
  for (const item of building.production ?? []) {
    const row = rows.get(item.typeId);
    if (row) row.count += 1;
    else rows.set(item.typeId, { name: item.name ?? item.typeId, count: 1 });
  }
  return rows;
}
