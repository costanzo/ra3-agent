import { globalShortcut, screen } from 'electron';
import type { NativeMoveResult, ScreenMoveRequest } from '../feed';
import type { BridgeClient } from './bridge-client';

type Point = ScreenMoveRequest['screenMove']['unit'];

export class NativeMovePicker {
  private pending?: { matchId: string; cancel: () => void };
  private sending = false;

  constructor(private readonly client: BridgeClient) {}

  cancel(matchId?: string): void {
    if (matchId === undefined || this.pending?.matchId === matchId) this.pending?.cancel();
  }

  pick(matchId: string): Promise<NativeMoveResult> {
    if (!this.canMove(matchId)) return Promise.resolve({ ok: false, reason: 'not_ready' });
    if (this.pending || this.sending) return Promise.resolve({ ok: false, reason: 'input_busy' });

    return new Promise(resolve => {
      const shortcuts: string[] = [];
      let source: Point | undefined;
      let acceptingPoints = true;
      const detach = () => {
        acceptingPoints = false;
        clearTimeout(timer);
        shortcuts.forEach(shortcut => globalShortcut.unregister(shortcut));
        this.pending = undefined;
      };
      const finish = (result: NativeMoveResult) => {
        detach();
        resolve(result);
      };
      const timer = setTimeout(() => finish({ ok: false, reason: 'timed_out' }), 30_000);
      this.pending = { matchId, cancel: () => finish({ ok: false, reason: 'cancelled' }) };

      const register = (key: string, callback: () => void) => {
        if (!globalShortcut.register(key, callback)) return false;
        shortcuts.push(key);
        return true;
      };

      try {
        const unitKey = register('F8', () => {
          if (!acceptingPoints) return;
          if (!this.canMove(matchId)) {
            finish({ ok: false, reason: 'not_ready' });
            return;
          }
          source = cursorPoint();
        });
        const targetKey = unitKey && register('F9', () => {
          if (!acceptingPoints || !source) return;
          if (!this.canMove(matchId)) {
            finish({ ok: false, reason: 'not_ready' });
            return;
          }
          const target = cursorPoint();
          if (source.x === target.x && source.y === target.y) {
            finish({ ok: false, reason: 'invalid_point' });
            return;
          }
          detach();
          this.sending = true;
          void this.client.moveOnScreen({ matchId, screenMove: { unit: source, target } })
            .then(resolve, () => resolve({ ok: false, reason: 'request_failed' }))
            .finally(() => { this.sending = false; });
        });
        if (!targetKey) finish({ ok: false, reason: 'shortcut_unavailable' });
      } catch {
        finish({ ok: false, reason: 'shortcut_unavailable' });
      }
    });
  }

  private canMove(matchId: string): boolean {
    const feed = this.client.feed;
    return process.platform === 'win32'
      && feed.connection === 'connected'
      && feed.status.source === 'native'
      && feed.status.buildSupport === 'supported'
      && feed.status.gamePhase === 'in_match'
      && feed.snapshot?.freshness === 'fresh'
      && feed.snapshot.matchId === matchId;
  }
}

function cursorPoint(): Point {
  return screen.dipToScreenPoint(screen.getCursorScreenPoint());
}
