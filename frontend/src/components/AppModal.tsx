import React, { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import type { ModalVariant } from '../context/modalContext';
import { APPLE_SPRING_POPOVER, FOCUS_RING, PRESS_FEEDBACK, cn, trapFocusInContainer } from '../utils/ui';
import {
  CloseIcon,
  ConfirmCircleIcon,
  InfoIcon,
  TrashIcon,
} from './Icons';

export interface AppModalProps {
  open: boolean;
  variant: ModalVariant;
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  dismissible?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

interface VariantVisualConfig {
  icon: React.FC<{ className?: string }>;
  iconContainerClass: string;
  confirmButtonClass: string;
  defaultConfirmLabel: string;
  defaultCancelLabel: string;
  showCancel: boolean;
  defaultFocusTarget: 'confirm' | 'cancel';
}

const VARIANT_CONFIG: Record<ModalVariant, VariantVisualConfig> = {
  confirm: {
    icon: ConfirmCircleIcon,
    iconContainerClass: 'bg-blue-500/15 text-blue-400 border-blue-500/25',
    confirmButtonClass: 'bg-blue-600 hover:bg-blue-700 text-white',
    defaultConfirmLabel: 'ยืนยัน',
    defaultCancelLabel: 'ยกเลิก',
    showCancel: true,
    defaultFocusTarget: 'confirm',
  },
  info: {
    icon: InfoIcon,
    iconContainerClass: 'bg-slate-500/15 text-slate-200 border-slate-500/25',
    confirmButtonClass: 'bg-slate-100 hover:bg-white text-[#0f0f0f]',
    defaultConfirmLabel: 'ตกลง',
    defaultCancelLabel: 'ปิด',
    showCancel: false,
    defaultFocusTarget: 'confirm',
  },
  delete: {
    icon: TrashIcon,
    iconContainerClass: 'bg-red-500/15 text-red-400 border-red-500/25',
    confirmButtonClass: 'bg-red-600 hover:bg-red-700 text-white',
    defaultConfirmLabel: 'ลบ',
    defaultCancelLabel: 'ยกเลิก',
    showCancel: true,
    defaultFocusTarget: 'cancel',
  },
};

/**
 * Accessible centralized modal dialog supporting `confirm`, `info`, and `delete` variants.
 */
export const AppModal: React.FC<AppModalProps> = ({
  open,
  variant,
  title,
  description,
  confirmLabel,
  cancelLabel,
  dismissible = true,
  onConfirm,
  onCancel,
}) => {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const confirmButtonRef = useRef<HTMLButtonElement | null>(null);
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);

  const config = VARIANT_CONFIG[variant];
  const VariantIcon = config.icon;

  useEffect(() => {
    if (!open) return;

    const previousOverflow = document.body.style.overflow;
    const previousActive = document.activeElement as HTMLElement | null;
    document.body.style.overflow = 'hidden';

    const targetButton =
      config.defaultFocusTarget === 'cancel' && config.showCancel
        ? cancelButtonRef.current
        : confirmButtonRef.current;
    targetButton?.focus();

    return () => {
      document.body.style.overflow = previousOverflow;
      previousActive?.focus?.();
    };
  }, [open, config.defaultFocusTarget, config.showCancel]);

  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && dismissible) {
        event.preventDefault();
        onCancel();
        return;
      }

      if (event.key === 'Tab') {
        trapFocusInContainer(dialogRef.current, event);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, dismissible, onCancel]);

  const resolvedConfirmLabel = confirmLabel ?? config.defaultConfirmLabel;
  const resolvedCancelLabel = cancelLabel ?? config.defaultCancelLabel;

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          key="app-modal-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          onMouseDown={(event) => {
            if (dismissible && event.target === event.currentTarget) {
              onCancel();
            }
          }}
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-[3px] flex items-center justify-center p-4 overscroll-contain"
        >
          <motion.div
            key="app-modal-dialog"
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={description ? descriptionId : undefined}
            initial={{ opacity: 0, scale: 0.95, y: 8, filter: 'blur(4px)' }}
            animate={{ opacity: 1, scale: 1, y: 0, filter: 'blur(0px)' }}
            exit={{ opacity: 0, scale: 0.96, y: 6, filter: 'blur(4px)' }}
            transition={APPLE_SPRING_POPOVER}
            className="w-full max-w-md rounded-[20px] bg-[#171a21]/90 backdrop-blur-xl border border-white/[0.12] shadow-[0_24px_64px_rgba(0,0,0,0.75),inset_0_1px_0_rgba(255,255,255,0.10)] p-5 overscroll-contain"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className={`w-10 h-10 rounded-full border flex items-center justify-center shrink-0 ${config.iconContainerClass}`}
                >
                  <VariantIcon className="w-5 h-5" />
                </div>
                <h2
                  id={titleId}
                  className="text-base font-semibold text-slate-100 leading-snug break-words"
                >
                  {title}
                </h2>
              </div>

              {dismissible && (
                <button
                  type="button"
                  onClick={onCancel}
                  aria-label="ปิดหน้าต่าง"
                  className={cn(
                    'p-1.5 rounded-full text-slate-400 hover:text-slate-100 hover:bg-white/[0.08] cursor-pointer shrink-0',
                    PRESS_FEEDBACK,
                    FOCUS_RING
                  )}
                >
                  <CloseIcon className="w-4 h-4" />
                </button>
              )}
            </div>

            {description && (
              <p
                id={descriptionId}
                className="mt-3 text-sm text-slate-400 leading-relaxed whitespace-pre-line break-words"
              >
                {description}
              </p>
            )}

            <div className="mt-6 flex items-center justify-end gap-2.5">
              {config.showCancel && (
                <button
                  ref={cancelButtonRef}
                  type="button"
                  onClick={onCancel}
                  className={cn(
                    'px-4 py-2 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-slate-200 text-xs font-medium cursor-pointer',
                    PRESS_FEEDBACK,
                    FOCUS_RING
                  )}
                >
                  {resolvedCancelLabel}
                </button>
              )}

              <button
                ref={confirmButtonRef}
                type="button"
                onClick={onConfirm}
                className={cn(
                  'px-4 py-2 rounded-full text-xs font-medium cursor-pointer',
                  config.confirmButtonClass,
                  PRESS_FEEDBACK,
                  FOCUS_RING
                )}
              >
                {resolvedConfirmLabel}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
};
