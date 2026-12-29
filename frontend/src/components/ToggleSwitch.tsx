import React, { useId } from 'react';

export interface ToggleSwitchProps {
  id?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
}

/**
 * Accessible pill toggle switch styled with an emerald Aurora glow when enabled.
 */
export const ToggleSwitch: React.FC<ToggleSwitchProps> = ({
  id,
  checked,
  onChange,
  label,
  description,
  disabled = false,
}) => {
  const generatedId = useId();
  const switchId = id ?? generatedId;
  const labelId = `${switchId}-label`;

  return (
    <div className="aurora-glass-panel rounded-2xl px-4 py-3.5 flex items-center justify-between gap-4">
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

      <button
        id={switchId}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60 focus-visible:ring-offset-1 focus-visible:ring-offset-[#0f0f0f] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer ${
          checked
            ? 'bg-emerald-500/80 border-emerald-400/50 shadow-[0_0_14px_rgba(16,185,129,0.3)]'
            : 'bg-white/[0.08] border-white/[0.12] hover:bg-white/[0.12]'
        }`}
      >
        <span
          aria-hidden="true"
          className={`inline-block h-4 w-4 rounded-full bg-slate-50 shadow-sm transition-transform duration-150 motion-reduce:transition-none ${
            checked ? 'translate-x-5' : 'translate-x-1'
          }`}
        />
      </button>
    </div>
  );
};
