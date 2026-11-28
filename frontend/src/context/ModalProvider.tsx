import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppModal } from '../components/AppModal';
import {
  ModalContext,
  type ModalContextValue,
  type ModalOptions,
  type ModalShortcutOptions,
} from './modalContext';

const INITIAL_REQUEST_ID = 0;
const FIRST_INDEX = 0;
const ID_INCREMENT = 1;

interface ModalRequest {
  id: number;
  options: ModalOptions;
  resolve: (confirmed: boolean) => void;
}

/**
 * Global FIFO queue provider for centralized `confirm`, `info`, and `delete` modals.
 */
export const ModalProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [queue, setQueue] = useState<ModalRequest[]>([]);
  const queueRef = useRef<ModalRequest[]>([]);
  const nextIdRef = useRef(INITIAL_REQUEST_ID);

  useEffect(() => {
    return () => {
      queueRef.current.forEach((req) => req.resolve(false));
      queueRef.current = [];
    };
  }, []);

  const enqueue = useCallback((options: ModalOptions): Promise<boolean> => {
    return new Promise<boolean>((resolve) => {
      nextIdRef.current += ID_INCREMENT;
      const request: ModalRequest = {
        id: nextIdRef.current,
        options,
        resolve,
      };
      queueRef.current = [...queueRef.current, request];
      setQueue((prev) => [...prev, request]);
    });
  }, []);

  const settleActive = useCallback((result: boolean) => {
    const active = queueRef.current[FIRST_INDEX];
    if (!active) return;

    queueRef.current = queueRef.current.filter((item) => item.id !== active.id);
    active.resolve(result);
    setQueue((prev) => prev.filter((item) => item.id !== active.id));
  }, []);

  const contextValue = useMemo<ModalContextValue>(
    () => ({
      open: enqueue,
      confirm: (options: ModalShortcutOptions) =>
        enqueue({ ...options, variant: 'confirm' }),
      info: async (options: ModalShortcutOptions) => {
        await enqueue({ ...options, variant: 'info' });
      },
      delete: (options: ModalShortcutOptions) =>
        enqueue({ ...options, variant: 'delete' }),
      del: (options: ModalShortcutOptions) =>
        enqueue({ ...options, variant: 'delete' }),
    }),
    [enqueue]
  );

  const activeRequest = queue[FIRST_INDEX];

  return (
    <ModalContext.Provider value={contextValue}>
      {children}
      <AppModal
        open={Boolean(activeRequest)}
        variant={activeRequest?.options.variant ?? 'info'}
        title={activeRequest?.options.title ?? ''}
        description={activeRequest?.options.description}
        confirmLabel={activeRequest?.options.confirmLabel}
        cancelLabel={activeRequest?.options.cancelLabel}
        dismissible={activeRequest?.options.dismissible}
        onConfirm={() => settleActive(true)}
        onCancel={() => settleActive(false)}
      />
    </ModalContext.Provider>
  );
};
