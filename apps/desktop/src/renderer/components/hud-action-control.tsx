import { tr } from '../../i18n';
import type { OrderResult, Snapshot } from '../../feed';
import { useSnapshotOrder } from '@/lib/use-snapshot-order';

export function HudActionControl({
  snapshot,
  request,
  label,
}: {
  snapshot: Snapshot;
  request: () => Promise<OrderResult>;
  label: string;
}) {
  const { blocked, feedback, submit } = useSnapshotOrder(snapshot, tr('field.orderSent'));
  return (
    <div className="hud-action">
      <button className="unit-action-button" type="button" disabled={blocked} onClick={() => void submit(request)}>
        {label}
      </button>
      <div className="hud-action-feedback" role="status">
        {feedback}
      </div>
    </div>
  );
}
