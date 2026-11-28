import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import {
  DownloadIcon,
  EyeIcon,
  FileIcon,
  PlusIcon,
  RefreshIcon,
  TrashIcon,
  UploadIcon,
} from '../components/Icons';
import { OcrPreviewModal } from '../components/OcrPreviewModal';
import { useModal } from '../context/modalContext';
import type { Collection, DocumentItem, DocumentProgress } from '../types';

interface KnowledgeBasePageProps {
  collections: Collection[];
  activeCollectionId: string;
  onSelectCollection: (id: string) => void;
  onRefreshCollections: () => Promise<void>;
}

export const KnowledgeBasePage: React.FC<KnowledgeBasePageProps> = ({
  collections,
  activeCollectionId,
  onSelectCollection,
  onRefreshCollections,
}) => {
  const modal = useModal();
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [progressMap, setProgressMap] = useState<Record<string, DocumentProgress>>({});
  const [newColName, setNewColName] = useState('');
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewDoc, setPreviewDoc] = useState<DocumentItem | null>(null);

  const loadDocuments = useCallback(async () => {
    if (!activeCollectionId) return;
    try {
      const list = await api.listDocuments(activeCollectionId);
      setDocuments(list);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [activeCollectionId]);

  useEffect(() => {
    if (!activeCollectionId) return;
    let cancelled = false;
    api
      .listDocuments(activeCollectionId)
      .then((list) => {
        if (!cancelled) setDocuments(list);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [activeCollectionId]);

  // Poll progress for queued/processing documents
  useEffect(() => {
    const activeDocs = documents.filter(
      (d) => d.status === 'queued' || d.status === 'processing'
    );
    if (activeDocs.length === 0) return;

    const timer = window.setInterval(async () => {
      let needsReload = false;
      const nextProgress: Record<string, DocumentProgress> = {};
      await Promise.all(
        activeDocs.map(async (doc) => {
          try {
            const p = await api.getDocumentProgress(doc.id);
            nextProgress[doc.id] = p;
            if (p.status === 'ready' || p.status === 'failed') {
              needsReload = true;
            }
          } catch {
            // ignore transient polling failure
          }
        })
      );
      setProgressMap((prev) => ({ ...prev, ...nextProgress }));
      if (needsReload) {
        await loadDocuments();
        await onRefreshCollections();
      }
    }, 1500);

    return () => window.clearInterval(timer);
  }, [documents, loadDocuments, onRefreshCollections]);

  const handleCreateCollection = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newColName.trim();
    if (!name) return;
    setError(null);
    try {
      const created = await api.createCollection({ name });
      setNewColName('');
      await onRefreshCollections();
      onSelectCollection(created.id);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleDeleteCollection = async () => {
    const current = collections.find((c) => c.id === activeCollectionId);
    if (!current || current.slug === 'general') return;
    const confirmed = await modal.delete({
      title: 'ลบชุดข้อมูล',
      description: `ต้องการลบชุดข้อมูล "${current.name}" และเอกสารทั้งหมดในชุดนี้ใช่หรือไม่?`,
      confirmLabel: 'ลบชุดข้อมูล',
      cancelLabel: 'ยกเลิก',
    });
    if (!confirmed) return;
    try {
      await api.deleteCollection(current.id);
      await onRefreshCollections();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleUploadFiles = async (files: FileList | null) => {
    if (!files || files.length === 0 || !activeCollectionId) return;
    setUploading(true);
    setError(null);
    try {
      for (const file of Array.from(files)) {
        await api.uploadDocument(activeCollectionId, file);
      }
      await loadDocuments();
      await onRefreshCollections();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setUploading(false);
    }
  };

  const handleReindex = async (docId: string) => {
    setError(null);
    try {
      await api.reindexDocument(docId);
      await loadDocuments();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleDeleteDoc = async (doc: DocumentItem) => {
    const confirmed = await modal.delete({
      title: 'ลบเอกสาร',
      description: `ต้องการลบไฟล์ "${doc.filename}" ใช่หรือไม่?`,
      confirmLabel: 'ลบเอกสาร',
      cancelLabel: 'ยกเลิก',
    });
    if (!confirmed) return;
    setError(null);
    try {
      await api.deleteDocument(doc.id);
      await loadDocuments();
      await onRefreshCollections();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const activeCollection = collections.find((c) => c.id === activeCollectionId);

  return (
    <div className="h-full overflow-y-auto p-6 bg-[#0b0f19]">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-lg font-semibold text-slate-100">Knowledge Base</h1>
            <p className="text-xs text-slate-400">
              Upload PDFs for OpenThai 2.1 OCR Markdown extraction, Local Disk persistence, and
              pgvector hybrid indexing.
            </p>
          </div>
          <form onSubmit={handleCreateCollection} className="flex items-center gap-2">
            <input
              type="text"
              value={newColName}
              onChange={(e) => setNewColName(e.target.value)}
              placeholder="New collection name..."
              className="bg-[#111827] border border-[#334155] rounded px-3 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
            />
            <button
              type="submit"
              className="px-3 py-1.5 rounded bg-[#2563eb] hover:bg-[#1d4ed8] text-white text-xs font-medium inline-flex items-center gap-1"
            >
              <PlusIcon className="w-3.5 h-3.5" />
              <span>Create</span>
            </button>
          </form>
        </div>

        {/* Collection selector bar */}
        <div className="bg-[#111827] border border-[#1f2937] rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="text-xs font-medium text-slate-400">Active Collection:</span>
            <select
              value={activeCollectionId}
              onChange={(e) => onSelectCollection(e.target.value)}
              className="bg-[#0b0f19] border border-[#334155] rounded px-3 py-1.5 text-sm text-slate-100 focus:outline-none focus:border-blue-500"
            >
              {collections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.document_count} docs)
                </option>
              ))}
            </select>
          </div>
          {activeCollection && activeCollection.slug !== 'general' && (
            <button
              type="button"
              onClick={handleDeleteCollection}
              className="px-2.5 py-1.5 rounded border border-red-900 bg-red-950/60 hover:bg-red-900 text-red-200 text-xs inline-flex items-center gap-1.5"
            >
              <TrashIcon className="w-3.5 h-3.5" />
              <span>Delete Collection</span>
            </button>
          )}
        </div>

        {/* Drag & Drop PDF Upload */}
        <label
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            handleUploadFiles(e.dataTransfer.files);
          }}
          className={`block border-2 border-dashed rounded-lg p-8 text-center cursor-pointer transition-colors ${
            dragOver
              ? 'border-blue-500 bg-[#172554]/30'
              : 'border-[#334155] bg-[#111827] hover:border-slate-500'
          }`}
        >
          <input
            type="file"
            accept=".pdf,application/pdf"
            multiple
            className="hidden"
            onChange={(e) => handleUploadFiles(e.target.files)}
          />
          <UploadIcon className="w-7 h-7 mx-auto text-blue-400 mb-2" />
          <div className="text-sm font-medium text-slate-100">
            {uploading ? 'Uploading PDF to ARQ queue...' : 'Drop PDF files here or click to browse'}
          </div>
          <div className="text-xs text-slate-400 mt-1">
            Processed asynchronously via OpenThai 2.1 OCR Markdown (max 50 MB per file)
          </div>
        </label>

        {error && (
          <div className="px-3.5 py-2.5 rounded bg-red-950 border border-red-800 text-xs text-red-200">
            {error}
          </div>
        )}

        {/* Document List Table */}
        <div className="bg-[#111827] border border-[#1f2937] rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-[#1f2937] flex items-center justify-between">
            <span className="text-sm font-semibold text-slate-100">
              Documents ({documents.length})
            </span>
            <button
              type="button"
              onClick={loadDocuments}
              className="text-xs text-slate-300 hover:text-white inline-flex items-center gap-1"
            >
              <RefreshIcon className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
          </div>

          {documents.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              No documents in this collection yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0f172a] text-slate-400 border-b border-[#1f2937]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Document</th>
                    <th className="px-4 py-2.5 font-medium">Status & Progress</th>
                    <th className="px-4 py-2.5 font-medium">Pages</th>
                    <th className="px-4 py-2.5 font-medium">Chunks</th>
                    <th className="px-4 py-2.5 font-medium">Size</th>
                    <th className="px-4 py-2.5 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1f2937]">
                  {documents.map((doc) => {
                    const prog = progressMap[doc.id];
                    const isActive = doc.status === 'queued' || doc.status === 'processing';
                    return (
                      <tr key={doc.id} className="hover:bg-[#0f172a]/70">
                        <td className="px-4 py-3 text-slate-100 font-medium">
                          <div className="flex items-center gap-2">
                            <FileIcon className="w-4 h-4 text-blue-400 shrink-0" />
                            <span className="truncate max-w-xs">{doc.filename}</span>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          {isActive ? (
                            <div className="w-48 space-y-1">
                              <div className="flex justify-between text-[11px] text-blue-300">
                                <span>{prog?.message || doc.status}</span>
                                <span>{prog?.percent ?? 0}%</span>
                              </div>
                              <div className="h-1.5 bg-[#1e293b] rounded overflow-hidden">
                                <div
                                  className="h-full bg-[#2563eb] transition-all"
                                  style={{ width: `${prog?.percent ?? 5}%` }}
                                />
                              </div>
                            </div>
                          ) : doc.status === 'ready' ? (
                            <span className="px-2 py-0.5 rounded bg-emerald-950 border border-emerald-700 text-emerald-300">
                              ready
                            </span>
                          ) : (
                            <span
                              className="px-2 py-0.5 rounded bg-red-950 border border-red-800 text-red-300"
                              title={doc.error_message ?? ''}
                            >
                              failed
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-slate-300">{doc.page_count}</td>
                        <td className="px-4 py-3 text-slate-300">{doc.chunk_count}</td>
                        <td className="px-4 py-3 text-slate-400">
                          {(doc.file_size_bytes / 1024).toFixed(1)} KB
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setPreviewDoc(doc)}
                              disabled={doc.page_count === 0}
                              className="px-2 py-1 rounded bg-[#1e293b] hover:bg-[#334155] disabled:opacity-40 text-slate-200 inline-flex items-center gap-1"
                              title="Preview OCR Markdown"
                            >
                              <EyeIcon className="w-3.5 h-3.5" />
                              <span>OCR</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleReindex(doc.id)}
                              disabled={isActive || doc.page_count === 0}
                              className="px-2 py-1 rounded bg-[#1e293b] hover:bg-[#334155] disabled:opacity-40 text-slate-200 inline-flex items-center gap-1"
                              title="Re-chunk & Re-embed from saved Markdown"
                            >
                              <RefreshIcon className="w-3.5 h-3.5" />
                              <span>Re-index</span>
                            </button>
                            <a
                              href={api.getDocumentDownloadUrl(doc.id)}
                              className="p-1.5 rounded bg-[#1e293b] hover:bg-[#334155] text-slate-200"
                              title="Download Original PDF"
                            >
                              <DownloadIcon className="w-3.5 h-3.5" />
                            </a>
                            <button
                              type="button"
                              onClick={() => handleDeleteDoc(doc)}
                              className="p-1.5 rounded bg-[#1e293b] hover:bg-red-900 text-slate-300 hover:text-white"
                              title="Delete Document"
                            >
                              <TrashIcon className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <OcrPreviewModal document={previewDoc} onClose={() => setPreviewDoc(null)} />
    </div>
  );
};
