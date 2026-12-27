import React from 'react';
import { BRAND } from '../core/branding';

interface BrandIconProps {
  /** Pixel width and height (square 1:1 aspect ratio is always preserved). */
  size?: number;
  className?: string;
  /** Keep rounded corners enabled by default so the DeliverPin box has soft, modern edges. */
  rounded?: boolean;
  /** Subtle border and elevation for dark navy splash surfaces so the rounded box shape reads cleanly. */
  elevated?: boolean;
  /** Accessible alt text. Leave empty when paired directly with the DeliverPin wordmark. */
  alt?: string;
}

/**
 * Official DeliverPin brand symbol rendered directly from the authoritative
 * logo asset (/assets/branding/deliverpin_icon.png) inside a smoothly rounded box.
 * Never recoloured, redrawn, distorted, or replaced with generic icons.
 */
export const DeliverPinIcon: React.FC<BrandIconProps> = ({
  size = 40,
  className = '',
  rounded = true,
  elevated = false,
  alt = '',
}) => (
  <span
    style={{ width: size, height: size }}
    className={`inline-flex items-center justify-center shrink-0 overflow-hidden select-none aspect-square ${
      rounded ? 'rounded-[24%]' : ''
    } ${elevated ? 'ring-1 ring-white/40 shadow-[0_20px_50px_-10px_rgba(0,0,0,0.55),0_0_0_1px_rgba(255,255,255,0.18),inset_0_1px_0_rgba(255,255,255,0.55)]' : ''} ${className}`.trim()}
  >
    <img
      src={size <= 192 ? BRAND.assets.icon192 : BRAND.assets.icon512}
      srcSet={`${BRAND.assets.icon192} 192w, ${BRAND.assets.icon512} 512w, ${BRAND.assets.iconMaster} 1024w`}
      sizes={`${size}px`}
      width={size}
      height={size}
      alt={alt}
      aria-hidden={alt === '' ? true : undefined}
      draggable={false}
      className="w-full h-full aspect-square object-contain block"
    />
  </span>
);

export const DeliverPinWordmark: React.FC<{ onDark?: boolean; size?: 'sm' | 'md' | 'lg' }> = ({
  onDark = true,
  size = 'md',
}) => {
  const textSize = size === 'lg' ? 'text-4xl sm:text-[2.625rem]' : size === 'sm' ? 'text-lg' : 'text-xl';
  return (
    <span
      className={`inline-flex items-center ${textSize} font-bold tracking-tight leading-none whitespace-nowrap shrink-0 select-none`}
    >
      <span className={onDark ? 'text-white' : 'text-[#0A1C3F]'}>Deliver</span>
      <span className="text-[#FF6B00]">Pin</span>
    </span>
  );
};
