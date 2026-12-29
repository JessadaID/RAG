import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import { AuroraPageShell } from '../components/AuroraPageShell';
import { CollectionSelector } from '../components/CollectionSelector';
import {
  DownloadIcon,
  EditIcon,
  FileIcon,
  PlusIcon,
  RefreshIcon,
  TrashIcon,
  UploadIcon,
} from '../components/Icons';
import { OcrPreviewModal } from '../components/OcrPreviewModal';
import { AlertBanner } from '../components/ui/AlertBanner';
import { useModal } from '../context/modalContext';
import type { Collection, DocumentItem, DocumentProgress } from '../types';
import { FOCUS_RING, cn } from '../utils/ui';

const POLL_INTERVAL_MS = 1500;
const MIN_PROGRESS_PERCENT = 5;
const BYTES_PER_KB = 1024;
const ACTIVE_STATUSES = new Set(['queued', 'processing', 'reindexing']);

interface KnowledgeBasePageProps {
  collections: Collection[];
  activeCollectionId: string;
  onSelectCollection: (id: string) => void;
  onRefreshCollections: () => Promise<void>;
}

const DocumentStatusCell: React.FC<{
  doc: DocumentItem;
  progress?: DocumentProgress;
}> = ({ doc, progress }) => {
  if (ACTIVE_STATUSES.has(doc.status)) {
    const percent = progress?.percent ?? 0;
    const barWidth = Math.max(percent, MIN_PROGRESS_PERCENT);
    const label =
      progress?.message ||
      (doc.status === 'reindexing'
        ? 'กำลัง Re-index (ใช้งานเวอร์ชันเดิมได้อยู่)'
        : doc.status === 'queued'
          ? 'อยู่ในคิวประมวลผล'
          : 'กำลังประมวลผล');

    return (
      <div className="w-48 space-y-1.5">
        <div className="flex justify-between gap-2 text-[11px] text-emerald-300">
          <span className="truncate">{label}</span>
          <span className="tabular-nums shrink-0">{percent}%</span>
        </div>
        <div className="h-1.5 bg-white/[0.08] rounded-full overflow-hidden">
          <div
            className="h-full rounded-full bg-gradient-to-r from-blue-500 to-emerald-400 transition-[width] duration-300 motion-reduce:transition-none"
            style={{ width: `${barWidth}%` }}
          />
        </div>
      </div>
    );
  }

  if (doc.status === 'pending_review') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-500/12 border border-amber-400/30 text-[11px] font-medium text-amber-300">
        <span
          aria-hidden="true"
          className="w-1.5 h-1.5 rounded-full bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.75)]"
        />
        <span>รอตรวจสอบ</span>
      </span>
    );
  }

  if (doc.status === 'ready') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/12 border border-emerald-400/30 text-[11px] font-medium text-emerald-300">
        <span
          aria-hidden="true"
          className="w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]"
        />
        <span>พร้อมใช้งาน</span>
      </span>
    );
  }

  return (
    <span
      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-red-500/12 border border-red-400/30 text-[11px] font-medium text-red-300"
      title={doc.error_message ?? ''}
    >
      <span
        aria-hidden="true"
        className="w-1.5 h-1.5 rounded-full bg-red-400 shadow-[0_0_8px_rgba(248,113,113,0.75)]"
      />
      <span>ล้มเหลว</span>
    </span>
  );
};

interface DocumentTableRowProps {
  doc: DocumentItem;
  progress?: DocumentProgress;
  onPreview: (doc: DocumentItem) => void;
  onReindex: (docId: string) => void;
  onDelete: (doc: DocumentItem) => void;
}

const DocumentTableRow: React.FC<DocumentTableRowProps> = ({
  doc,
  progress,
  onPreview,
  onReindex,
  onDelete,
}) => {
  const isActive = ACTIVE_STATUSES.has(doc.status);
  const sizeKb = (doc.file_size_bytes / BYTES_PER_KB).toFixed(1);

  return (
    <tr className="hover:bg-white/[0.03] transition-colors">
      <td className="px-5 py-3.5 text-slate-100 font-medium">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-full bg-white/[0.06] border border-white/[0.08] flex items-center justify-center shrink-0">
            <FileIcon className="w-3.5 h-3.5 text-emerald-300" />
          </div>
          <span className="truncate max-w-xs">{doc.filename}</span>
        </div>
      </td>
      <td className="px-4 py-3.5">
        <DocumentStatusCell doc={doc} progress={progress} />
      </td>
      <td className="px-4 py-3.5 text-slate-300 tabular-nums">{doc.page_count}</td>
      <td className="px-4 py-3.5 text-slate-300 tabular-nums">{doc.chunk_count}</td>
      <td className="px-4 py-3.5 text-slate-400 tabular-nums">{sizeKb} KB</td>
      <td className="px-5 py-3.5 text-right">
        <div className="inline-flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onPreview(doc)}
            disabled={isActive || doc.page_count === 0}
            className={cn(
              'px-2.5 py-1 rounded-full border disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center gap-1 transition-colors cursor-pointer',
              doc.status === 'pending_review'
                ? 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-400/40 text-amber-200 font-medium'
                : 'bg-white/[0.06] hover:bg-white/[0.12] border-white/[0.09] text-slate-200',
              FOCUS_RING
            )}
            title="ตรวจสอบและแก้ไข Markdown เทียบภาพ PDF ต้นฉบับ"
          >
            <EditIcon className="w-3.5 h-3.5" />
            <span>ตรวจสอบ / แก้ไข</span>
          </button>
          {doc.status !== 'pending_review' && (
            <button
              type="button"
              onClick={() => onReindex(doc.id)}
              disabled={isActive || doc.page_count === 0}
              className={cn(
                'px-2.5 py-1 rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.09] disabled:opacity-40 disabled:cursor-not-allowed text-slate-200 inline-flex items-center gap-1 transition-colors cursor-pointer',
                FOCUS_RING
              )}
              title="แบ่ง Chunk และสร้าง Vector Index ใหม่จาก Markdown ที่บันทึกไว้"
            >
              <RefreshIcon className="w-3.5 h-3.5" />
              <span>Re-index</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void api.downloadDocument(doc.id, doc.filename)}
            className={cn(
              'p-1.5 rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.09] text-slate-200 transition-colors cursor-pointer',
              FOCUS_RING
            )}
            title="ดาวน์โหลดไฟล์ PDF ต้นฉบับ"
            aria-label={`ดาวน์โหลด ${doc.filename}`}
          >
            <DownloadIcon className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onDelete(doc)}
            className={cn(
              'p-1.5 rounded-full bg-white/[0.06] hover:bg-red-500/20 border border-white/[0.09] hover:border-red-500/35 text-slate-300 hover:text-red-200 transition-colors cursor-pointer',
              FOCUS_RING
            )}
            title="ลบเอกสาร"
            aria-label={`ลบเอกสาร ${doc.filename}`}
          >
            <TrashIcon className="w-3.5 h-3.5" />
          </button>
        </div>
      </td>
    </tr>
  );
};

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
    const activeDocs = documents.filter((d) => ACTIVE_STATUSES.has(d.status));
    if (activeDocs.length === 0) return;

    const timer = window.setInterval(async () => {
      let needsReload = false;
      const nextProgress: Record<string, DocumentProgress> = {};
      await Promise.all(
        activeDocs.map(async (doc) => {
          try {
            const p = await api.getDocumentProgress(doc.id);
            nextProgress[doc.id] = p;
            if (p.status === 'ready' || p.status === 'failed' || p.status === 'pending_review') {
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
    }, POLL_INTERVAL_MS);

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
    <>
      <AuroraPageShell maxWidthClass="max-w-6xl">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-100 drop-shadow-[0_2px_16px_rgba(16,185,129,0.14)]">
              ฐานความรู้
            </h1>

          </div>
          <form onSubmit={handleCreateCollection} className="flex items-center gap-2">
            <label htmlFor="new-collection-name" className="sr-only">
              ชื่อชุดข้อมูลใหม่
            </label>
            <input
              id="new-collection-name"
              name="collection_name"
              type="text"
              autoComplete="off"
              value={newColName}
              onChange={(e) => setNewColName(e.target.value)}
              placeholder="ชื่อชุดข้อมูลใหม่…"
              className="aurora-input rounded-full px-4 py-2 text-xs placeholder-slate-500 w-48 sm:w-56"
            />
            <button
              type="submit"
              disabled={!newColName.trim()}
              className={cn(
                'px-4 py-2 rounded-full bg-blue-600 hover:bg-blue-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer',
                FOCUS_RING
              )}
            >
              <PlusIcon className="w-3.5 h-3.5" />
              <span>สร้างชุดข้อมูล</span>
            </button>
          </form>
        </div>

        {/* Collection selector bar */}
        <div className="aurora-glass-card rounded-[20px] p-4 flex flex-wrap items-center justify-between gap-3 relative z-20">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs font-medium text-slate-400">ชุดข้อมูลที่ใช้งาน:</span>
            <CollectionSelector
              collections={collections}
              activeCollectionId={activeCollectionId}
              onSelectCollection={onSelectCollection}
              variant="glass"
              placement="bottom"
              align="left"
            />
            {activeCollection && (
              <span className="px-2.5 py-1 rounded-full bg-white/[0.06] border border-white/[0.08] text-[11px] text-slate-300 tabular-nums">
                {activeCollection.document_count} เอกสาร
              </span>
            )}
          </div>
          {activeCollection && activeCollection.slug !== 'general' && (
            <button
              type="button"
              onClick={handleDeleteCollection}
              className={cn(
                'px-3.5 py-1.5 rounded-full border border-red-500/30 bg-red-500/10 hover:bg-red-500/20 text-red-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer',
                FOCUS_RING
              )}
            >
              <TrashIcon className="w-3.5 h-3.5" />
              <span>ลบชุดข้อมูล</span>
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
          className={`aurora-glass-card block border-2 border-dashed rounded-[24px] p-8 text-center cursor-pointer transition-colors focus-within:ring-2 focus-within:ring-emerald-400/60 focus-within:border-emerald-400/50 ${dragOver
            ? 'border-emerald-400/60 bg-emerald-500/[0.07] shadow-[0_0_32px_rgba(16,185,129,0.14)]'
            : 'border-white/[0.14] hover:border-emerald-400/40 hover:bg-white/[0.03]'
            }`}
        >
          <input
            type="file"
            name="pdf_files"
            accept=".pdf,application/pdf"
            multiple
            className="sr-only"
            onChange={(e) => handleUploadFiles(e.target.files)}
          />
          <div className="w-12 h-12 rounded-full bg-white/[0.06] border border-white/[0.10] mx-auto mb-3 flex items-center justify-center">
            <UploadIcon className="w-5 h-5 text-emerald-300" />
          </div>
          <div className="text-sm font-medium text-slate-100">
            {uploading
              ? 'กำลังอัปโหลดไฟล์ PDF เข้าสู่คิวประมวลผล ARQ…'
              : 'ลากไฟล์ PDF มาวางที่นี่ หรือคลิกเพื่อเลือกไฟล์'}
          </div>
          <div className="text-xs text-slate-400 mt-1">
            ประมวลผลแบบอะซิงโครนัส (ขนาดไม่เกิน 50&nbsp;MB ต่อไฟล์)
          </div>
        </label>

        {error && <AlertBanner variant="error">{error}</AlertBanner>}

        {/* Document List Table */}
        <div className="aurora-glass-card rounded-[24px] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-white/[0.08] flex items-center justify-between">
            <span className="text-sm font-semibold text-slate-100 tabular-nums">
              เอกสารทั้งหมด ({documents.length})
            </span>
            <button
              type="button"
              onClick={loadDocuments}
              className={cn(
                'px-3 py-1.5 rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.10] text-xs text-slate-200 inline-flex items-center gap-1.5 transition-colors cursor-pointer',
                FOCUS_RING
              )}
            >
              <RefreshIcon className="w-3.5 h-3.5" />
              <span>รีเฟรช</span>
            </button>
          </div>

          {documents.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-400">
              ยังไม่มีเอกสารในชุดข้อมูลนี้ อัปโหลดไฟล์ PDF ด้านบนเพื่อเริ่มต้น
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="aurora-glass-panel text-slate-400 border-b border-white/[0.08]">
                  <tr>
                    <th className="px-5 py-3 font-medium">เอกสาร</th>
                    <th className="px-4 py-3 font-medium">สถานะและความคืบหน้า</th>
                    <th className="px-4 py-3 font-medium">จำนวนหน้า</th>
                    <th className="px-4 py-3 font-medium">Chunks</th>
                    <th className="px-4 py-3 font-medium">ขนาดไฟล์</th>
                    <th className="px-5 py-3 font-medium text-right">จัดการ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {documents.map((doc) => (
                    <DocumentTableRow
                      key={doc.id}
                      doc={doc}
                      progress={progressMap[doc.id]}
                      onPreview={setPreviewDoc}
                      onReindex={handleReindex}
                      onDelete={handleDeleteDoc}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </AuroraPageShell>

      <OcrPreviewModal
        document={previewDoc}
        onClose={() => setPreviewDoc(null)}
        onSaved={async () => {
          await loadDocuments();
          await onRefreshCollections();
        }}
      />
    </>
  );
};
