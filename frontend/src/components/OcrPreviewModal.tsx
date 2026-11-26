import React, { useEffect, useState } from 'react';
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

  if (!document) return null;

  const activePage = pages.find((p) => p.page_number === selectedPage) ?? pages[0];

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-5xl h-[85vh] bg-[#111827] border border-[#334155] rounded-lg flex flex-col">
        <div className="h-14 px-5 border-b border-[#1f2937] flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-slate-100 truncate">
              OpenThai 2.1 OCR Markdown — {document.filename}
            </div>
            <div className="text-xs text-slate-400">
              {pages.length} pages extracted ({document.chunk_count} chunks indexed)
            </div>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex rounded border border-[#334155] overflow-hidden text-xs">
              <button
                type="button"
                onClick={() => setViewMode('rendered')}
                className={`px-2.5 py-1 ${
                  viewMode === 'rendered'
                    ? 'bg-[#2563eb] text-white'
                    : 'bg-[#0f172a] text-slate-300 hover:bg-[#1e293b]'
                }`}
              >
                Rendered
              </button>
              <button
                type="button"
                onClick={() => setViewMode('raw')}
                className={`px-2.5 py-1 ${
                  viewMode === 'raw'
                    ? 'bg-[#2563eb] text-white'
                    : 'bg-[#0f172a] text-slate-300 hover:bg-[#1e293b]'
                }`}
              >
                Raw Markdown
              </button>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-[#1e293b]"
            >
              <CloseIcon className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 flex">
          <div className="w-48 shrink-0 border-r border-[#1f2937] overflow-y-auto p-2 space-y-1 bg-[#0b0f19]">
            {pages.map((p) => (
              <button
                key={p.page_number}
                type="button"
                onClick={() => setSelectedPage(p.page_number)}
                className={`w-full text-left px-2.5 py-2 rounded text-xs border ${
                  p.page_number === selectedPage
                    ? 'bg-[#1e293b] border-[#334155] text-white'
                    : 'border-transparent text-slate-400 hover:bg-[#111827] hover:text-slate-200'
                }`}
              >
                <div className="font-medium">Page {p.page_number}</div>
                <div className="text-[11px] text-slate-500 flex gap-1.5 mt-0.5">
                  <span>{p.char_count} ch</span>
                  {p.has_tables && <span className="text-blue-400">Table</span>}
                  {p.has_math && <span className="text-emerald-400">Math</span>}
                </div>
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-5 bg-[#0b0f19]">
            {loading && <div className="text-sm text-slate-400">Loading OCR pages...</div>}
            {error && <div className="text-sm text-red-400">{error}</div>}
            {!loading && !error && activePage && (
              <>
                <div className="mb-3 pb-2 border-b border-[#1f2937] flex items-center justify-between text-xs text-slate-400">
                  <span>
                    Page {activePage.page_number} • {activePage.char_count} characters
                  </span>
                  <span>OCR duration: {activePage.ocr_duration_ms} ms</span>
                </div>
                {viewMode === 'rendered' ? (
                  <MarkdownRenderer content={activePage.markdown_content || '_Blank page_'} />
                ) : (
                  <pre className="whitespace-pre-wrap font-mono text-xs text-slate-300 bg-[#111827] border border-[#1f2937] rounded p-4">
                    {activePage.markdown_content || '(empty)'}
                  </pre>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
