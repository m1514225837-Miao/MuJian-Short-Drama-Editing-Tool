import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export interface VirtualListOptions {
  itemCount: number;
  estimateItemHeight: number;
  overscan?: number;
  /** Threshold below which all items render natively with zero spacer overhead. */
  threshold?: number;
}

export interface VirtualListResult {
  containerRef: React.RefCallback<HTMLDivElement>;
  startIndex: number;
  endIndex: number;
  topSpacerPx: number;
  bottomSpacerPx: number;
  isVirtualized: boolean;
}

/**
 * Lightweight zero-dependency vertical windowing hook for large lists
 * (20k dialogues, 1k subtitle cues, 300 stitch combinations - BUG-049).
 * Uses a callback ref so conditionally mounted tabs/panels always bind scroll & ResizeObserver.
 */
export function useVirtualList({
  itemCount,
  estimateItemHeight,
  overscan = 6,
  threshold = 80
}: VirtualListOptions): VirtualListResult {
  const [containerEl, setContainerEl] = useState<HTMLDivElement | null>(null);
  const containerRef = useCallback((node: HTMLDivElement | null) => {
    setContainerEl(node);
  }, []);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(600);
  const lastSyncedTopRef = useRef(0);

  const isVirtualized = itemCount > threshold;

  // Clamp scrollTop cleanly whenever itemCount shrinks (e.g. search filtering) so list never blanks (BUG-049)
  useEffect(() => {
    const rowH = Math.max(20, estimateItemHeight);
    const maxLogicalTop = Math.max(0, itemCount * rowH - Math.max(200, viewportHeight));
    if (lastSyncedTopRef.current > maxLogicalTop) {
      const nextTop = containerEl ? Math.min(containerEl.scrollTop, maxLogicalTop) : maxLogicalTop;
      lastSyncedTopRef.current = nextTop;
      setScrollTop(nextTop);
    }
  }, [itemCount, estimateItemHeight, viewportHeight, containerEl]);

  useEffect(() => {
    if (!isVirtualized || !containerEl) return;
    const el = containerEl;

    const syncHeight = () => {
      const h = el.clientHeight || 600;
      setViewportHeight((prev) => (Math.abs(prev - h) >= 8 ? h : prev));
    };

    const stepPx = Math.max(24, Math.floor(estimateItemHeight * 0.5));
    const onScroll = () => {
      const st = el.scrollTop;
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      if (
        Math.abs(st - lastSyncedTopRef.current) >= stepPx ||
        st <= 2 ||
        st >= Math.max(0, maxScroll - 2)
      ) {
        lastSyncedTopRef.current = st;
        setScrollTop(st);
      }
    };

    syncHeight();
    lastSyncedTopRef.current = el.scrollTop;
    setScrollTop(el.scrollTop);
    el.addEventListener('scroll', onScroll, { passive: true });

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(syncHeight);
      ro.observe(el);
      return () => {
        el.removeEventListener('scroll', onScroll);
        ro.disconnect();
      };
    }
    window.addEventListener('resize', syncHeight);
    return () => {
      el.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', syncHeight);
    };
  }, [isVirtualized, estimateItemHeight, containerEl]);

  return useMemo(() => {
    if (!isVirtualized || itemCount <= 0) {
      return {
        containerRef,
        startIndex: 0,
        endIndex: itemCount,
        topSpacerPx: 0,
        bottomSpacerPx: 0,
        isVirtualized: false
      };
    }
    const rowH = Math.max(20, estimateItemHeight);
    const visibleRows = Math.ceil(Math.max(200, viewportHeight) / rowH);
    const maxStart = Math.max(0, itemCount - visibleRows);
    const rawStart = Math.max(0, Math.min(maxStart, Math.floor(scrollTop / rowH)));
    const startIndex = Math.max(0, Math.min(itemCount, rawStart - overscan));
    const endIndex = Math.max(startIndex, Math.min(itemCount, rawStart + visibleRows + overscan));
    const topSpacerPx = startIndex * rowH;
    const bottomSpacerPx = Math.max(0, (itemCount - endIndex) * rowH);
    return {
      containerRef,
      startIndex,
      endIndex,
      topSpacerPx,
      bottomSpacerPx,
      isVirtualized: true
    };
  }, [containerRef, isVirtualized, itemCount, estimateItemHeight, scrollTop, viewportHeight, overscan]);
}

export interface VirtualGridOptions {
  itemCount: number;
  minCardWidth: number;
  gap: number;
  /** Fixed row height or dynamic height function of computed column width (for aspect-ratio cards). */
  estimateRowHeight: number | ((colWidth: number) => number);
  overscanRows?: number;
  threshold?: number;
  /** Horizontal padding subtracted from scroll container width (default 28 = 14px * 2). */
  horizontalPadding?: number;
}

export interface VirtualGridResult {
  containerRef: React.RefCallback<HTMLDivElement>;
  columnCount: number;
  startIndex: number;
  endIndex: number;
  topSpacerPx: number;
  bottomSpacerPx: number;
  isVirtualized: boolean;
}

/**
 * Lightweight responsive grid virtualizer matching CSS `repeat(auto-fill, minmax(minCardWidth, 1fr))`
 * for 5,000+ card libraries (BUG-049).
 */
export function useVirtualGrid({
  itemCount,
  minCardWidth,
  gap,
  estimateRowHeight,
  overscanRows = 3,
  threshold = 80,
  horizontalPadding = 28
}: VirtualGridOptions): VirtualGridResult {
  const [containerEl, setContainerEl] = useState<HTMLDivElement | null>(null);
  const containerRef = useCallback((node: HTMLDivElement | null) => {
    setContainerEl(node);
  }, []);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportSize, setViewportSize] = useState({ w: 900, h: 680 });
  const lastSyncedTopRef = useRef(0);

  const isVirtualized = itemCount > threshold;

  const innerW = Math.max(minCardWidth, viewportSize.w - horizontalPadding);
  const columnCount = Math.max(1, Math.floor((innerW + gap) / (minCardWidth + gap)));
  const actualColWidth = Math.max(minCardWidth, (innerW - gap * (columnCount - 1)) / columnCount);
  const resolvedRowHeight =
    typeof estimateRowHeight === 'function'
      ? Math.max(60, estimateRowHeight(actualColWidth))
      : Math.max(60, estimateRowHeight);

  // Clamp scrollTop cleanly whenever itemCount shrinks (e.g. search/tag filtering) so grid never blanks (BUG-049)
  useEffect(() => {
    const totalRows = Math.ceil(Math.max(0, itemCount) / Math.max(1, columnCount));
    const rowStride = Math.max(60, resolvedRowHeight + gap);
    const maxLogicalTop = Math.max(0, totalRows * rowStride - Math.max(240, viewportSize.h));
    if (lastSyncedTopRef.current > maxLogicalTop) {
      const nextTop = containerEl ? Math.min(containerEl.scrollTop, maxLogicalTop) : maxLogicalTop;
      lastSyncedTopRef.current = nextTop;
      setScrollTop(nextTop);
    }
  }, [itemCount, columnCount, resolvedRowHeight, gap, viewportSize.h, containerEl]);

  useEffect(() => {
    if (!isVirtualized || !containerEl) return;
    const el = containerEl;

    const syncSize = () => {
      const w = el.clientWidth || 900;
      const h = el.clientHeight || 680;
      setViewportSize((prev) =>
        Math.abs(prev.w - w) >= 8 || Math.abs(prev.h - h) >= 8 ? { w, h } : prev
      );
    };

    const stepPx = Math.max(40, Math.floor(resolvedRowHeight * 0.4));
    const onScroll = () => {
      const st = el.scrollTop;
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      if (
        Math.abs(st - lastSyncedTopRef.current) >= stepPx ||
        st <= 2 ||
        st >= Math.max(0, maxScroll - 2)
      ) {
        lastSyncedTopRef.current = st;
        setScrollTop(st);
      }
    };

    syncSize();
    lastSyncedTopRef.current = el.scrollTop;
    setScrollTop(el.scrollTop);
    el.addEventListener('scroll', onScroll, { passive: true });

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(syncSize);
      ro.observe(el);
      return () => {
        el.removeEventListener('scroll', onScroll);
        ro.disconnect();
      };
    }
    window.addEventListener('resize', syncSize);
    return () => {
      el.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', syncSize);
    };
  }, [isVirtualized, resolvedRowHeight, containerEl]);

  return useMemo(() => {
    if (!isVirtualized || itemCount <= 0) {
      return {
        containerRef,
        columnCount,
        startIndex: 0,
        endIndex: itemCount,
        topSpacerPx: 0,
        bottomSpacerPx: 0,
        isVirtualized: false
      };
    }
    const totalRows = Math.ceil(itemCount / columnCount);
    const rowStride = Math.max(60, resolvedRowHeight + gap);
    const visibleRows = Math.ceil(Math.max(240, viewportSize.h) / rowStride);
    const maxStartRow = Math.max(0, totalRows - visibleRows);
    const rawStartRow = Math.max(0, Math.min(maxStartRow, Math.floor(scrollTop / rowStride)));
    const startRow = Math.max(0, Math.min(totalRows, rawStartRow - overscanRows));
    const endRow = Math.max(startRow, Math.min(totalRows, rawStartRow + visibleRows + overscanRows));
    const startIndex = Math.min(itemCount, startRow * columnCount);
    const endIndex = Math.min(itemCount, endRow * columnCount);
    const topSpacerPx = startRow * rowStride;
    const bottomSpacerPx = Math.max(0, (totalRows - endRow) * rowStride);
    return {
      containerRef,
      columnCount,
      startIndex,
      endIndex,
      topSpacerPx,
      bottomSpacerPx,
      isVirtualized: true
    };
  }, [
    containerRef,
    isVirtualized,
    itemCount,
    columnCount,
    gap,
    resolvedRowHeight,
    overscanRows,
    scrollTop,
    viewportSize.h
  ]);
}
