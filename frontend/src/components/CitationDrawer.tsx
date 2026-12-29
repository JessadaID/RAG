import React from 'react';
import { api } from '../api/client';
import type { CitationItem } from '../types';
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
  if (!citation) return null;

  const relevancePercent = Number.isFinite(citation.score)
    ? Math.min(100, Math.max(0, citation.score * 100))
    : 0;

  return (
    <aside className="w-96 shrink-0 bg-[#1f1f1f] border-l border-[#1f2937] flex flex-col h-full">
      <div className="h-14 px-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold text-slate-100">แหล่งข้อมูล</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-[#1e293b]"
          aria-label="Close citation drawer"
        >
          <CloseIcon className="w-4 h-4" />
        </button>
      </div>



      <div className="px-4 space-y-4 overflow-y-auto flex-1 ">
        <div className="space-y-2">
          <div className="flex items-start justify-between gap-2 ">
            <div className="flex items-center gap-2 text-sm font-medium text-slate-100 break-all ">
              <FileIcon className="w-4 h-4 shrink-0 text-blue-500" />
              <span>{citation.filename}</span>
            </div>
            <button
              type="button"
              onClick={() => void api.downloadDocument(citation.document_id, citation.filename)}
              className="shrink-0 inline-flex items-center gap-1 px-2 py-1 text-xs rounded bg-[#2f2f2f] text-slate-200 hover:bg-[#0f0f0f] cursor-pointer"
              aria-label={`ดาวน์โหลด ${citation.filename}`}
            >
              <DownloadIcon className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="text-xs text-slate-400 flex flex-wrap gap-3">
            <span>
              หน้า {citation.page_number}
              {citation.page_end !== citation.page_number ? `–${citation.page_end}` : ''}
            </span>
            <span>ความเกี่ยวข้อง : {relevancePercent.toFixed(1)}%</span>
          </div>
          {citation.heading_path && (
            <div className="text-xs text-blue-300 bg-[#111827] border border-[#1f2937] rounded px-2 py-1">
              {citation.heading_path}
            </div>
          )}
        </div>

        <div>
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-50 mb-2 border-t border-slate-800 pt-2">
            รายระเอียดที่เกี่ยวข้องทั้งหมด
          </div>
          <div className="p-3">
            <MarkdownRenderer
              content={citation.parent_content}
              className="text-xs leading-relaxed"
            />
          </div>
        </div>
      </div>
    </aside>
  );
};
