import { useEffect, useState } from 'react';
export { computeCanvasBackingSize } from '@shared/desktop-ui-utils';

function readDpr(): number {
  if (typeof window === 'undefined') return 1;
  const raw = window.devicePixelRatio;
  return Number.isFinite(raw) && raw > 0 ? raw : 1;
}

/**
 * Tracks `window.devicePixelRatio` across monitor drags (e.g. 1x external monitor
 * <-> 2x Retina / 150% Windows monitor) using recursive `matchMedia(resolution)` (DESK-009).
 */
export function useDevicePixelRatio(): number {
  const [dpr, setDpr] = useState<number>(() => readDpr());

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let activeMq: MediaQueryList | null = null;
    let activeHandler: (() => void) | null = null;

    const detach = () => {
      if (activeMq && activeHandler) {
        activeMq.removeEventListener('change', activeHandler);
      }
      activeMq = null;
      activeHandler = null;
    };

    const watchCurrent = () => {
      detach();
      const cur = readDpr();
      setDpr((prev) => (prev === cur ? prev : cur));
      if (!window.matchMedia) return;
      const mq = window.matchMedia(`(resolution: ${cur}dppx)`);
      const onChange = () => watchCurrent();
      mq.addEventListener('change', onChange);
      activeMq = mq;
      activeHandler = onChange;
    };

    watchCurrent();
    const onResize = () => {
      const cur = readDpr();
      setDpr((prev) => (prev === cur ? prev : cur));
    };
    window.addEventListener('resize', onResize);
    return () => {
      detach();
      window.removeEventListener('resize', onResize);
    };
  }, []);

  return dpr;
}
