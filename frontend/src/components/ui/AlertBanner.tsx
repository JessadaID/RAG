import React from 'react';
import { cn } from '../../utils/ui';

export interface AlertBannerProps {
  variant: 'error' | 'success';
  children: React.ReactNode;
  className?: string;
}

const VARIANT_CLASSES: Record<AlertBannerProps['variant'], string> = {
  error: 'bg-red-500/10 border-red-500/30 text-red-200',
  success: 'bg-emerald-500/12 border-emerald-400/30 text-emerald-200',
};

/**
 * Accessible inline status/error banner with appropriate ARIA live region roles.
 */
export const AlertBanner: React.FC<AlertBannerProps> = ({
  variant,
  children,
  className,
}) => {
  const isError = variant === 'error';
  return (
    <div
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
      className={cn(
        'px-4 py-3 rounded-2xl border text-xs',
        VARIANT_CLASSES[variant],
        className
      )}
    >
      {children}
    </div>
  );
};
