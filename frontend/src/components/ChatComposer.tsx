import React, { useEffect } from 'react';
import type { Collection } from '../types';
import { ArrowUpIcon, ChevronDownIcon, StopIcon } from './Icons';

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
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  placeholder?: string;
  className?: string;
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
  textareaRef,
  placeholder = 'ถามเกี่ยวกับชุดความรู้นี้...',
  className = '',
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

  return (
    <form onSubmit={handleFormSubmit} className={className}>
      <div className="bg-[#1f1f1f] border border-[#2e2e2e] focus-within:border-[#404040] rounded-[28px] px-4 py-2.5 flex items-end gap-2 transition-colors">
        <textarea
          ref={textareaRef}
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
          <div className="relative flex items-center">
            <select
              aria-label="เลือกชุดความรู้"
              value={activeCollectionId}
              disabled={streaming || collections.length === 0}
              onChange={(e) => onSelectCollection(e.target.value)}
              className="appearance-none bg-transparent hover:bg-[#2a2a2a] rounded-full pl-3 pr-7 py-1.5 text-xs text-slate-200 cursor-pointer focus:outline-none disabled:opacity-50 max-w-[180px] truncate transition-colors"
            >
              {collections.length === 0 ? (
                <option value="" className="bg-[#1f1f1f] text-slate-400">
                  ไม่มีชุดความรู้
                </option>
              ) : (
                collections.map((c) => (
                  <option
                    key={c.id}
                    value={c.id}
                    className="bg-[#1f1f1f] text-slate-100"
                  >
                    {c.name} ({c.document_count})
                  </option>
                ))
              )}
            </select>
            <ChevronDownIcon className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2.5" />
          </div>

          {streaming ? (
            <button
              type="button"
              onClick={onStop}
              title="หยุดการตอบ"
              aria-label="หยุดการตอบ"
              className="w-8 h-8 rounded-full bg-slate-100 hover:bg-white text-[#0f0f0f] flex items-center justify-center shrink-0 transition-colors"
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
                className="w-8 h-8 rounded-full bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white flex items-center justify-center shrink-0 transition-colors cursor-pointer"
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
