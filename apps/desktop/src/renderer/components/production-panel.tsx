import { useEffect, useRef, useState } from 'react';
import type { ProductionOrder, ProductionReason, Snapshot } from '../../feed';
import { ObjectPortrait } from '@/components/object-portrait';
import { useSnapshotOrder } from '@/lib/use-snapshot-order';

type Building = NonNullable<Snapshot['buildings']>[number];
type Action = ProductionOrder['action'];
type QueueItem = NonNullable<Building['production']>[number];
type ProductionRow = {
  name: string;
  count: number;
  option?: NonNullable<Building['trainable']>[number];
  current?: QueueItem;
};

const number = new Intl.NumberFormat('zh-CN');
const axes = ['x', 'y', 'z'] as const;
const errors: Record<ProductionReason, string> = {
  control_lost: '指挥权已失效，请重新接管。',
  invalid_host: '无法连接本地建筑指令接口。',
  invalid_request: '建筑指令无效。',
  unsupported_source: '当前模式暂不支持这项建筑操作。',
  match_changed: '对局已切换，操作未执行。',
  snapshot_unavailable: '快照暂不可用，等待更新后再操作。',
  building_unavailable: '这座建筑已不可操作。',
  unit_unavailable: '这座建筑暂时无法生产该项目。',
  queue_changed: '队列已变化，请查看当前项目。',
  queue_full: '生产队列已满。',
  tech_locked: '当前科技条件不满足，请查看生产项的前置要求。',
  input_busy: '游戏正在处理上一条指令，请稍后重试。',
  command_unavailable: '建筑指令暂不可用。',
  command_unsupported_match: '建筑操作仅在单机遭遇战可用。',
  command_rejected: '当前建筑无法执行这条指令。',
  command_unconfirmed: '游戏未确认指令，请查看建筑状态后再操作。',
  request_failed: '请求结果未确认，请查看建筑状态后再操作。',
};

export function ProductionPanel({
  id,
  building,
  snapshot,
  onClose,
}: {
  id: string;
  building: Building;
  snapshot: Snapshot;
  onClose: () => void;
}) {
  const [confirmCancel, setConfirmCancel] = useState<string | null>(null);
  const [placementType, setPlacementType] = useState<string | null>(null);
  const [confirmSell, setConfirmSell] = useState(false);
  const placementTrigger = useRef<HTMLButtonElement | null>(null);
  const sellTrigger = useRef<HTMLButtonElement>(null);
  const { blocked, feedback, submit } = useSnapshotOrder<ProductionReason>(snapshot, errors);
  const panel = useRef<HTMLDivElement>(null);
  const canManage = !!building.instanceId && !!building.trainable?.length;
  const maintenance = building.instanceId ? building.nativeControl : undefined;
  const repairing = maintenance?.repairing;
  const fullHealth = !!building.health && building.health.current >= building.health.max;
  const rows = productionRows(building);
  const placementOpen = placementType !== null && rows.get(placementType)?.current?.state === 'ready_to_place';

  useEffect(() => {
    panel.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, []);

  function order(action: Action): void {
    const buildingId = building.instanceId;
    if (!buildingId || blocked) return;
    setConfirmCancel(null);
    setConfirmSell(false);
    void submit(() => window.ra3.orderProduction({ matchId: snapshot.matchId, buildingId, action }));
  }

  function closePlacement(): void {
    setPlacementType(null);
    placementTrigger.current?.focus();
  }

  function cancelSale(): void {
    setConfirmSell(false);
    sellTrigger.current?.focus();
  }

  return (
    <div
      ref={panel}
      id={id}
      className="building-production"
      role="region"
      aria-label={`${building.name}生产面板`}
      onKeyDown={event => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        if (confirmSell) cancelSale();
        else if (confirmCancel) setConfirmCancel(null);
        else if (placementOpen) closePlacement();
        else onClose();
      }}
    >
      {maintenance && (
        <div className="building-maintenance">
          {repairing !== undefined && (
            <button
              className="production-button"
              type="button"
              disabled={blocked || (!repairing && fullHealth)}
              title={!repairing && fullHealth ? '建筑已满血' : undefined}
              onClick={() => order({ type: 'repair', enabled: !repairing })}
            >
              {repairing ? '停止修复' : '修复'}
            </button>
          )}
          {maintenance.canSell && (
            <button
              ref={sellTrigger}
              className="production-button"
              data-tone="warn"
              type="button"
              aria-expanded={confirmSell}
              disabled={blocked}
              onClick={() => setConfirmSell(true)}
            >
              出售
            </button>
          )}
          {confirmSell && maintenance.canSell && (
            <div className="building-sale-confirm">
              <span>出售{building.name}？</span>
              <button className="production-button" type="button" autoFocus onClick={cancelSale}>
                取消
              </button>
              <button
                className="production-button"
                data-tone="warn"
                type="button"
                disabled={blocked}
                onClick={() => order({ type: 'sell' })}
              >
                确认出售
              </button>
            </div>
          )}
        </div>
      )}
      {(rows.size > 0 || building.production) && <h3 id={`${id}-list`}>{canManage ? '生产' : '生产队列'}</h3>}
      {rows.size > 0 ? (
        <ul className="production-list" data-controls={canManage} aria-labelledby={`${id}-list`}>
          {Array.from(rows, ([typeId, row]) => {
            const item = row.current;
            const itemId = canManage ? item?.id : undefined;
            const progress = item?.progress;
            const confirming = itemId !== undefined && confirmCancel === itemId;
            const paused = item?.state === 'paused';
            const status = productionStatus(item, row.count);
            const readyToPlace = item?.state === 'ready_to_place';
            const disabledReason = readyToPlace ? undefined : row.option?.disabledReason;
            const placing = readyToPlace && placementType === typeId;
            const actionLabel = row.option?.structure ? '建造' : '生产';
            return (
              <li className="production-line" key={typeId} data-tech-locked={disabledReason ? true : undefined}>
                <div className="production-name">
                  <ObjectPortrait typeId={typeId} showPlaceholder={!!row.option} />
                  <div className="production-name-text">
                    <strong>{row.name}</strong>
                    {row.option && <span className="production-note">{number.format(row.option.cost)} 资金</span>}
                    {disabledReason && <span className="production-lock">{disabledReason}</span>}
                  </div>
                </div>
                <div className="production-progress">
                  {progress != null && !readyToPlace && (
                    <div className="production-meter">
                      <progress value={progress} max={100} aria-label={`${row.name}生产进度`} />
                      <span className="production-percent">{Math.round(progress)}%</span>
                    </div>
                  )}
                  {status && <span className="production-note">{status}</span>}
                </div>
                {itemId && !confirming && (
                  <div className="production-actions">
                    <button
                      className="production-button"
                      type="button"
                      disabled={blocked}
                      onClick={() => void order({ type: paused ? 'resume' : 'pause', itemId })}
                    >
                      {paused ? '继续' : '暂停'}
                    </button>
                    <button
                      className="production-button"
                      type="button"
                      disabled={blocked}
                      onClick={() => {
                        if ((progress ?? 0) > 0) setConfirmCancel(itemId);
                        else void order({ type: 'cancel', itemId });
                      }}
                    >
                      取消生产
                    </button>
                  </div>
                )}
                <span className="production-count" data-empty={row.count === 0}>
                  {building.production ? (
                    <>
                      <span className="sr-only">队列数量 </span>×{number.format(row.count)}
                    </>
                  ) : (
                    '—'
                  )}
                </span>
                {canManage && row.option && (
                  <div className="production-train">
                    <button
                      className="production-button"
                      data-tone="primary"
                      type="button"
                      aria-label={`${readyToPlace ? '放置' : actionLabel} ${row.name}`}
                      aria-expanded={readyToPlace ? placing : undefined}
                      disabled={blocked || !!disabledReason}
                      onClick={event => {
                        if (readyToPlace) {
                          placementTrigger.current = event.currentTarget;
                          setPlacementType(placing ? null : typeId);
                        } else {
                          order({ type: row.option?.structure ? 'build' : 'train', typeId });
                        }
                      }}
                    >
                      {readyToPlace ? '放置' : actionLabel}
                    </button>
                    {!row.option.structure && (
                      <button
                        className="production-button"
                        type="button"
                        disabled={blocked || !!disabledReason}
                        aria-label={`排队生产 5 个${row.name}`}
                        title="一次排队 5 个"
                        onClick={() => order({ type: 'train_five', typeId })}
                      >
                        +5
                      </button>
                    )}
                  </div>
                )}
                {canManage && placing && (
                  <PlacementForm
                    name={row.name}
                    elevation={Math.round(building.position.z)}
                    disabled={blocked}
                    onPlace={position => order({ type: 'place', typeId, position })}
                    onClose={closePlacement}
                  />
                )}
                {itemId && confirming && (
                  <div className="production-actions production-confirm">
                    <span className="production-note">取消当前生产的{row.name}？</span>
                    <button
                      className="production-button"
                      data-tone="warn"
                      type="button"
                      autoFocus
                      disabled={blocked}
                      onClick={() => void order({ type: 'cancel', itemId })}
                    >
                      确认取消
                    </button>
                    <button className="production-button" type="button" onClick={() => setConfirmCancel(null)}>
                      保留
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        (!maintenance || building.production) && (
          <p className="production-note">{building.production ? '队列为空' : '生产状态暂不可用'}</p>
        )
      )}
      {canManage || maintenance ? (
        <div className="production-feedback" role="status">
          {feedback}
        </div>
      ) : (
        building.production && <p className="production-note production-read-only">当前建筑的生产控制暂不可用</p>
      )}
    </div>
  );
}

function productionStatus(item: QueueItem | undefined, count: number): string {
  if (!item) return count > 0 ? '排队中' : '';
  if (item.state === 'paused') return '已暂停';
  if (item.state === 'waiting_for_funds') return '等待资金';
  if (item.state === 'ready_to_place') return '待放置';
  return item.progress == null ? '生产中' : '';
}

function productionRows(building: Building): Map<string, ProductionRow> {
  const rows = new Map<string, ProductionRow>();
  for (const option of building.trainable ?? []) {
    rows.set(option.typeId, { name: option.name, option, count: 0 });
  }
  for (const [index, item] of (building.production ?? []).entries()) {
    const row = rows.get(item.typeId) ?? { name: item.name ?? item.typeId, count: 0 };
    row.count += 1;
    if (!row.current && (item.state ? item.state !== 'queued' : index === 0)) row.current = item;
    rows.set(item.typeId, row);
  }
  return rows;
}

function PlacementForm({
  name,
  elevation,
  disabled,
  onPlace,
  onClose,
}: {
  name: string;
  elevation: number;
  disabled: boolean;
  onPlace: (position: Building['position']) => void;
  onClose: () => void;
}) {
  return (
    <form
      className="unit-ability-target production-placement"
      aria-label={`放置 ${name}`}
      onSubmit={event => {
        event.preventDefault();
        if (disabled) return;
        const fields = new FormData(event.currentTarget);
        onPlace({ x: Number(fields.get('x')), y: Number(fields.get('y')), z: Number(fields.get('z')) });
      }}
    >
      <fieldset disabled={disabled}>
        <legend>放置坐标</legend>
        <div className="unit-ability-coordinates">
          {axes.map(axis => (
            <label key={axis}>
              {axis.toUpperCase()}
              <input
                name={axis}
                type="number"
                step="1"
                min="-65536"
                max="65536"
                required
                autoFocus={axis === 'x'}
                defaultValue={axis === 'z' ? elevation : undefined}
              />
            </label>
          ))}
        </div>
        <div className="unit-control-buttons">
          <button className="production-button" type="submit" data-tone="primary">
            确认放置
          </button>
          <button className="production-button" type="button" onClick={onClose}>
            取消
          </button>
        </div>
      </fieldset>
    </form>
  );
}
