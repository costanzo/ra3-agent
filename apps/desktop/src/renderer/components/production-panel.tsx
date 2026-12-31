import { gameName } from '../../i18n/game';
import { tr, numberFormat } from '../../i18n';
import { useEffect, useRef, useState } from 'react';
import type { BuildingOrder, Snapshot } from '../../feed';
import { DestinationForm } from './tactical-orders';
import { ObjectPortrait } from '@/components/object-portrait';
import { useSnapshotOrder } from '@/lib/use-snapshot-order';

type Building = NonNullable<Snapshot['buildings']>[number];
type Action = BuildingOrder['action'];
type QueueItem = NonNullable<Building['production']>[number];
type ProductionRow = {
  name: string;
  count: number;
  option?: NonNullable<Building['trainable']>[number];
  current?: QueueItem;
};

const number = numberFormat();
const axes = ['x', 'y', 'z'] as const;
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
  const { blocked, feedback, submit } = useSnapshotOrder(snapshot, tr('production.buildingOrderSubmitted'));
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
    void submit(() => window.ra3.orderBuilding({ matchId: snapshot.matchId, buildingId, action }));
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
      aria-label={tr('production.production', { name: gameName(building.name, building.typeId) })}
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
              title={!repairing && fullHealth ? tr('production.fullHealth') : undefined}
              onClick={() => order({ type: 'repair', enabled: !repairing })}
            >
              {repairing ? tr('production.stopRepairs') : tr('production.repair')}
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
              {tr('production.sell')}
            </button>
          )}
          {confirmSell && maintenance.canSell && (
            <div className="building-sale-confirm">
              <span>{tr('production.sellPrompt', { name: gameName(building.name, building.typeId) })}</span>
              <button className="production-button" type="button" autoFocus onClick={cancelSale}>
                {tr('common.cancel')}
              </button>
              <button
                className="production-button"
                data-tone="warn"
                type="button"
                disabled={blocked}
                onClick={() => order({ type: 'sell' })}
              >
                {tr('production.confirmSale')}
              </button>
            </div>
          )}
        </div>
      )}
      {canManage && building.trainable?.some(option => !option.structure) && (
        <DestinationForm
          label={tr('production.setRallyPoint')}
          disabled={blocked}
          onPoint={target => order({ type: 'rally', target })}
        />
      )}
      {(rows.size > 0 || building.production) && (
        <h3 id={`${id}-list`}>{canManage ? tr('common.produce') : tr('common.productionQueue')}</h3>
      )}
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
            const actionLabel = row.option?.structure ? tr('common.build') : tr('common.produce');
            return (
              <li className="production-line" key={typeId} data-tech-locked={disabledReason ? true : undefined}>
                <div className="production-name">
                  <ObjectPortrait typeId={typeId} showPlaceholder={!!row.option} />
                  <div className="production-name-text">
                    <strong>{row.name}</strong>
                    {row.option && (
                      <span className="production-note">
                        {number.format(row.option.cost)} {tr('common.credits')}
                      </span>
                    )}
                    {disabledReason && <span className="production-lock">{gameName(disabledReason)}</span>}
                  </div>
                </div>
                <div className="production-progress">
                  {progress != null && !readyToPlace && (
                    <div className="production-meter">
                      <progress value={progress} max={100} aria-label={tr('production.progress', { name: row.name })} />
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
                      {paused ? tr('production.resume') : tr('common.pause')}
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
                      {tr('production.cancelProduction')}
                    </button>
                  </div>
                )}
                <span className="production-count" data-empty={row.count === 0}>
                  {building.production ? (
                    <>
                      <span className="sr-only">{tr('production.queueSize')} </span>×{number.format(row.count)}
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
                      aria-label={`${readyToPlace ? tr('production.place') : actionLabel} ${row.name}`}
                      aria-expanded={readyToPlace ? placing : undefined}
                      disabled={blocked || !!disabledReason}
                      onClick={event => {
                        if (readyToPlace) {
                          placementTrigger.current = event.currentTarget;
                          setPlacementType(placing ? null : typeId);
                        } else {
                          order(
                            row.option?.structure ? { type: 'build', typeId } : { type: 'train', typeId, count: 1 },
                          );
                        }
                      }}
                    >
                      {readyToPlace ? tr('production.place') : actionLabel}
                    </button>
                    {!row.option.structure && (
                      <button
                        className="production-button"
                        type="button"
                        disabled={blocked || !!disabledReason}
                        aria-label={tr('production.queue5', { name: row.name })}
                        title={tr('production.queueFive')}
                        onClick={() => order({ type: 'train', typeId, count: 5 })}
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
                    <span className="production-note">{tr('production.cancelPrompt', { name: row.name })}</span>
                    <button
                      className="production-button"
                      data-tone="warn"
                      type="button"
                      autoFocus
                      disabled={blocked}
                      onClick={() => void order({ type: 'cancel', itemId })}
                    >
                      {tr('production.confirmCancellation')}
                    </button>
                    <button className="production-button" type="button" onClick={() => setConfirmCancel(null)}>
                      {tr('production.keep')}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        (!maintenance || building.production) && (
          <p className="production-note">
            {building.production ? tr('production.emptyQueue') : tr('production.productionStatusUnavailable')}
          </p>
        )
      )}
      {canManage || maintenance ? (
        <div className="production-feedback" role="status">
          {feedback}
        </div>
      ) : (
        building.production && (
          <p className="production-note production-read-only">{tr('production.controlsUnavailableForThisBuilding')}</p>
        )
      )}
    </div>
  );
}

function productionStatus(item: QueueItem | undefined, count: number): string {
  if (!item) return count > 0 ? tr('production.queued') : '';
  if (item.state === 'paused') return tr('common.paused');
  if (item.state === 'waiting_for_funds') return tr('production.waitingForFunds');
  if (item.state === 'ready_to_place') return tr('production.readyToPlace');
  return item.progress == null ? tr('production.inProduction') : '';
}

function productionRows(building: Building): Map<string, ProductionRow> {
  const rows = new Map<string, ProductionRow>();
  for (const option of building.trainable ?? []) {
    rows.set(option.typeId, { name: gameName(option.name, option.typeId), option, count: 0 });
  }
  for (const [index, item] of (building.production ?? []).entries()) {
    const row = rows.get(item.typeId) ?? { name: gameName(item.name ?? item.typeId, item.typeId), count: 0 };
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
      aria-label={tr('production.placeLabel', { name })}
      onSubmit={event => {
        event.preventDefault();
        if (disabled) return;
        const fields = new FormData(event.currentTarget);
        onPlace({ x: Number(fields.get('x')), y: Number(fields.get('y')), z: Number(fields.get('z')) });
      }}
    >
      <fieldset disabled={disabled}>
        <legend>{tr('production.placementCoordinates')}</legend>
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
            {tr('production.confirmPlacement')}
          </button>
          <button className="production-button" type="button" onClick={onClose}>
            {tr('common.cancel')}
          </button>
        </div>
      </fieldset>
    </form>
  );
}
