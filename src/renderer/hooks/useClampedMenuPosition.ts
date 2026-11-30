import { useLayoutEffect, useRef, useState } from 'react';
import { clampMenuToViewport, type ClampedMenuPoint } from '@shared/desktop-ui-utils';

export { clampMenuToViewport, type ClampedMenuPoint };

/**
 * Measures the rendered context menu DOM element after mount/update and clamps
 * its `position: fixed` coordinates strictly inside the current viewport (DESK-010).
 */
export function useClampedMenuPosition<T extends HTMLElement = HTMLDivElement>(
  anchor: { x: number; y: number } | null,
  options?: { estWidth?: number; estHeight?: number; margin?: number }
) {
  const ref = useRef<T | null>(null);
  const estWidth = options?.estWidth ?? 210;
  const estHeight = options?.estHeight ?? 260;
  const margin = options?.margin ?? 8;

  const anchorX = anchor?.x ?? 0;
  const anchorY = anchor?.y ?? 0;
  const active = Boolean(anchor);

  const [pos, setPos] = useState<ClampedMenuPoint>(() => {
    const vpW = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vpH = typeof window !== 'undefined' ? window.innerHeight : 800;
    return clampMenuToViewport(
      { x: anchorX, y: anchorY },
      { width: estWidth, height: estHeight },
      { width: vpW, height: vpH },
      margin
    );
  });

  useLayoutEffect(() => {
    if (!active || typeof window === 'undefined') return;
    const update = () => {
      const el = ref.current;
      const rect = el?.getBoundingClientRect();
      const width = rect && rect.width > 0 ? rect.width : estWidth;
      const height = rect && rect.height > 0 ? rect.height : estHeight;
      setPos(
        clampMenuToViewport(
          { x: anchorX, y: anchorY },
          { width, height },
          { width: window.innerWidth, height: window.innerHeight },
          margin
        )
      );
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [active, anchorX, anchorY, estWidth, estHeight, margin]);

  return { ref, ...pos };
}
