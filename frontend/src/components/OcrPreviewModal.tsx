import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { api } from '../api/client';
import { useModal } from '../context/modalContext';
import type { DocumentItem, DocumentPage, DocumentPageUpdateItem } from '../types';
import { APPLE_SPRING_POPOVER, FOCUS_RING, PRESS_FEEDBACK, cn, trapFocusInContainer } from '../utils/ui';
import { CloseIcon } from './Icons';
import { MarkdownRenderer } from './MarkdownRenderer';

interface OcrPreviewModalProps {
  document: DocumentItem | null;
  onClose: () => void;
  onSaved?: () => void | Promise<void>;
}

interface OcrEditorDialogProps {
  document: DocumentItem;
  onClose: () => void;
  onSaved?: () => void | Promise<void>;
}

const OcrEditorDialog: React.FC<OcrEditorDialogProps> = ({
  document,
  onClose,
  onSaved,
}) => {
  const modal = useModal();
  const [pages, setPages] = useState<DocumentPage[]>([]);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [selectedPage, setSelectedPage] = useState<number>(1);
  const [rightMode, setRightMode] = useState<'edit' | 'preview'>('edit');
  const [showPdfPane, setShowPdfPane] = useState<boolean>(true);
  const [zoomPdf, setZoomPdf] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [imageUrls, setImageUrls] = useState<Record<number, string>>({});
  const [imageErrorState, setImageErrorState] = useState<{
    page: number;
    message: string;
  } | null>(null);
  const imageCacheRef = useRef<Map<number, string>>(new Map());
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const previousActive = window.document.activeElement as HTMLElement | null;
    closeButtonRef.current?.focus();
    return () => {
      previousActive?.focus?.();
    };
  }, []);

  useEffect(() => {
    const cache = imageCacheRef.current;
    return () => {
      for (const url of cache.values()) {
        URL.revokeObjectURL(url);
      }
      cache.clear();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .getDocumentPages(document.id)
      .then((res) => {
        if (cancelled) return;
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
  }, [document.id]);

  useEffect(() => {
    if (!showPdfPane || pages.length === 0) return;
    if (imageCacheRef.current.has(selectedPage)) return;

    const controller = new AbortController();
    let cancelled = false;

    api
      .fetchDocumentPageImage(document.id, selectedPage, controller.signal)
      .then((blob) => {
        if (cancelled) return;
        const objectUrl = URL.createObjectURL(blob);
        imageCacheRef.current.set(selectedPage, objectUrl);
        setImageUrls((prev) => ({ ...prev, [selectedPage]: objectUrl }));
        setImageErrorState((prev) => (prev?.page === selectedPage ? null : prev));
      })
      .catch((err: Error) => {
        if (cancelled || err.name === 'AbortError') return;
        setImageErrorState({
          page: selectedPage,
          message: err.message || 'ไม่สามารถโหลดภาพหน้า PDF ได้',
        });
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [document.id, selectedPage, showPdfPane, pages.length]);

  const activeImageUrl = imageUrls[selectedPage] ?? null;
  const activeImageError =
    !activeImageUrl && imageErrorState?.page === selectedPage
      ? imageErrorState.message
      : null;
  const imageLoading =
    showPdfPane && pages.length > 0 && !activeImageUrl && !activeImageError;

  const dirtyPageNumbers = useMemo(() => {
    const dirty = new Set<number>();
    for (const p of pages) {
      const draft = drafts[p.page_number];
      if (draft !== undefined && draft !== p.markdown_content) {
        dirty.add(p.page_number);
      }
    }
    return dirty;
  }, [pages, drafts]);

  const hasAnyNonEmptyPage = useMemo(() => {
    if (pages.length === 0) return false;
    return pages.some((p) => {
      const text = drafts[p.page_number] ?? p.markdown_content;
      return text.trim().length > 0;
    });
  }, [pages, drafts]);

  const handleRequestClose = useCallback(async () => {
    if (saving) return;
    if (dirtyPageNumbers.size > 0) {
      const confirmed = await modal.confirm({
        title: 'ละทิ้งการแก้ไขที่ยังไม่บันทึก?',
        description: `คุณมีการแก้ไขค้างอยู่ ${dirtyPageNumbers.size} หน้า ต้องการปิดหน้าต่างโดยไม่บันทึกใช่หรือไม่?`,
        confirmLabel: 'ปิดโดยไม่บันทึก',
        cancelLabel: 'กลับไปแก้ไข',
      });
      if (!confirmed) return;
    }
    onClose();
  }, [saving, dirtyPageNumbers.size, modal, onClose]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        void handleRequestClose();
        return;
      }
      if (event.key === 'Tab') {
        trapFocusInContainer(dialogRef.current, event);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleRequestClose]);

  useEffect(() => {
    if (dirtyPageNumbers.size === 0) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [dirtyPageNumbers.size]);

  const isPendingReview = document.status === 'pending_review';
  const activePage = pages.find((p) => p.page_number === selectedPage) ?? pages[0];
  const activeContent = activePage
    ? (drafts[activePage.page_number] ?? activePage.markdown_content)
    : '';
  const canSave =
    !loading &&
    !saving &&
    pages.length > 0 &&
    hasAnyNonEmptyPage &&
    (isPendingReview || dirtyPageNumbers.size > 0 || document.status === 'failed');

  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    setSaveError(null);
    const changedPages: DocumentPageUpdateItem[] = [];
    for (const pageNumber of dirtyPageNumbers) {
      changedPages.push({
        page_number: pageNumber,
        markdown_content: drafts[pageNumber] ?? '',
      });
    }
    try {
      await api.updateDocumentPages(document.id, changedPages);
      await onSaved?.();
      onClose();
    } catch (err) {
      setSaveError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const saveLabel = saving
    ? 'กำลังบันทึก…'
    : isPendingReview
      ? 'บันทึกและนำเข้า RAG'
      : 'บันทึกและ Re-index';

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          void handleRequestClose();
        }
      }}
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-[3px] flex items-center justify-center p-3 sm:p-4 overscroll-contain"
    >
      <motion.div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={`ตรวจสอบและแก้ไข ${document.filename}`}
        initial={{ opacity: 0, scale: 0.96, y: 10, filter: 'blur(4px)' }}
        animate={{ opacity: 1, scale: 1, y: 0, filter: 'blur(0px)' }}
        exit={{ opacity: 0, scale: 0.97, y: 8, filter: 'blur(4px)' }}
        transition={APPLE_SPRING_POPOVER}
        className="w-full max-w-[95vw] xl:max-w-7xl h-[90vh] rounded-[24px] bg-[#171a21]/92 backdrop-blur-xl border border-white/[0.12] shadow-[0_24px_64px_rgba(0,0,0,0.75),inset_0_1px_0_rgba(255,255,255,0.10)] flex flex-col overflow-hidden overscroll-contain"
      >
        {/* Header */}
        <div className="min-h-16 px-5 py-2.5 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex flex-wrap items-center gap-2">
            <div className="text-sm font-semibold text-slate-100 truncate max-w-xs sm:max-w-md">
              {document.filename}
            </div>
            {isPendingReview && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-400/35 text-[11px] font-medium text-amber-300 shrink-0">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400" aria-hidden="true" />
                รอตรวจสอบ
              </span>
            )}
            {dirtyPageNumbers.size > 0 && (
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-blue-500/15 border border-blue-400/35 text-[11px] font-medium text-blue-300 shrink-0 tabular-nums">
                แก้ไขแล้ว {dirtyPageNumbers.size} หน้า
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowPdfPane((prev) => !prev)}
              className={cn(
                'hidden md:inline-flex px-3 py-1.5 rounded-full border text-xs cursor-pointer',
                PRESS_FEEDBACK,
                showPdfPane
                  ? 'bg-white/[0.10] border-white/[0.18] text-slate-100'
                  : 'bg-white/[0.04] border-white/[0.10] text-slate-300 hover:text-white',
                FOCUS_RING
              )}
            >
              {showPdfPane ? 'ซ่อน PDF' : 'แสดง PDF'}
            </button>

            <div className="flex rounded-full bg-[#0f1116]/80 border border-white/[0.10] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setRightMode('edit')}
                className={cn(
                  'px-3 py-1 rounded-full transition-colors cursor-pointer',
                  rightMode === 'edit'
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-300 hover:text-white',
                  FOCUS_RING
                )}
              >
                แก้ไข Markdown
              </button>
              <button
                type="button"
                onClick={() => setRightMode('preview')}
                className={cn(
                  'px-3 py-1 rounded-full transition-colors cursor-pointer',
                  rightMode === 'preview'
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-300 hover:text-white',
                  FOCUS_RING
                )}
              >
                พรีวิว Markdown
              </button>
            </div>

            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={!canSave}
              className={cn(
                'px-4 py-1.5 rounded-full text-xs font-medium text-white cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed',
                PRESS_FEEDBACK,
                isPendingReview
                  ? 'bg-emerald-600 hover:bg-emerald-500'
                  : 'bg-blue-600 hover:bg-blue-500',
                FOCUS_RING
              )}
            >
              {saveLabel}
            </button>

            <button
              ref={closeButtonRef}
              type="button"
              onClick={() => void handleRequestClose()}
              disabled={saving}
              aria-label="ปิดหน้าต่างตรวจสอบและแก้ไข"
              className={cn(
                'p-1.5 rounded-full text-slate-400 hover:text-slate-100 hover:bg-white/[0.08] disabled:opacity-40 transition-colors cursor-pointer',
                FOCUS_RING
              )}
            >
              <CloseIcon className="w-4 h-4" />
            </button>
          </div>
        </div>

        {(saveError || (!loading && pages.length > 0 && !hasAnyNonEmptyPage)) && (
          <div
            role="alert"
            aria-live="assertive"
            className="px-5 py-2 border-b border-red-500/25 bg-red-500/10 text-xs text-red-200"
          >
            {saveError || 'เอกสารต้องมีข้อความที่ไม่ว่างอย่างน้อย 1 หน้าจึงจะบันทึกได้'}
          </div>
        )}

        {/* 3-Column Body */}
        <div className="flex-1 min-h-0 flex">
          {/* Left: Page List */}
          <div className="w-44 lg:w-48 shrink-0 border-r border-white/[0.08] overflow-y-auto overscroll-contain p-2.5 space-y-1 bg-[#0f1116]/70">
            {pages.map((p) => {
              const selected = p.page_number === selectedPage;
              const isDirty = dirtyPageNumbers.has(p.page_number);
              const charCount = (drafts[p.page_number] ?? p.markdown_content).length;
              return (
                <button
                  key={p.page_number}
                  type="button"
                  onClick={() => setSelectedPage(p.page_number)}
                  className={cn(
                    'w-full text-left px-3 py-2.5 rounded-2xl text-xs border transition-colors cursor-pointer',
                    selected
                      ? 'bg-white/[0.09] border-emerald-400/30 text-white'
                      : 'border-transparent text-slate-400 hover:bg-white/[0.05] hover:text-slate-200',
                    FOCUS_RING
                  )}
                >
                  <div className="font-medium flex items-center justify-between gap-1.5">
                    <span>หน้า {p.page_number}</span>
                    {isDirty && (
                      <span
                        className="w-2 h-2 rounded-full bg-amber-400 shrink-0"
                        title="แก้ไขแล้วยังไม่บันทึก"
                      />
                    )}
                  </div>
                  <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-1.5 mt-1">
                    <span className="tabular-nums">{charCount} ตัวอักษร</span>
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

          {/* Middle: PDF Page Image */}
          {showPdfPane && (
            <div className="hidden md:flex flex-1 min-w-0 flex-col border-r border-white/[0.08] bg-[#0b0d11]">
              <div className="h-10 px-4 border-b border-white/[0.06] flex items-center justify-between text-xs text-slate-400 shrink-0">
                <span>หน้า PDF ต้นฉบับ (หน้า {selectedPage})</span>
                <button
                  type="button"
                  onClick={() => setZoomPdf((prev) => !prev)}
                  className={cn(
                    'px-2.5 py-0.5 rounded-full bg-white/[0.06] hover:bg-white/[0.12] text-[11px] text-slate-200 transition-colors cursor-pointer',
                    FOCUS_RING
                  )}
                >
                  {zoomPdf ? 'พอดีกรอบ' : 'ขยาย'}
                </button>
              </div>
              <div className="flex-1 overflow-auto overscroll-contain p-4 flex items-start justify-center">
                {imageLoading && (
                  <div className="text-xs text-slate-400 py-10">กำลังเรนเดอร์หน้า PDF…</div>
                )}
                {activeImageError && (
                  <div className="text-xs text-red-400 py-10">{activeImageError}</div>
                )}
                {!imageLoading && !activeImageError && activeImageUrl && (
                  <img
                    src={activeImageUrl}
                    width={1200}
                    height={1600}
                    alt={`หน้า ${selectedPage} ของ ${document.filename}`}
                    className={
                      zoomPdf
                        ? 'max-w-none w-[150%] h-auto rounded-lg shadow-lg bg-white'
                        : 'max-w-full max-h-full w-auto h-auto object-contain rounded-lg shadow-lg bg-white'
                    }
                  />
                )}
              </div>
            </div>
          )}

          {/* Right: Markdown Editor / Preview */}
          <div className="flex-1 min-w-0 flex flex-col bg-[#0f0f0f]">
            {loading && (
              <div className="p-6 text-sm text-slate-400">กำลังโหลดข้อมูล OCR รายหน้า…</div>
            )}
            {error && <div role="alert" className="p-6 text-sm text-red-400">{error}</div>}
            {!loading && !error && activePage && (
              <>
                <div className="h-10 px-4 border-b border-white/[0.08] flex items-center justify-between text-xs text-slate-400 shrink-0">
                  <span>
                    หน้า {activePage.page_number} • {activeContent.length} ตัวอักษร
                    {dirtyPageNumbers.has(activePage.page_number) && (
                      <span className="ml-2 text-amber-300">(แก้ไขแล้ว)</span>
                    )}
                  </span>
                  <span className="tabular-nums">
                    เวลา OCR: {activePage.ocr_duration_ms} ms
                  </span>
                </div>
                {rightMode === 'edit' ? (
                  <textarea
                    value={activeContent}
                    onChange={(event) => {
                      const nextValue = event.target.value;
                      setDrafts((prev) => ({
                        ...prev,
                        [activePage.page_number]: nextValue,
                      }));
                    }}
                    spellCheck={false}
                    aria-label={`แก้ไข Markdown หน้า ${activePage.page_number}`}
                    placeholder="พิมพ์หรือแก้ไขข้อความ Markdown ของหน้านี้…"
                    className="flex-1 w-full resize-none bg-[#111318] text-slate-100 font-mono text-xs leading-relaxed p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-400/50"
                  />
                ) : (
                  <div className="flex-1 overflow-y-auto overscroll-contain p-6">
                    <MarkdownRenderer content={activeContent || '_หน้าว่าง_'} />
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
};

export const OcrPreviewModal: React.FC<OcrPreviewModalProps> = ({
  document,
  onClose,
  onSaved,
}) => {
  return createPortal(
    <AnimatePresence>
      {document && (
        <OcrEditorDialog
          key={document.id}
          document={document}
          onClose={onClose}
          onSaved={onSaved}
        />
      )}
    </AnimatePresence>,
    window.document.body
  );
};
