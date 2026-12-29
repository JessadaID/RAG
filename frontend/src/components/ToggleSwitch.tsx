import React, { useId } from 'react';
import { motion } from 'motion/react';
import { APPLE_SPRING_CONTROL } from '../utils/ui';

export interface ToggleSwitchProps {
  id?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
  variant?: 'card' | 'row' | 'inline';
}

/**
 * Accessible pill toggle switch with spring thumb transition and press stretch.
 * - `card`: standalone bordered glass panel (default for legacy layouts)
 * - `row`: clean borderless key-value row (for divide-y settings lists and modals)
 * - `inline`: bare switch pill only (for table rows and right-aligned cells)
 */
export const ToggleSwitch: React.FC<ToggleSwitchProps> = ({
  id,
  checked,
  onChange,
  label,
  description,
  disabled = false,
  variant = 'card',
}) => {
  const generatedId = useId();
  const switchId = id ?? generatedId;
  const labelId = `${switchId}-label`;

  const switchButton = (
    <button
      id={switchId}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={variant === 'inline' ? undefined : labelId}
      aria-label={variant === 'inline' ? label : undefined}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`group relative inline-flex h-6 w-10 shrink-0 items-center px-1 rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60 focus-visible:ring-offset-1 focus-visible:ring-offset-[#0f0f0f] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer ${
        checked
          ? 'justify-end bg-emerald-500/80 border-emerald-400/50 shadow-[0_0_14px_rgba(16,185,129,0.28)]'
          : 'justify-start bg-white/[0.08] border-white/[0.12] hover:bg-white/[0.12]'
      }`}
    >
      <motion.span
        layout
        transition={APPLE_SPRING_CONTROL}
        aria-hidden="true"
        className="inline-block h-4 w-4 rounded-full bg-slate-50 shadow-sm group-active:w-5 transition-[width] duration-100 motion-reduce:transition-none"
      />
    </button>
  );

  if (variant === 'inline') {
    return switchButton;
  }

  const wrapperClass =
    variant === 'row'
      ? 'py-3.5 flex items-center justify-between gap-4'
      : 'aurora-glass-panel rounded-2xl px-4 py-3.5 flex items-center justify-between gap-4';

  return (
    <div className={wrapperClass}>
      <label
        id={labelId}
        htmlFor={switchId}
        className={`flex-1 min-w-0 ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
      >
        <span className="block text-xs font-medium text-slate-100">{label}</span>
        {description && (
          <span className="block text-[11px] text-slate-400 mt-0.5 leading-relaxed">
            {description}
          </span>
        )}
      </label>

      {switchButton}
    </div>
  );
};
