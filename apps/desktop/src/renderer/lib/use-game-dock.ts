import { useEffect, useState, type CSSProperties } from 'react';
import type { DockState } from '../../feed';

const preference = 'desktop-game-dock';

export function useGameDock(matchId: string | null) {
  const [enabled, setEnabled] = useState(() => localStorage.getItem(preference) === 'true');
  const [state, setState] = useState<DockState>({});
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!matchId || !enabled || !window.ra3?.onGameDockChanged) return;
    setState({});
    const unsubscribe = window.ra3.onGameDockChanged(setState);
    window.ra3.gameDock('enter');
    return () => {
      unsubscribe();
      window.ra3.gameDock('leave');
      setState({});
    };
  }, [enabled, matchId, attempt]);
  const size = matchId && enabled && 'width' in state ? state : undefined;
  return {
    enabled,
    size,
    available: !!matchId,
    error: 'error' in state ? state.error : undefined,
    clearError: () => setState({}),
    style: size
      ? ({ '--game-width': size.width + 'px', '--game-height': size.height + 'px' } as CSSProperties)
      : undefined,
    toggle(value: boolean) {
      localStorage.setItem(preference, String(value));
      if (value && enabled) retry(v => v + 1);
      setEnabled(value);
    },
  };
}
export type GameDockControls = ReturnType<typeof useGameDock>;
