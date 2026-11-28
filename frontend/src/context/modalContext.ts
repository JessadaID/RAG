import { createContext, useContext } from 'react';

export type ModalVariant = 'confirm' | 'info' | 'delete';

export interface ModalOptions {
  variant: ModalVariant;
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  dismissible?: boolean;
}

export type ModalShortcutOptions = Omit<ModalOptions, 'variant'>;

export interface ModalContextValue {
  open: (options: ModalOptions) => Promise<boolean>;
  confirm: (options: ModalShortcutOptions) => Promise<boolean>;
  info: (options: ModalShortcutOptions) => Promise<void>;
  delete: (options: ModalShortcutOptions) => Promise<boolean>;
  del: (options: ModalShortcutOptions) => Promise<boolean>;
}

export const ModalContext = createContext<ModalContextValue | null>(null);

/**
 * Access the global modal API (`confirm`, `info`, `delete` / `del`, `open`).
 */
export function useModal(): ModalContextValue {
  const context = useContext(ModalContext);
  if (!context) {
    throw new Error('useModal must be used within a ModalProvider');
  }
  return context;
}
