import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export function loadSplitNum(key: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(key);
    const val = raw ? Number(raw) : fallback;
    return Number.isFinite(val) && val > 0 ? val : fallback;
  } catch {
    return fallback;
  }
}

export function hasSavedSplitNum(key: string): boolean {
  try {
    const raw = localStorage.getItem(key);
    const val = raw ? Number(raw) : NaN;
    return Number.isFinite(val) && val > 0;
  } catch {
    return false;
  }
}

export function saveSplitNum(key: string, val: number): void {
  try {
    localStorage.setItem(key, String(Math.round(val)));
  } catch {
    // ignore storage errors
  }
}

export function clearSplitNum(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore storage errors
  }
}

/**
 * Callback-ref ResizeObserver hook that tracks an element's inner content size
 * (excluding padding and border) and handles conditional mounting and React 18
 * StrictMode double-effect invocation reliably.
 */
export function useElementSize<T extends HTMLElement>(): [
  (node: T | null) => void,
  { width: number; height: number }
] {
  const [node, setNode] = useState<T | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });

  useIsomorphicLayoutEffect(() => {
    if (!node) {
      setSize((prev) => (prev.width === 0 && prev.height === 0 ? prev : { width: 0, height: 0 }));
      return;
    }

    const updateSize = (w: number, h: number) => {
      const safeW = Math.max(0, w);
      const safeH = Math.max(0, h);
      setSize((prev) =>
        Math.abs(prev.width - safeW) < 0.5 && Math.abs(prev.height - safeH) < 0.5
          ? prev
          : { width: safeW, height: safeH }
      );
    };

    const readNow = () => {
      const style = window.getComputedStyle(node);
      const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      const padY = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
      updateSize(node.clientWidth - padX, node.clientHeight - padY);
    };

    readNow();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;
        updateSize(entry.contentRect.width, entry.contentRect.height);
      });
      ro.observe(node);
    }

    window.addEventListener('resize', readNow);

    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', readNow);
    };
  }, [node]);

  return [setNode, size];
}

interface AxisDragCallbacks {
  onDragStart?: () => void;
  onDragTotal?: (totalDelta: number) => void;
  onDragDelta?: (delta: number) => void;
  onDragEnd?: () => void;
}

function useAxisPointerDrag(axis: 'x' | 'y', callbacks: AxisDragCallbacks) {
  const [dragging, setDragging] = useState(false);
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;

  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!dragging) return;
    const cursor = axis === 'x' ? 'col-resize' : 'row-resize';
    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = cursor;
    document.body.style.userSelect = 'none';
    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
    };
  }, [dragging, axis]);

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      cleanupRef.current?.();

      const target = e.currentTarget;
      const pointerId = e.pointerId;
      const startPos = axis === 'x' ? e.clientX : e.clientY;
      let lastPos = startPos;
      let finished = false;

      try {
        target.setPointerCapture(pointerId);
      } catch {
        // ignore if unsupported
      }

      callbacksRef.current.onDragStart?.();
      setDragging(true);

      const onMove = (ev: PointerEvent) => {
        if (finished) return;
        const pos = axis === 'x' ? ev.clientX : ev.clientY;
        const total = pos - startPos;
        const delta = pos - lastPos;
        lastPos = pos;
        callbacksRef.current.onDragTotal?.(total);
        if (delta !== 0) callbacksRef.current.onDragDelta?.(delta);
      };

      const finish = () => {
        if (finished) return;
        finished = true;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        window.removeEventListener('blur', finish);
        cleanupRef.current = null;
        try {
          if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
        } catch {
          // ignore
        }
        setDragging(false);
        callbacksRef.current.onDragEnd?.();
      };

      cleanupRef.current = () => {
        finished = true;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        window.removeEventListener('blur', finish);
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
      window.addEventListener('blur', finish);
    },
    [axis]
  );

  return { dragging, onPointerDown };
}

export interface VerticalSplitHandleProps {
  onDragStart?: () => void;
  onDragTotal?: (totalDeltaX: number) => void;
  onDragDelta?: (deltaX: number) => void;
  onDragEnd?: () => void;
  onReset: () => void;
  title?: string;
}

export const VerticalSplitHandle: React.FC<VerticalSplitHandleProps> = ({
  onDragStart,
  onDragTotal,
  onDragDelta,
  onDragEnd,
  onReset,
  title = '拖拽调整栏宽，双击恢复默认'
}) => {
  const [hover, setHover] = useState(false);
  const { dragging, onPointerDown } = useAxisPointerDrag('x', {
    onDragStart,
    onDragTotal,
    onDragDelta,
    onDragEnd
  });

  const active = dragging || hover;

  return (
    <>
      <div
        role="separator"
        aria-orientation="vertical"
        onPointerDown={onPointerDown}
        onDoubleClick={onReset}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        title={title}
        style={{
          width: 8,
          flexShrink: 0,
          cursor: 'col-resize',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'transparent',
          position: 'relative',
          zIndex: 8,
          touchAction: 'none'
        }}
      >
        {/* Expanded invisible 12px grab hit target */}
        <div
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: -2,
            right: -2,
            cursor: 'col-resize'
          }}
        />
        {/* Continuous full-height module boundary line */}
        <div
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            width: active ? 2 : 1,
            background: active
              ? 'color-mix(in srgb, var(--accent) 75%, transparent)'
              : 'var(--border)',
            transition: 'background 0.12s ease, width 0.12s ease',
            pointerEvents: 'none'
          }}
        />
        {/* Always-discoverable centered grip pill */}
        <div
          style={{
            width: active ? 4 : 3,
            height: active ? 44 : 28,
            borderRadius: 999,
            background: active ? 'var(--accent)' : 'var(--text-tertiary)',
            opacity: active ? 1 : 0.42,
            transition: 'all 0.12s ease',
            position: 'relative',
            zIndex: 1,
            pointerEvents: 'none'
          }}
        />
      </div>

      {dragging && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            cursor: 'col-resize',
            background: 'transparent'
          }}
        />
      )}
    </>
  );
};

export interface HorizontalSplitHandleProps {
  onDragStart?: () => void;
  onDragTotal?: (totalDeltaY: number) => void;
  onDragDelta?: (deltaY: number) => void;
  onDragEnd?: () => void;
  onReset: () => void;
  title?: string;
}

export const HorizontalSplitHandle: React.FC<HorizontalSplitHandleProps> = ({
  onDragStart,
  onDragTotal,
  onDragDelta,
  onDragEnd,
  onReset,
  title = '拖拽调整上下高度，双击恢复默认'
}) => {
  const [hover, setHover] = useState(false);
  const { dragging, onPointerDown } = useAxisPointerDrag('y', {
    onDragStart,
    onDragTotal,
    onDragDelta,
    onDragEnd
  });

  const active = dragging || hover;

  return (
    <>
      <div
        role="separator"
        aria-orientation="horizontal"
        onPointerDown={onPointerDown}
        onDoubleClick={onReset}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        title={title}
        style={{
          height: 8,
          flexShrink: 0,
          cursor: 'row-resize',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'transparent',
          position: 'relative',
          zIndex: 8,
          touchAction: 'none'
        }}
      >
        {/* Expanded invisible 12px grab hit target */}
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: -2,
            bottom: -2,
            cursor: 'row-resize'
          }}
        />
        {/* Continuous full-width module boundary line */}
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            height: active ? 2 : 1,
            background: active
              ? 'color-mix(in srgb, var(--accent) 75%, transparent)'
              : 'var(--border)',
            transition: 'background 0.12s ease, height 0.12s ease',
            pointerEvents: 'none'
          }}
        />
        {/* Always-discoverable centered grip pill */}
        <div
          style={{
            height: active ? 4 : 3,
            width: active ? 44 : 28,
            borderRadius: 999,
            background: active ? 'var(--accent)' : 'var(--text-tertiary)',
            opacity: active ? 1 : 0.42,
            transition: 'all 0.12s ease',
            position: 'relative',
            zIndex: 1,
            pointerEvents: 'none'
          }}
        />
      </div>

      {dragging && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            cursor: 'row-resize',
            background: 'transparent'
          }}
        />
      )}
    </>
  );
};

export interface StageEdgeHandleProps {
  side: 'left' | 'right';
  tone?: 'dark' | 'surface';
  onDragStart?: () => void;
  onDragTotal?: (totalDeltaX: number) => void;
  onDragEnd?: () => void;
  onDoubleClick?: () => void;
  title?: string;
}

/**
 * Direct edge drag handle mounted along the inner left/right edge of the video stage box
 * so users can drag the video frame borders directly to shrink/expand the playback pane
 * (bounded strictly by the video's rendered width).
 */
export const StageEdgeHandle: React.FC<StageEdgeHandleProps> = ({
  side,
  tone = 'dark',
  onDragStart,
  onDragTotal,
  onDragEnd,
  onDoubleClick,
  title = '左右拖拽调节视频区宽度（最小不小于视频宽度），双击紧贴视频'
}) => {
  const [hover, setHover] = useState(false);
  const { dragging, onPointerDown } = useAxisPointerDrag('x', {
    onDragStart,
    onDragTotal,
    onDragEnd
  });

  const active = dragging || hover;
  const idleColor = tone === 'dark' ? 'rgba(255, 255, 255, 0.36)' : 'var(--text-tertiary)';

  return (
    <>
      <div
        role="separator"
        aria-orientation="vertical"
        onPointerDown={onPointerDown}
        onDoubleClick={onDoubleClick}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        title={title}
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          [side]: 0,
          width: 14,
          cursor: 'col-resize',
          display: 'flex',
          alignItems: 'center',
          justifyContent: side === 'left' ? 'flex-start' : 'flex-end',
          paddingLeft: side === 'left' ? 3 : 0,
          paddingRight: side === 'right' ? 3 : 0,
          zIndex: 15,
          touchAction: 'none',
          background: active
            ? side === 'left'
              ? 'linear-gradient(90deg, color-mix(in srgb, var(--accent) 26%, transparent), transparent)'
              : 'linear-gradient(270deg, color-mix(in srgb, var(--accent) 26%, transparent), transparent)'
            : 'transparent',
          transition: 'background 0.14s ease'
        }}
      >
        <div
          style={{
            width: active ? 4 : 3,
            height: active ? 52 : 34,
            borderRadius: 999,
            background: active ? 'var(--accent)' : idleColor,
            opacity: active ? 1 : tone === 'dark' ? 1 : 0.45,
            boxShadow: active ? '0 0 8px color-mix(in srgb, var(--accent) 60%, transparent)' : 'none',
            transition: 'all 0.14s ease',
            pointerEvents: 'none'
          }}
        />
      </div>

      {dragging && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            cursor: 'col-resize',
            background: 'transparent'
          }}
        />
      )}
    </>
  );
};
