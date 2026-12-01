import React, { forwardRef, useRef } from 'react';
import {
  createBackdropDismissTracker,
  type BackdropDismissTracker
} from '@shared/desktop-ui-utils';

export interface ModalBackdropProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Called only when a primary click starts AND ends directly on the backdrop itself. */
  onDismiss?: () => void;
}

/**
 * Modal overlay container that ignores backdrop `click` events caused by dragging
 * text selections, sliders, or scrollbars across the modal boundary.
 */
export const ModalBackdrop = forwardRef<HTMLDivElement, ModalBackdropProps>(
  function ModalBackdrop(
    {
      className,
      onDismiss,
      onPointerDownCapture,
      onPointerUpCapture,
      onPointerCancelCapture,
      onClick,
      children,
      ...rest
    },
    ref
  ) {
    const trackerRef = useRef<BackdropDismissTracker | null>(null);
    if (!trackerRef.current) {
      trackerRef.current = createBackdropDismissTracker();
    }

    return (
      <div
        {...rest}
        ref={ref}
        className={className ? `dc-modal-backdrop ${className}` : 'dc-modal-backdrop'}
        onPointerDownCapture={(e) => {
          trackerRef.current!.onPointerDown({
            isSelfTarget: e.target === e.currentTarget,
            button: e.button,
            isPrimary: e.isPrimary
          });
          onPointerDownCapture?.(e);
        }}
        onPointerUpCapture={(e) => {
          trackerRef.current!.onPointerUp({
            isSelfTarget: e.target === e.currentTarget,
            button: e.button,
            isPrimary: e.isPrimary
          });
          onPointerUpCapture?.(e);
        }}
        onPointerCancelCapture={(e) => {
          trackerRef.current!.reset();
          onPointerCancelCapture?.(e);
        }}
        onClick={(e) => {
          const shouldDismiss = trackerRef.current!.shouldDismissOnClick({
            isSelfTarget: e.target === e.currentTarget
          });
          onClick?.(e);
          if (shouldDismiss && !e.defaultPrevented) {
            onDismiss?.();
          }
        }}
      >
        {children}
      </div>
    );
  }
);
