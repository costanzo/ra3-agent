import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

type Drag = { pointerId: number; start: number; height: number; moved: boolean };

export function useAdvisorDrawer(enabled: boolean) {
  const panel = useRef<HTMLElement>(null);
  const grip = useRef<HTMLButtonElement>(null);
  const drag = useRef<Drag | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const isOpen = enabled && (expanded || dragging);

  function settle(open: boolean) {
    drag.current = null;
    panel.current?.style.removeProperty('height');
    setDragging(false);
    setExpanded(open);
  }

  useLayoutEffect(() => {
    if (!enabled) settle(false);
  }, [enabled]);

  // A group action or the collapsed preview can disappear from the tab order on open.
  useLayoutEffect(() => {
    if (!enabled) return;
    const active = document.activeElement;
    if ((isOpen && !panel.current?.contains(active)) || active?.closest('[hidden]'))
      grip.current?.focus({ preventScroll: true });
  }, [isOpen, enabled]);

  function finish(e: PointerEvent<HTMLButtonElement>) {
    const start = drag.current;
    if (!start || start.pointerId !== e.pointerId) return;
    const delta = start.start - e.clientY;
    if (e.type !== 'pointerup') settle(expanded);
    else if (!start.moved) settle(!expanded);
    else settle(Math.abs(delta) > 44 ? delta > 0 : expanded);
  }

  return {
    panel,
    isOpen,
    dragging,
    open: () => settle(true),
    close: () => settle(false),
    toggle: () => settle(!expanded),
    handleProps: {
      ref: grip,
      onPointerDown(e: PointerEvent<HTMLButtonElement>) {
        if (!e.isPrimary || e.button !== 0 || !panel.current) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { pointerId: e.pointerId, start: e.clientY, height: panel.current.offsetHeight, moved: false };
      },
      onPointerMove(e: PointerEvent<HTMLButtonElement>) {
        const start = drag.current;
        if (!start || start.pointerId !== e.pointerId || !panel.current) return;
        const delta = start.start - e.clientY;
        if (!start.moved && Math.abs(delta) < 4) return;
        start.moved = true;
        if (!dragging) {
          if (!expanded && delta <= 0) return;
          setDragging(true);
        }
        // Only the panel follows the pointer. Avoid re-rendering the map and log on every move.
        panel.current.style.height = Math.max(0, start.height + delta) + 'px';
      },
      onPointerUp: finish,
      onPointerCancel: finish,
      onLostPointerCapture: finish,
      onClick(e: React.MouseEvent) {
        if (!e.detail) settle(!expanded); // Keyboard and assistive activation have no pointerup.
      },
      onKeyDown(e: KeyboardEvent) {
        if (e.key === 'ArrowUp' || e.key === 'End') settle(true);
        else if (e.key === 'ArrowDown' || e.key === 'Home') settle(false);
        else return;
        e.preventDefault();
      },
    },
  };
}
