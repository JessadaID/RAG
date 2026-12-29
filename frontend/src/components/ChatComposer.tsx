import React, { useEffect } from 'react';
import type { Collection } from '../types';
import { FOCUS_RING, PRESS_FEEDBACK, cn } from '../utils/ui';
import { CollectionSelector } from './CollectionSelector';
import { ArrowUpIcon, StopIcon } from './Icons';

const MAX_TEXTAREA_HEIGHT_PX = 160;
const IME_COMPOSING_KEY_CODE = 229;

export interface ChatComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  streaming: boolean;
  collections: Collection[];
  activeCollectionId: string;
  onSelectCollection: (id: string) => void;
  onManageCollections?: () => void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  placeholder?: string;
  className?: string;
  variant?: 'default' | 'aurora';
}

/**
 * Pill-shaped auto-grow chat composer with embedded collection selector and
 * conditional circular send (ArrowUp) / stop streaming button.
 */
export const ChatComposer: React.FC<ChatComposerProps> = ({
  value,
  onChange,
  onSubmit,
  onStop,
  streaming,
  collections,
  activeCollectionId,
  onSelectCollection,
  onManageCollections,
  textareaRef,
  placeholder = 'ถามเกี่ยวกับชุดความรู้นี้…',
  className = '',
  variant = 'default',
}) => {
  const hasText = value.trim().length > 0;

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(el.scrollHeight, MAX_TEXTAREA_HEIGHT_PX);
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = el.scrollHeight > MAX_TEXTAREA_HEIGHT_PX ? 'auto' : 'hidden';
  }, [value, textareaRef]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === IME_COMPOSING_KEY_CODE) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!streaming && hasText && activeCollectionId) {
        onSubmit();
      }
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!streaming && hasText && activeCollectionId) {
      onSubmit();
    }
  };

  const surfaceClasses =
    variant === 'aurora'
      ? 'bg-[#171a21]/75 backdrop-blur-md border border-white/[0.11] focus-within:border-emerald-400/45 focus-within:ring-2 focus-within:ring-emerald-400/15 shadow-[0_20px_50px_rgba(0,0,0,0.65),inset_0_1px_0_rgba(255,255,255,0.12)]'
      : 'bg-[#1f1f1f] border border-[#2e2e2e] focus-within:border-emerald-400/40 focus-within:ring-2 focus-within:ring-emerald-400/15';

  return (
    <form onSubmit={handleFormSubmit} className={className}>
      <div className={`${surfaceClasses} rounded-[28px] px-4 py-2.5 flex items-end gap-2 transition-colors`}>
        <textarea
          ref={textareaRef}
          name="question"
          autoComplete="off"
          rows={1}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          disabled={streaming}
          aria-label="พิมพ์คำถาม"
          className="flex-1 ps-2 min-w-0 bg-transparent text-sm text-slate-100 placeholder-slate-400 resize-none focus:outline-none leading-6 py-1 disabled:opacity-60"
        />

        <div className="flex items-center gap-1.5 shrink-0 pb-0.5">
          <CollectionSelector
            collections={collections}
            activeCollectionId={activeCollectionId}
            onSelectCollection={onSelectCollection}
            disabled={streaming}
            placement="top"
            onManageCollections={onManageCollections}
          />

          {streaming ? (
            <button
              type="button"
              onClick={onStop}
              title="หยุดการตอบ"
              aria-label="หยุดการตอบ"
              className={cn(
                'w-8 h-8 rounded-full bg-slate-100 hover:bg-white text-[#0f0f0f] flex items-center justify-center shrink-0 cursor-pointer',
                PRESS_FEEDBACK,
                FOCUS_RING
              )}
            >
              <StopIcon className="w-3.5 h-3.5" />
            </button>
          ) : (
            hasText && (
              <button
                type="submit"
                disabled={!activeCollectionId}
                title="ส่งข้อความ"
                aria-label="ส่งข้อความ"
                className={cn(
                  'w-8 h-8 rounded-full bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white flex items-center justify-center shrink-0 cursor-pointer',
                  PRESS_FEEDBACK,
                  FOCUS_RING
                )}
              >
                <ArrowUpIcon className="w-4 h-4" />
              </button>
            )
          )}
        </div>
      </div>
    </form>
  );
};
