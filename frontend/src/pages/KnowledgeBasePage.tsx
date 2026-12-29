import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { api } from '../api/client';
import { AuroraPageShell } from '../components/AuroraPageShell';
import { CollectionSelector } from '../components/CollectionSelector';
import {
  CloseIcon,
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
import { APPLE_SPRING_POPOVER, FOCUS_RING, PRESS_FEEDBACK, cn } from '../utils/ui';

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
    const scale = Math.max(percent, MIN_PROGRESS_PERCENT) / 100;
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
            className="h-full w-full origin-left rounded-full bg-gradient-to-r from-blue-500 to-emerald-400 transition-transform duration-300 motion-reduce:transition-none"
            style={{ transform: `scaleX(${scale})` }}
          />
        </div>
      </div>
    );
  }

  if (doc.status === 'pending_review') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-500/12 text-[11px] font-medium text-amber-300">
        <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-amber-400" />
        <span>รอตรวจสอบ</span>
      </span>
    );
  }

  if (doc.status === 'ready') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/12 text-[11px] font-medium text-emerald-300">
        <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
        <span>พร้อมใช้งาน</span>
      </span>
    );
  }

  return (
    <span
      className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-red-500/12 text-[11px] font-medium text-red-300"
      title={doc.error_message ?? ''}
    >
      <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-red-400" />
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
      <td className="px-5 py-3 text-slate-100 font-medium">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-full bg-white/[0.06] flex items-center justify-center shrink-0">
            <FileIcon className="w-3.5 h-3.5 text-emerald-300" />
          </div>
          <span className="truncate max-w-xs">{doc.filename}</span>
        </div>
      </td>
      <td className="px-4 py-3">
        <DocumentStatusCell doc={doc} progress={progress} />
      </td>
      <td className="px-4 py-3 text-slate-300 tabular-nums">{doc.page_count}</td>
      <td className="px-4 py-3 text-slate-300 tabular-nums">{doc.chunk_count}</td>
      <td className="px-4 py-3 text-slate-400 tabular-nums">{sizeKb} KB</td>
      <td className="px-5 py-3 text-right">
        <div className="inline-flex items-center gap-1">
          <button
            type="button"
            onClick={() => onPreview(doc)}
            disabled={isActive || doc.page_count === 0}
            className={cn(
              'p-1.5 rounded-full disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer',
              doc.status === 'pending_review'
                ? 'bg-amber-500/15 hover:bg-amber-500/25 text-amber-200'
                : 'text-slate-300 hover:text-white hover:bg-white/[0.08]',
              PRESS_FEEDBACK,
              FOCUS_RING
            )}
            title="ตรวจสอบและแก้ไข Markdown เทียบภาพ PDF ต้นฉบับ"
            aria-label={`ตรวจสอบ ${doc.filename}`}
          >
            <EditIcon className="w-3.5 h-3.5" />
          </button>
          {doc.status !== 'pending_review' && (
            <button
              type="button"
              onClick={() => onReindex(doc.id)}
              disabled={isActive || doc.page_count === 0}
              className={cn(
                'p-1.5 rounded-full text-slate-300 hover:text-white hover:bg-white/[0.08] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer',
                PRESS_FEEDBACK,
                FOCUS_RING
              )}
              title="แบ่ง Chunk และสร้าง Vector Index ใหม่"
              aria-label={`Re-index ${doc.filename}`}
            >
              <RefreshIcon className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => void api.downloadDocument(doc.id, doc.filename)}
            className={cn(
              'p-1.5 rounded-full text-slate-300 hover:text-white hover:bg-white/[0.08] cursor-pointer',
              PRESS_FEEDBACK,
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
              'p-1.5 rounded-full text-slate-400 hover:text-red-400 hover:bg-red-500/12 cursor-pointer',
              PRESS_FEEDBACK,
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
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [progressMap, setProgressMap] = useState<Record<string, DocumentProgress>>({});
  const [createColOpen, setCreateColOpen] = useState(false);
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

  useEffect(() => {
    if (!createColOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setCreateColOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [createColOpen]);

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
      setCreateColOpen(false);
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
      if (fileInputRef.current) fileInputRef.current.value = '';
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
        {/* Compact Unified Header & Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-4 relative z-20">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold tracking-tight text-slate-100 drop-shadow-[0_2px_16px_rgba(16,185,129,0.14)]">
              ฐานความรู้
            </h1>
            <CollectionSelector
              collections={collections}
              activeCollectionId={activeCollectionId}
              onSelectCollection={onSelectCollection}
              variant="glass"
              placement="bottom"
              align="left"
            />
            {activeCollection && activeCollection.slug !== 'general' && (
              <button
                type="button"
                onClick={handleDeleteCollection}
                title={`ลบชุดข้อมูล ${activeCollection.name}`}
                aria-label={`ลบชุดข้อมูล ${activeCollection.name}`}
                className={cn(
                  'p-2 rounded-full text-slate-400 hover:text-red-400 hover:bg-red-500/12 cursor-pointer',
                  PRESS_FEEDBACK,
                  FOCUS_RING
                )}
              >
                <TrashIcon className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setNewColName('');
                setCreateColOpen(true);
              }}
              className={cn(
                'px-3.5 py-2 rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer',
                PRESS_FEEDBACK,
                FOCUS_RING
              )}
            >
              <PlusIcon className="w-3.5 h-3.5" />
              <span>ชุดข้อมูลใหม่</span>
            </button>
            <button
              type="button"
              disabled={!activeCollectionId || uploading}
              onClick={() => fileInputRef.current?.click()}
              className={cn(
                'px-4 py-2 rounded-full bg-blue-600 hover:bg-blue-500 disabled:opacity-45 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer',
                PRESS_FEEDBACK,
                FOCUS_RING
              )}
            >
              <UploadIcon className="w-3.5 h-3.5" />
              <span>{uploading ? 'กำลังอัปโหลด…' : 'อัปโหลด PDF'}</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              name="pdf_files"
              accept=".pdf,application/pdf"
              multiple
              className="sr-only"
              onChange={(e) => void handleUploadFiles(e.target.files)}
            />
          </div>
        </div>

        {/* Slim 1-row Drag & Drop Strip */}
        <label
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            void handleUploadFiles(e.dataTransfer.files);
          }}
          className={cn(
            'flex flex-wrap items-center justify-center h-20 gap-2.5 rounded-2xl border border-dashed px-4 py-3 text-xs cursor-pointer transition-colors',
            dragOver
              ? 'border-emerald-400/70 bg-emerald-500/10 text-emerald-200'
              : 'border-white/[0.12] bg-white/[0.02] hover:bg-white/[0.04] hover:border-emerald-400/35 text-slate-400'
          )}
        >
          <UploadIcon className="w-4 h-4 text-emerald-300 shrink-0" />
          <span>
            {uploading
              ? 'กำลังอัปโหลดไฟล์ PDF เข้าคิวประมวลผล…'
              : 'ลากไฟล์ PDF มาวางที่นี่ หรือคลิกเพื่อเลือกไฟล์ (สูงสุด 50 MB)'}
          </span>
          <input
            type="file"
            accept=".pdf,application/pdf"
            multiple
            className="sr-only"
            onChange={(e) => void handleUploadFiles(e.target.files)}
          />
        </label>

        {error && <AlertBanner variant="error">{error}</AlertBanner>}

        {/* Document List Table */}
        <div className="aurora-glass-card rounded-[22px] overflow-hidden">
          <div className="px-5 py-3 border-b border-white/[0.08] flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-300 uppercase tracking-wider tabular-nums">
              เอกสารทั้งหมด ({documents.length})
            </span>
            <button
              type="button"
              onClick={loadDocuments}
              className={cn(
                'px-3 py-1 rounded-full bg-white/[0.05] hover:bg-white/[0.10] text-xs text-slate-300 hover:text-slate-100 inline-flex items-center gap-1.5 cursor-pointer',
                PRESS_FEEDBACK,
                FOCUS_RING
              )}
            >
              <RefreshIcon className="w-3.5 h-3.5" />
              <span>รีเฟรช</span>
            </button>
          </div>

          {documents.length === 0 ? (
            <div className="p-12 text-center text-xs text-slate-400">
              ยังไม่มีเอกสารในชุดข้อมูลนี้ — กด &ldquo;อัปโหลด PDF&rdquo; หรือลากไฟล์มาวางด้านบน
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="text-slate-400 border-b border-white/[0.06]">
                  <tr>
                    <th className="px-5 py-2.5 font-medium">เอกสาร</th>
                    <th className="px-4 py-2.5 font-medium">สถานะ</th>
                    <th className="px-4 py-2.5 font-medium">หน้า</th>
                    <th className="px-4 py-2.5 font-medium">Chunks</th>
                    <th className="px-4 py-2.5 font-medium">ขนาด</th>
                    <th className="px-5 py-2.5 font-medium text-right">จัดการ</th>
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

      {/* Create Collection Modal */}
      {createPortal(
        <AnimatePresence>
          {createColOpen && (
            <motion.div
              key="create-col-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) setCreateColOpen(false);
              }}
              className="fixed inset-0 z-50 bg-black/65 backdrop-blur-[3px] flex items-center justify-center p-4"
              role="dialog"
              aria-modal="true"
              aria-labelledby="create-col-title"
            >
              <motion.form
                key="create-col-dialog"
                onSubmit={handleCreateCollection}
                initial={{ opacity: 0, scale: 0.95, y: 8, filter: 'blur(4px)' }}
                animate={{ opacity: 1, scale: 1, y: 0, filter: 'blur(0px)' }}
                exit={{ opacity: 0, scale: 0.96, y: 6, filter: 'blur(4px)' }}
                transition={APPLE_SPRING_POPOVER}
                className="w-full max-w-sm rounded-[24px] bg-[#171a21]/92 backdrop-blur-xl border border-white/[0.12] p-6 space-y-4 shadow-[0_24px_64px_rgba(0,0,0,0.75),inset_0_1px_0_rgba(255,255,255,0.10)]"
              >
                <div className="flex items-center justify-between gap-2">
                  <h2 id="create-col-title" className="text-sm font-semibold text-slate-100">
                    สร้างชุดข้อมูลใหม่
                  </h2>
                  <button
                    type="button"
                    onClick={() => setCreateColOpen(false)}
                    aria-label="ปิดหน้าต่าง"
                    className={cn(
                      'p-1.5 rounded-full text-slate-400 hover:text-white hover:bg-white/[0.08] cursor-pointer',
                      PRESS_FEEDBACK,
                      FOCUS_RING
                    )}
                  >
                    <CloseIcon className="w-4 h-4" />
                  </button>
                </div>

                <div>
                  <label htmlFor="new-collection-name" className="block text-xs font-medium text-slate-300 mb-1.5">
                    ชื่อชุดข้อมูล
                  </label>
                  <input
                    id="new-collection-name"
                    name="collection_name"
                    type="text"
                    autoComplete="off"
                    autoFocus
                    value={newColName}
                    onChange={(e) => setNewColName(e.target.value)}
                    placeholder="เช่น นโยบาย HR, คู่มือ IT"
                    className="aurora-input w-full rounded-xl px-3.5 py-2 text-xs"
                    required
                  />
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setCreateColOpen(false)}
                    className={cn(
                      'px-4 py-2 rounded-full bg-white/[0.06] hover:bg-white/[0.10] text-slate-200 text-xs font-medium cursor-pointer',
                      PRESS_FEEDBACK,
                      FOCUS_RING
                    )}
                  >
                    ยกเลิก
                  </button>
                  <button
                    type="submit"
                    disabled={!newColName.trim()}
                    className={cn(
                      'px-5 py-2 rounded-full bg-blue-600 hover:bg-blue-500 disabled:opacity-45 text-white text-xs font-medium cursor-pointer',
                      PRESS_FEEDBACK,
                      FOCUS_RING
                    )}
                  >
                    สร้างชุดข้อมูล
                  </button>
                </div>
              </motion.form>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body
      )}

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
