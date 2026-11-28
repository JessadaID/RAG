import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../api/client';
import type { DocumentItem, DocumentPage } from '../types';
import { CloseIcon } from './Icons';
import { MarkdownRenderer } from './MarkdownRenderer';

interface OcrPreviewModalProps {
  document: DocumentItem | null;
  onClose: () => void;
}

export const OcrPreviewModal: React.FC<OcrPreviewModalProps> = ({ document, onClose }) => {
  const [pages, setPages] = useState<DocumentPage[]>([]);
  const [selectedPage, setSelectedPage] = useState<number>(1);
  const [viewMode, setViewMode] = useState<'rendered' | 'raw'>('rendered');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!document) return;
    let cancelled = false;
    const docId = document.id;
    Promise.resolve()
      .then(() => {
        if (cancelled) return;
        setLoading(true);
        setError(null);
        return api.getDocumentPages(docId);
      })
      .then((res) => {
        if (cancelled || !res) return;
        setPages(res);
        setSelectedPage(res[0]?.page_number ?? 1);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [document]);

  useEffect(() => {
    if (!document) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [document, onClose]);

  if (!document) return null;

  const activePage = pages.find((p) => p.page_number === selectedPage) ?? pages[0];

  return createPortal(
    <div
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 animate-modal-backdrop"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`ผลสกัด OCR ของ ${document.filename}`}
        className="w-full max-w-5xl h-[85vh] rounded-[24px] bg-[#171a21]/95 backdrop-blur-xl border border-white/[0.12] shadow-[0_24px_64px_rgba(0,0,0,0.75),inset_0_1px_0_rgba(255,255,255,0.10)] flex flex-col overflow-hidden animate-modal-in"
      >
        <div className="h-16 px-5 border-b border-white/[0.08] flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-slate-100 truncate">
              {document.filename}
            </div>

          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <div className="flex rounded-full bg-[#0f1116]/80 border border-white/[0.10] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setViewMode('rendered')}
                className={`px-3 py-1 rounded-full transition-colors cursor-pointer ${viewMode === 'rendered'
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-300 hover:text-white'
                  }`}
              >
                แสดงผล Markdown
              </button>
              <button
                type="button"
                onClick={() => setViewMode('raw')}
                className={`px-3 py-1 rounded-full transition-colors cursor-pointer ${viewMode === 'raw'
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-300 hover:text-white'
                  }`}
              >
                โค้ดดิบ Raw
              </button>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="ปิดหน้าต่างพรีวิว"
              className="p-1.5 rounded-full text-slate-400 hover:text-slate-100 hover:bg-white/[0.08] transition-colors cursor-pointer"
            >
              <CloseIcon className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 flex">
          <div className="w-52 shrink-0 border-r border-white/[0.08] overflow-y-auto p-2.5 space-y-1 bg-[#0f1116]/70">
            {pages.map((p) => {
              const selected = p.page_number === selectedPage;
              return (
                <button
                  key={p.page_number}
                  type="button"
                  onClick={() => setSelectedPage(p.page_number)}
                  className={`w-full text-left px-3 py-2.5 rounded-2xl text-xs border transition-colors cursor-pointer ${selected
                    ? 'bg-white/[0.09] border-emerald-400/30 text-white'
                    : 'border-transparent text-slate-400 hover:bg-white/[0.05] hover:text-slate-200'
                    }`}
                >
                  <div className="font-medium">หน้า {p.page_number}</div>
                  <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-1.5 mt-1">
                    <span className="tabular-nums">{p.char_count} ตัวอักษร</span>
                    {p.has_tables && (
                      <span className="px-1.5 py-0.5 rounded-full bg-blue-500/15 text-blue-300 text-[10px]">
                        ตาราง
                      </span>
                    )}
                    {p.has_math && (
                      <span className="px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 text-[10px]">
                        สูตร
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          <div className="flex-1 overflow-y-auto p-6 bg-[#0f0f0f]">
            {loading && (
              <div className="text-sm text-slate-400">กำลังโหลดข้อมูล OCR รายหน้า...</div>
            )}
            {error && <div className="text-sm text-red-400">{error}</div>}
            {!loading && !error && activePage && (
              <>
                <div className="mb-4 pb-2.5 border-b border-white/[0.08] flex items-center justify-between text-xs text-slate-400">
                  <span>
                    หน้า {activePage.page_number} • {activePage.char_count} ตัวอักษร
                  </span>
                  <span className="tabular-nums">
                    เวลา OCR: {activePage.ocr_duration_ms} ms
                  </span>
                </div>
                {viewMode === 'rendered' ? (
                  <MarkdownRenderer
                    content={activePage.markdown_content || '_หน้าว่าง_'}
                  />
                ) : (
                  <pre className="whitespace-pre-wrap font-mono text-xs text-slate-300 bg-[#171a21]/80 border border-white/[0.08] rounded-2xl p-4">
                    {activePage.markdown_content || '(ไม่มีข้อความ)'}
                  </pre>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>,
    window.document.body
  );
};
