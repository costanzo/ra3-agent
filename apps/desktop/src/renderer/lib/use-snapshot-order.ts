import { useEffect, useState } from 'react';
import type { OrderResult, Snapshot } from '../../feed';

export function useSnapshotOrder<Reason extends string>(
  snapshot: Snapshot,
  errors: Readonly<Record<Reason | 'request_failed', string>>,
) {
  const [pending, setPending] = useState<number | 'sending' | null>(null);
  const [message, setMessage] = useState('');
  const awaitingUpdate = typeof pending === 'number' && snapshot.sequence < pending;
  const busy = pending === 'sending' || awaitingUpdate;
  const stale = snapshot.freshness === 'stale';
  const uncertain = errors.request_failed;

  useEffect(() => {
    if (!awaitingUpdate) return;
    const timer = window.setTimeout(() => {
      setPending(null);
      setMessage(uncertain);
    }, 4_000);
    return () => window.clearTimeout(timer);
  }, [awaitingUpdate, pending, uncertain]);

  async function submit(request: () => Promise<OrderResult<Reason>>): Promise<void> {
    if (busy || stale) return;
    setMessage('');
    setPending('sending');
    try {
      const result = await request();
      if (result.ok) {
        setPending(result.receipt.sequence);
        return;
      }
      setMessage(errors[result.reason] ?? uncertain);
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
