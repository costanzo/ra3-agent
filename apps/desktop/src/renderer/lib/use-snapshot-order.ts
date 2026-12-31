import { translatedLabels, tr } from '../../i18n';
import { useEffect, useState } from 'react';
import type { OrderReason, OrderResult, Snapshot } from '../../feed';

export const orderErrors: Record<OrderReason, string> = translatedLabels({
  control_lost: 'common.controlExpiredTakeControlAgain',
  input_busy: 'errors.anotherOrderIsInProgressTry',
  invalid_host: 'errors.connectionFailedPrepareTheMatchAgain',
  invalid_request: 'errors.invalidOrderCheckForRa3Agent',
  invalid_point: 'errors.invalidOrUnreachableDestination',
  unsupported_source: 'errors.unsupportedInThisMode',
  match_changed: 'errors.matchChangedOrderCanceled',
  snapshot_unavailable: 'errors.waitForAFreshSnapshotBefore',
  unit_unavailable: 'errors.unitNoLongerAvailable',
  unit_contained: 'errors.exitTheTransportOrBuildingTo',
  not_contained: 'errors.unitAlreadyLeftTheBuildingOr',
  mode_unavailable: 'errors.noAlternativeModeForThisUnit',
  target_unavailable: 'errors.targetUnavailable',
  input_unavailable: 'errors.cannotReadTheMatchOrUnit',
  building_unavailable: 'errors.buildingOrTransportUnavailable',
  queue_changed: 'errors.queueChangedCheckTheCurrentItem',
  queue_full: 'errors.productionQueueFull',
  tech_locked: 'errors.checkTheTechRequirementsForThis',
  protocol_unavailable: 'errors.protocolUnavailable',
  command_unavailable: 'errors.gameCommandsUnavailableIfYouJust',
  command_unsupported_match: 'errors.ordersRequireSteam112Single',
  command_rejected: 'errors.orderRejectedCheckCurrentGameState',
  command_unconfirmed: 'errors.noGameConfirmationCheckTheGame',
  request_failed: 'errors.orderUnconfirmedCheckTheGameBefore',
});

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
    feedback: stale ? tr('errors.snapshotExpiredActionsUnavailable') : busy ? tr('errors.confirming') : message,
    submit,
  };
}
