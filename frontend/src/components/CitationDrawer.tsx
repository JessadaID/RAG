import React, { useEffect } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { api } from '../api/client';
import type { CitationItem } from '../types';
import { APPLE_SPRING_DRAWER, FOCUS_RING, PRESS_FEEDBACK, cn } from '../utils/ui';
import { CloseIcon, DownloadIcon, FileIcon } from './Icons';
import { MarkdownRenderer } from './MarkdownRenderer';

interface CitationDrawerProps {
  citation: CitationItem | null;
  onClose: () => void;
}

export const CitationDrawer: React.FC<CitationDrawerProps> = ({
  citation,
  onClose,
}) => {
  useEffect(() => {
    if (!citation) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [citation, onClose]);

  const relevancePercent =
    citation && Number.isFinite(citation.score)
      ? Math.min(100, Math.max(0, citation.score * 100))
      : 0;

  return (
    <AnimatePresence>
      {citation && (
        <React.Fragment key="citation-drawer-wrap">
          <motion.div
            key="citation-scrim"
            aria-hidden="true"
            onClick={onClose}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="fixed inset-0 z-30 bg-black/60 backdrop-blur-[2px] lg:hidden"
          />
          <motion.aside
            key="citation-drawer"
            aria-label="แผงแหล่งข้อมูลอ้างอิง"
            initial={{ x: '100%', opacity: 0.85 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: '100%', opacity: 0.85 }}
            transition={APPLE_SPRING_DRAWER}
            className="fixed inset-y-0 right-0 z-40 w-full max-w-sm lg:static lg:z-auto lg:w-96 shrink-0 bg-[#171a21]/92 backdrop-blur-xl lg:bg-[#1a1c22]/95 border-l border-white/[0.08] flex flex-col h-full overscroll-contain shadow-2xl lg:shadow-none"
          >
            <div className="h-14 px-4 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-slate-100">แหล่งข้อมูล</span>
              </div>
              <button
                type="button"
                onClick={onClose}
                className={cn(
                  'p-1.5 rounded-full text-slate-400 hover:text-slate-100 hover:bg-white/[0.08] cursor-pointer',
                  PRESS_FEEDBACK,
                  FOCUS_RING
                )}
                aria-label="ปิดแผงแหล่งข้อมูล"
              >
                <CloseIcon className="w-4 h-4" />
              </button>
            </div>

            <div className="px-4 pb-6 space-y-4 overflow-y-auto overscroll-contain flex-1">
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-medium text-slate-100 break-all min-w-0">
                    <FileIcon className="w-4 h-4 shrink-0 text-blue-500" />
                    <span>{citation.filename}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void api.downloadDocument(citation.document_id, citation.filename)}
                    className={cn(
                      'shrink-0 inline-flex items-center gap-1 px-2 py-1 text-xs rounded-lg bg-[#2f2f2f] text-slate-200 hover:bg-[#3f3f3f] cursor-pointer',
                      PRESS_FEEDBACK,
                      FOCUS_RING
                    )}
                    aria-label={`ดาวน์โหลด ${citation.filename}`}
                  >
                    <DownloadIcon className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="text-xs text-slate-400 flex flex-wrap gap-3 tabular-nums">
                  <span>
                    หน้า {citation.page_number}
                    {citation.page_end !== citation.page_number ? `–${citation.page_end}` : ''}
                  </span>
                  <span>ความเกี่ยวข้อง: {relevancePercent.toFixed(1)}%</span>
                </div>
                {citation.heading_path && (
                  <div className="text-xs text-blue-300 bg-[#111827] border border-[#1f2937] rounded px-2 py-1 break-words">
                    {citation.heading_path}
                  </div>
                )}
              </div>

              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-50 mb-2 border-t border-slate-800 pt-2">
                  รายละเอียดที่เกี่ยวข้องทั้งหมด
                </div>
                <div className="p-3">
                  <MarkdownRenderer
                    content={citation.parent_content}
                    className="text-xs leading-relaxed"
                  />
                </div>
              </div>
            </div>
          </motion.aside>
        </React.Fragment>
      )}
    </AnimatePresence>
  );
};
