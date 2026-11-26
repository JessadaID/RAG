import React from 'react';
import { api } from '../api/client';
import type { CitationItem } from '../types';
import { CloseIcon, DownloadIcon, FileIcon } from './Icons';
import { MarkdownRenderer } from './MarkdownRenderer';

interface CitationDrawerProps {
  citation: CitationItem | null;
  allCitations: CitationItem[];
  onSelectCitation: (citation: CitationItem) => void;
  onClose: () => void;
}

export const CitationDrawer: React.FC<CitationDrawerProps> = ({
  citation,
  allCitations,
  onSelectCitation,
  onClose,
}) => {
  if (!citation) return null;

  return (
    <aside className="w-96 shrink-0 bg-[#111827] border-l border-[#1f2937] flex flex-col h-full">
      <div className="h-14 px-4 border-b border-[#1f2937] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="px-2 py-0.5 text-xs font-semibold rounded bg-[#1d4ed8] text-white">
            [{citation.index}]
          </span>
          <span className="text-sm font-semibold text-slate-100">Source Citation</span>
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

      {allCitations.length > 1 && (
        <div className="px-4 py-2 border-b border-[#1f2937] flex flex-wrap gap-1.5">
          {allCitations.map((item) => (
            <button
              key={`${item.index}-${item.document_id}`}
              type="button"
              onClick={() => onSelectCitation(item)}
              className={`px-2 py-0.5 text-xs rounded border ${
                item.index === citation.index
                  ? 'bg-[#1d4ed8] border-[#2563eb] text-white'
                  : 'bg-[#0f172a] border-[#334155] text-slate-300 hover:bg-[#1e293b]'
              }`}
            >
              [{item.index}] p.{item.page_number}
            </button>
          ))}
        </div>
      )}

      <div className="p-4 space-y-4 overflow-y-auto flex-1">
        <div className="bg-[#0f172a] border border-[#1e293b] rounded p-3 space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-medium text-slate-100 break-all">
              <FileIcon className="w-4 h-4 shrink-0 text-blue-400" />
              <span>{citation.filename}</span>
            </div>
            <a
              href={api.getDocumentDownloadUrl(citation.document_id)}
              className="shrink-0 inline-flex items-center gap-1 px-2 py-1 text-xs rounded bg-[#1e293b] text-slate-200 hover:bg-[#334155]"
            >
              <DownloadIcon className="w-3.5 h-3.5" />
              <span>PDF</span>
            </a>
          </div>
          <div className="text-xs text-slate-400 flex flex-wrap gap-3">
            <span>
              Page {citation.page_number}
              {citation.page_end !== citation.page_number ? `–${citation.page_end}` : ''}
            </span>
            <span>Score: {citation.score.toFixed(4)}</span>
          </div>
          {citation.heading_path && (
            <div className="text-xs text-blue-300 bg-[#111827] border border-[#1f2937] rounded px-2 py-1">
              {citation.heading_path}
            </div>
          )}
        </div>

        <div>
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
            Full Parent Section Context
          </div>
          <div className="bg-[#0f172a] border border-[#1e293b] rounded p-3">
            <MarkdownRenderer content={citation.parent_content} />
          </div>
        </div>
      </div>
    </aside>
  );
};
