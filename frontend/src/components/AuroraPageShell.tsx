import React from 'react';

export interface AuroraPageShellProps {
  children: React.ReactNode;
  maxWidthClass?: string;
}

/**
 * Shared layout shell with a fixed 3-layer Subtle Aurora + Dot Grid backdrop
 * and a scrollable foreground container for secondary workspace pages.
 */
export const AuroraPageShell: React.FC<AuroraPageShellProps> = ({
  children,
  maxWidthClass = 'max-w-6xl',
}) => {
  return (
    <div className="relative h-full min-h-0 overflow-hidden bg-[#0f0f0f]">
      <div
        aria-hidden="true"
        className="aurora-bg-subtle pointer-events-none absolute inset-0"
      />
      <div
        aria-hidden="true"
        className="aurora-ribbons-subtle pointer-events-none absolute inset-0"
      />
      <div
        aria-hidden="true"
        className="aurora-grid-subtle pointer-events-none absolute inset-0"
      />
      <div className="relative z-10 h-full overflow-y-auto px-6 py-7 sm:px-8">
        <div className={`${maxWidthClass} mx-auto space-y-6`}>{children}</div>
      </div>
    </div>
  );
};
