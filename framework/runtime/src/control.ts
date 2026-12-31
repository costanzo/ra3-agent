import type { components } from '../../../contracts/generated/openapi';

type Request = components['schemas']['ControlRequest'];
type Lease = components['schemas']['ControlLease'];
type Failure = components['schemas']['ControlFailure'] | { reason: 'request_failed' };
export type ControlError = Failure['reason'];
type Reply = { ok: true; lease: Lease } | ({ ok: false } & Failure);

// Renew only on live observations (including SSE heartbeats). If the host stalls the
// Bridge will independently free the slot five seconds after the last renewal.
export class MatchControl {
  private lease?: Lease;
  private revision = 0;
  private claiming = false;
  private renewAt = 0;
  private releasing?: Promise<Reply>;

  constructor(
    private readonly request: (body: Request) => Promise<Reply>,
    private readonly lost: (reason: ControlError) => void,
  ) {}

  token(matchId: string) {
    return this.lease?.matchId === matchId ? this.lease.leaseId : undefined;
  }

  async acquire(matchId: string, confirm?: () => Promise<boolean>): Promise<ControlError | undefined> {
    if (this.token(matchId)) return;
    if (this.claiming) return 'control_busy';
    this.claiming = true;
    const revision = this.revision;
    try {
      if (this.releasing) await this.releasing;
      if (revision !== this.revision) return 'control_lost';
      let result = await this.request({ action: 'acquire', matchId });
      if (
        !result.ok &&
        result.reason === 'control_busy' &&
        confirm &&
        revision === this.revision &&
        (await confirm())
      ) {
        if (revision !== this.revision) return 'control_lost';
        result = await this.request({ action: 'take_over', matchId, conflictId: result.conflictId });
      }
      if (!result.ok) return result.reason;
      if (revision !== this.revision) {
        await this.request({ action: 'release', ...result.lease });
        return 'control_lost';
      }
      this.lease = result.lease;
      this.renewAt = performance.now() + 1000;
    } finally {
      this.claiming = false;
    }
  }

  observe(matchId: string | null) {
    const lease = this.lease;
    if (!lease) return;
    if (lease.matchId !== matchId) {
      this.release();
      return;
    }
    if (performance.now() < this.renewAt) return;
    this.renewAt = Infinity;
    void this.request({ action: 'renew', ...lease }).then(result => {
      if (this.lease !== lease) return;
      if (result.ok) this.renewAt = performance.now() + 1000;
      else if (result.reason === 'match_changed') this.release();
      else this.reject(lease.leaseId, result.reason);
    });
  }

  reject(token: string, reason: ControlError) {
    if (this.lease?.leaseId !== token) return;
    this.release();
    this.lost(reason);
  }

  release() {
    this.revision++;
    const lease = this.lease;
    this.lease = undefined;
    if (lease) this.releasing = this.request({ action: 'release', ...lease });
    return this.releasing;
  }
}
