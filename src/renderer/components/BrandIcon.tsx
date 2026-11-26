import React from 'react';
import brandIconUrl from '../assets/brand-icon.png';

export interface BrandIconProps {
  /** Rendered square size in CSS pixels (default 32 for TopBar). */
  size?: number;
  /** Visual prominence preset: compact TopBar badge vs larger Splash icon. */
  variant?: 'topbar' | 'splash';
  className?: string;
  style?: React.CSSProperties;
}

export const BrandIcon: React.FC<BrandIconProps> = ({
  size = 32,
  variant = 'topbar',
  className,
  style
}) => {
  // Exact Apple macOS squircle proportion: 186 / 824 ≈ 22.57%
  const borderRadius = Number((size * (186 / 824)).toFixed(2));

  const boxShadow =
    variant === 'splash'
      ? '0 10px 28px rgba(0, 0, 0, 0.32), 0 0 0 1px rgba(15, 23, 42, 0.08)'
      : '0 2px 8px rgba(0, 0, 0, 0.22), 0 0 0 1px rgba(15, 23, 42, 0.1)';

  return (
    <span
      role="img"
      aria-label="幕剪 · SureMe"
      className={className}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: size,
        height: size,
        borderRadius,
        overflow: 'hidden',
        flexShrink: 0,
        boxShadow,
        ...style
      }}
    >
      <img
        src={brandIconUrl}
        alt="幕剪 · SureMe"
        width={size}
        height={size}
        draggable={false}
        style={{
          display: 'block',
          width: '100%',
          height: '100%',
          objectFit: 'cover'
        }}
      />
    </span>
  );
};
