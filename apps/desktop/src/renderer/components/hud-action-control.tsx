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
  const { blocked, feedback, submit } = useSnapshotOrder(snapshot, '指令已发送。');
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
