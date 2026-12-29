import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { api } from '../api/client';
import { useModal } from '../context/modalContext';
import type { DocumentItem, DocumentPage, DocumentPageUpdateItem } from '../types';
import {
  APPLE_SPRING_CONTROL,
  APPLE_SPRING_POPOVER,
  FOCUS_RING,
  PRESS_FEEDBACK,
  cn,
  trapFocusInContainer,
} from '../utils/ui';
import { CloseIcon } from './Icons';
import { MarkdownRenderer } from './MarkdownRenderer';

type ViewMode = 'split_pdf' | 'split_preview' | 'preview';

const ZOOM_STEPS = [75, 100, 125, 150, 200] as const;

const VIEW_MODE_OPTIONS: ReadonlyArray<{ id: ViewMode; label: string }> = [
  { id: 'split_pdf', label: 'PDF + แก้ไข' },
  { id: 'split_preview', label: 'แก้ไข + พรีวิว' },
  { id: 'preview', label: 'พรีวิวเต็มจอ' },
];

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
  const [viewMode, setViewMode] = useState<ViewMode>('split_pdf');
  const [showPageRail, setShowPageRail] = useState<boolean>(true);
  const [zoomMode, setZoomMode] = useState<'fit' | number>('fit');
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
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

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

  const showPdfPane = viewMode === 'split_pdf';
  const showEditorPane = viewMode === 'split_pdf' || viewMode === 'split_preview';
  const showPreviewPane = viewMode === 'split_preview' || viewMode === 'preview';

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

  const isPendingReview = document.status === 'pending_review';
  const activePageIdx = pages.findIndex((p) => p.page_number === selectedPage);
  const activePage = activePageIdx >= 0 ? pages[activePageIdx] : pages[0];
  const activeContent = activePage
    ? (drafts[activePage.page_number] ?? activePage.markdown_content)
    : '';
  const isActivePageDirty = activePage ? dirtyPageNumbers.has(activePage.page_number) : false;

  const canSave =
    !loading &&
    !saving &&
    pages.length > 0 &&
    hasAnyNonEmptyPage &&
    (isPendingReview || dirtyPageNumbers.size > 0 || document.status === 'failed');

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

  const handleSave = useCallback(async () => {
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
  }, [canSave, dirtyPageNumbers, drafts, document.id, onSaved, onClose]);

  const stepPage = useCallback(
    (delta: number) => {
      if (pages.length === 0) return;
      const current = activePageIdx >= 0 ? activePageIdx : 0;
      const next = Math.max(0, Math.min(pages.length - 1, current + delta));
      setSelectedPage(pages[next].page_number);
    },
    [pages, activePageIdx]
  );

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        void handleRequestClose();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void handleSave();
        return;
      }
      if (event.altKey && event.key === 'ArrowLeft') {
        event.preventDefault();
        stepPage(-1);
        return;
      }
      if (event.altKey && event.key === 'ArrowRight') {
        event.preventDefault();
        stepPage(1);
        return;
      }
      if (event.key === 'Tab') {
        trapFocusInContainer(dialogRef.current, event);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleRequestClose, handleSave, stepPage]);

  useEffect(() => {
    if (dirtyPageNumbers.size === 0) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [dirtyPageNumbers.size]);

  const updateActiveDraft = (nextValue: string) => {
    if (!activePage) return;
    setDrafts((prev) => ({ ...prev, [activePage.page_number]: nextValue }));
  };

  const revertActivePage = () => {
    if (!activePage) return;
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[activePage.page_number];
      return next;
    });
  };

  const insertMarkdownSnippet = (kind: 'h2' | 'bold' | 'list' | 'table') => {
    const el = textareaRef.current;
    if (!el || !activePage) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = activeContent.slice(start, end);
    const scrollTop = el.scrollTop;

    let inserted = '';
    if (kind === 'h2') inserted = `## ${selected || 'หัวข้อ'}`;
    else if (kind === 'bold') inserted = `**${selected || 'ข้อความ'}**`;
    else if (kind === 'list') inserted = `- ${selected || 'รายการ'}`;
    else {
      inserted =
        '\n| หัวข้อ 1 | หัวข้อ 2 |\n| --- | --- |\n| ข้อมูล 1 | ข้อมูล 2 |\n';
    }

    const nextValue = activeContent.slice(0, start) + inserted + activeContent.slice(end);
    updateActiveDraft(nextValue);

    requestAnimationFrame(() => {
      el.focus();
      el.scrollTop = scrollTop;
      const cursor = start + inserted.length;
      el.setSelectionRange(cursor, cursor);
    });
  };

  const stepZoom = (delta: number) => {
    if (zoomMode === 'fit') {
      setZoomMode(delta > 0 ? 125 : 75);
      return;
    }
    const idx = ZOOM_STEPS.indexOf(zoomMode as (typeof ZOOM_STEPS)[number]);
    const currentIdx = idx >= 0 ? idx : 1;
    const nextIdx = Math.max(0, Math.min(ZOOM_STEPS.length - 1, currentIdx + delta));
    setZoomMode(ZOOM_STEPS[nextIdx]);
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
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-[3px] flex items-center justify-center p-2 sm:p-4 overscroll-contain"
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
        className="w-full max-w-[97vw] xl:max-w-[1440px] h-[92vh] rounded-[22px] bg-[#14161c]/95 backdrop-blur-xl border border-white/[0.11] shadow-[0_24px_64px_rgba(0,0,0,0.8),inset_0_1px_0_rgba(255,255,255,0.09)] flex flex-col overflow-hidden overscroll-contain"
      >
        {/* Clean 3-zone Header */}
        <header className="min-h-14 px-4 py-2 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3 shrink-0">
          {/* Left: Page rail toggle, filename, status & page stepper */}
          <div className="min-w-0 flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setShowPageRail((prev) => !prev)}
              aria-pressed={showPageRail}
              title="ซ่อน/แสดงรายการหน้า"
              className={cn(
                'px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer shrink-0',
                showPageRail
                  ? 'bg-white/[0.10] text-slate-100'
                  : 'bg-white/[0.04] text-slate-400 hover:text-slate-200',
                PRESS_FEEDBACK,
                FOCUS_RING
              )}
            >
              หน้า
            </button>

            <div className="min-w-0 flex items-center gap-2">
              <span
                className="text-sm font-semibold text-slate-100 truncate max-w-[180px] sm:max-w-[260px]"
                title={document.filename}
              >
                {document.filename}
              </span>
              {isPendingReview && (
                <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 text-[10px] font-medium text-amber-300 shrink-0">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-400" aria-hidden="true" />
                  รอตรวจสอบ
                </span>
              )}
              {dirtyPageNumbers.size > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-blue-500/15 text-[10px] font-medium text-blue-300 shrink-0 tabular-nums">
                  แก้ {dirtyPageNumbers.size} หน้า
                </span>
              )}
            </div>

            {pages.length > 0 && (
              <div className="hidden sm:inline-flex items-center gap-1 pl-2 ml-1 border-l border-white/[0.08] text-xs text-slate-300 tabular-nums shrink-0">
                <button
                  type="button"
                  disabled={activePageIdx <= 0}
                  onClick={() => stepPage(-1)}
                  title="หน้าก่อนหน้า (Alt+←)"
                  aria-label="หน้าก่อนหน้า"
                  className={cn(
                    'w-6 h-6 rounded-full hover:bg-white/[0.10] disabled:opacity-30 cursor-pointer flex items-center justify-center',
                    PRESS_FEEDBACK,
                    FOCUS_RING
                  )}
                >
                  ←
                </button>
                <span className="px-1 text-[11px]">
                  {activePage?.page_number ?? 1} / {pages.length}
                </span>
                <button
                  type="button"
                  disabled={activePageIdx >= pages.length - 1}
                  onClick={() => stepPage(1)}
                  title="หน้าถัดไป (Alt+→)"
                  aria-label="หน้าถัดไป"
                  className={cn(
                    'w-6 h-6 rounded-full hover:bg-white/[0.10] disabled:opacity-30 cursor-pointer flex items-center justify-center',
                    PRESS_FEEDBACK,
                    FOCUS_RING
                  )}
                >
                  →
                </button>
              </div>
            )}
          </div>

          {/* Center: 3-way sliding spring mode switcher */}
          <div className="inline-flex p-0.5 rounded-full bg-white/[0.05] border border-white/[0.08] text-[11px]">
            {VIEW_MODE_OPTIONS.map((opt) => {
              const active = viewMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setViewMode(opt.id)}
                  className={cn(
                    'relative px-3 py-1 rounded-full font-medium cursor-pointer whitespace-nowrap',
                    active ? 'text-white' : 'text-slate-400 hover:text-slate-200',
                    PRESS_FEEDBACK,
                    FOCUS_RING
                  )}
                >
                  {active && (
                    <motion.span
                      layoutId="ocr-view-mode"
                      transition={APPLE_SPRING_CONTROL}
                      aria-hidden="true"
                      className="absolute inset-0 rounded-full bg-blue-600 shadow-sm"
                    />
                  )}
                  <span className="relative z-10">{opt.label}</span>
                </button>
              );
            })}
          </div>

          {/* Right: Save CTA + Close */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={!canSave}
              title="บันทึก (Ctrl/Cmd + S)"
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
                'p-1.5 rounded-full text-slate-400 hover:text-white hover:bg-white/[0.08] disabled:opacity-40 cursor-pointer',
                PRESS_FEEDBACK,
                FOCUS_RING
              )}
            >
              <CloseIcon className="w-4 h-4" />
            </button>
          </div>
        </header>

        {(saveError || (!loading && pages.length > 0 && !hasAnyNonEmptyPage)) && (
          <div
            role="alert"
            aria-live="assertive"
            className="px-5 py-2 border-b border-red-500/25 bg-red-500/10 text-xs text-red-200"
          >
            {saveError || 'เอกสารต้องมีข้อความที่ไม่ว่างอย่างน้อย 1 หน้าจึงจะบันทึกได้'}
          </div>
        )}

        {/* Body */}
        <div className="flex-1 min-h-0 flex">
          {/* Left: Slim Collapsible Page Rail */}
          {showPageRail && (
            <aside className="w-36 shrink-0 border-r border-white/[0.07] overflow-y-auto overscroll-contain p-2 space-y-1 bg-[#0e1015]/80">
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
                      'w-full text-left px-2.5 py-2 rounded-sm text-xs cursor-pointer transition-colors',
                      selected
                        ? 'bg-white/[0.10] text-white ring-1 ring-emerald-400/35'
                        : 'text-slate-400 hover:bg-white/[0.05] hover:text-slate-200',
                      PRESS_FEEDBACK,
                      FOCUS_RING
                    )}
                  >
                    <div className="font-medium flex items-center justify-between gap-1">
                      <span>หน้า {p.page_number}</span>
                      {isDirty && (
                        <span
                          className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"
                          title="แก้ไขแล้วยังไม่บันทึก"
                        />
                      )}
                    </div>
                    <div className="text-[10px] text-slate-500 flex flex-wrap items-center gap-1 mt-0.5 tabular-nums">
                      <span>{charCount}</span>
                      {p.has_tables && <span className="text-blue-300">ตาราง</span>}
                      {p.has_math && <span className="text-emerald-300">สูตร</span>}
                    </div>
                  </button>
                );
              })}
            </aside>
          )}

          {/* PDF Viewer Pane */}
          {showPdfPane && (
            <section className="hidden md:flex flex-1 min-w-0 flex-col border-r border-white/[0.07] bg-[#0a0c10]">
              <div className="h-10 px-3.5 border-b border-white/[0.06] flex items-center justify-between text-xs text-slate-400 shrink-0">
                <span className="tabular-nums">PDF ต้นฉบับ · หน้า {selectedPage}</span>
                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => stepZoom(-1)}
                    aria-label="ซูมออก"
                    className={cn(
                      'w-6 h-6 rounded-full bg-white/[0.05] hover:bg-white/[0.12] text-slate-200 text-xs cursor-pointer flex items-center justify-center',
                      PRESS_FEEDBACK,
                      FOCUS_RING
                    )}
                  >
                    −
                  </button>
                  <button
                    type="button"
                    onClick={() => setZoomMode(zoomMode === 'fit' ? 125 : 'fit')}
                    title="สลับพอดีกรอบ / 125%"
                    className={cn(
                      'px-2.5 h-6 rounded-full bg-white/[0.05] hover:bg-white/[0.12] text-[11px] text-slate-200 tabular-nums cursor-pointer',
                      PRESS_FEEDBACK,
                      FOCUS_RING
                    )}
                  >
                    {zoomMode === 'fit' ? 'พอดีกรอบ' : `${zoomMode}%`}
                  </button>
                  <button
                    type="button"
                    onClick={() => stepZoom(1)}
                    aria-label="ซูมเข้า"
                    className={cn(
                      'w-6 h-6 rounded-full bg-white/[0.05] hover:bg-white/[0.12] text-slate-200 text-xs cursor-pointer flex items-center justify-center',
                      PRESS_FEEDBACK,
                      FOCUS_RING
                    )}
                  >
                    +
                  </button>
                </div>
              </div>
              <div className="flex-1 overflow-auto overscroll-contain p-4 flex items-start justify-center">
                {imageLoading && (
                  <div className="text-xs text-slate-400 py-12">กำลังเรนเดอร์หน้า PDF…</div>
                )}
                {activeImageError && (
                  <div className="text-xs text-red-400 py-12">{activeImageError}</div>
                )}
                {!imageLoading && !activeImageError && activeImageUrl && (
                  <img
                    src={activeImageUrl}
                    width={1200}
                    height={1600}
                    alt={`หน้า ${selectedPage} ของ ${document.filename}`}
                    style={
                      zoomMode === 'fit' ? undefined : { width: `${zoomMode}%`, maxWidth: 'none' }
                    }
                    className={cn(
                      'h-auto rounded-lg shadow-2xl bg-white',
                      zoomMode === 'fit' && 'max-w-full max-h-full w-auto object-contain'
                    )}
                  />
                )}
              </div>
            </section>
          )}

          {/* Markdown Editor Pane */}
          {showEditorPane && (
            <section
              className={cn(
                'flex-1 min-w-0 flex flex-col bg-[#111318]',
                showPreviewPane && 'border-r border-white/[0.07]'
              )}
            >
              {loading && (
                <div className="p-6 text-sm text-slate-400">กำลังโหลดข้อมูล OCR รายหน้า…</div>
              )}
              {error && <div role="alert" className="p-6 text-sm text-red-400">{error}</div>}
              {!loading && !error && activePage && (
                <>
                  <div className="h-10 px-3.5 border-b border-white/[0.07] flex items-center justify-between gap-2 text-xs shrink-0">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => insertMarkdownSnippet('h2')}
                        title="แทรกหัวข้อ H2"
                        className={cn(
                          'px-2 py-0.5 rounded-md text-[11px] font-medium text-slate-300 hover:text-white hover:bg-white/[0.08] cursor-pointer',
                          PRESS_FEEDBACK,
                          FOCUS_RING
                        )}
                      >
                        H2
                      </button>
                      <button
                        type="button"
                        onClick={() => insertMarkdownSnippet('bold')}
                        title="ตัวหนา"
                        className={cn(
                          'px-2 py-0.5 rounded-md text-[11px] font-bold text-slate-300 hover:text-white hover:bg-white/[0.08] cursor-pointer',
                          PRESS_FEEDBACK,
                          FOCUS_RING
                        )}
                      >
                        B
                      </button>
                      <button
                        type="button"
                        onClick={() => insertMarkdownSnippet('list')}
                        title="รายการ"
                        className={cn(
                          'px-2 py-0.5 rounded-md text-[11px] text-slate-300 hover:text-white hover:bg-white/[0.08] cursor-pointer',
                          PRESS_FEEDBACK,
                          FOCUS_RING
                        )}
                      >
                        • รายการ
                      </button>
                      <button
                        type="button"
                        onClick={() => insertMarkdownSnippet('table')}
                        title="แทรกตาราง Markdown"
                        className={cn(
                          'px-2 py-0.5 rounded-md text-[11px] text-slate-300 hover:text-white hover:bg-white/[0.08] cursor-pointer',
                          PRESS_FEEDBACK,
                          FOCUS_RING
                        )}
                      >
                        ตาราง
                      </button>
                      {isActivePageDirty && (
                        <button
                          type="button"
                          onClick={revertActivePage}
                          className="ml-2 px-2 py-0.5 rounded-full text-[11px] text-amber-300 hover:bg-amber-500/15 cursor-pointer"
                        >
                          คืนค่าหน้านี้
                        </button>
                      )}
                    </div>

                    <span className="text-[11px] text-slate-500 tabular-nums shrink-0 hidden sm:inline">
                      {activeContent.length} ตัว · OCR {activePage.ocr_duration_ms} ms
                    </span>
                  </div>

                  <textarea
                    ref={textareaRef}
                    value={activeContent}
                    onChange={(event) => updateActiveDraft(event.target.value)}
                    spellCheck={false}
                    aria-label={`แก้ไข Markdown หน้า ${activePage.page_number}`}
                    placeholder="พิมพ์หรือแก้ไขข้อความ Markdown ของหน้านี้…"
                    className="flex-1 w-full resize-none bg-[#111318] text-slate-100 text-[13.5px] leading-7 tracking-[0.01em] p-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-400/40"
                  />
                </>
              )}
            </section>
          )}

          {/* Rendered Markdown Preview Pane */}
          {showPreviewPane && (
            <section className="flex-1 min-w-0 flex flex-col bg-[#0f1014]">
              <div className="h-10 px-4 border-b border-white/[0.07] flex items-center justify-between text-[11px] text-slate-400 shrink-0">
                <span>พรีวิว Markdown · หน้า {activePage?.page_number ?? selectedPage}</span>
                {viewMode === 'preview' && isActivePageDirty && (
                  <span className="text-amber-300">มีแก้ไขที่ยังไม่บันทึก</span>
                )}
              </div>
              <div className="flex-1 overflow-y-auto overscroll-contain p-6">
                <div className={cn(viewMode === 'preview' && 'max-w-3xl mx-auto')}>
                  <MarkdownRenderer content={activeContent || '_หน้าว่าง_'} />
                </div>
              </div>
            </section>
          )}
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
