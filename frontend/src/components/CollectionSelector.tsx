import React, { useEffect, useId, useRef, useState } from 'react';
import type { Collection } from '../types';
import { CheckIcon, ChevronDownIcon, ChevronRightIcon } from './Icons';

const FIRST_INDEX = 0;
const EMPTY_COUNT = 0;
const STEP_NEXT = 1;
const STEP_PREV = -1;

export interface CollectionSelectorProps {
  collections: Collection[];
  activeCollectionId: string;
  onSelectCollection: (id: string) => void;
  disabled?: boolean;
  placement?: 'top' | 'bottom';
  onManageCollections?: () => void;
}

function getCollectionSubtitle(collection: Collection): string {
  const customDescription = collection.description?.trim();
  if (customDescription) return customDescription;
  return collection.document_count > EMPTY_COUNT
    ? 'พร้อมค้นหาและอ้างอิง'
    : 'ยังไม่มีเอกสารในชุดข้อมูล';
}

function getNextOptionIndex(currentIndex: number, delta: number, total: number): number {
  if (total <= EMPTY_COUNT) return FIRST_INDEX;
  return (currentIndex + delta + total) % total;
}

/**
 * Custom upward-opening dark pill collection selector with WAI-ARIA listbox
 * keyboard navigation, left checkmark indicator, subtitle, and document badge.
 */
export const CollectionSelector: React.FC<CollectionSelectorProps> = ({
  collections,
  activeCollectionId,
  onSelectCollection,
  disabled = false,
  placement = 'top',
  onManageCollections,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [focusedIndex, setFocusedIndex] = useState(FIRST_INDEX);

  const listboxId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const footerButtonRef = useRef<HTMLButtonElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const isDisabled = disabled || collections.length === EMPTY_COUNT;
  const open = isOpen && !isDisabled;

  const activeIndex = collections.findIndex((c) => c.id === activeCollectionId);
  const activeCollection =
    activeIndex >= FIRST_INDEX ? collections[activeIndex] : undefined;

  useEffect(() => {
    if (!open) return;

    const handleOutsideMouseDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleOutsideMouseDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideMouseDown);
    };
  }, [open]);

  const openMenu = () => {
    if (isDisabled) return;
    const initialIndex = activeIndex >= FIRST_INDEX ? activeIndex : FIRST_INDEX;
    setFocusedIndex(initialIndex);
    setIsOpen(true);
  };

  const closeMenu = (restoreFocus: boolean) => {
    setIsOpen(false);
    if (restoreFocus) {
      triggerRef.current?.focus();
    }
  };

  const selectCollectionById = (id: string, restoreFocus = true) => {
    onSelectCollection(id);
    closeMenu(restoreFocus);
  };

  const moveFocusToIndex = (nextIndex: number) => {
    setFocusedIndex(nextIndex);
    optionRefs.current[nextIndex]?.scrollIntoView({ block: 'nearest' });
  };

  const handleContainerKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (isDisabled) return;

    if (!open) {
      if (
        event.key === 'ArrowUp' ||
        event.key === 'ArrowDown' ||
        event.key === 'Enter' ||
        event.key === ' '
      ) {
        event.preventDefault();
        openMenu();
      }
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu(true);
      return;
    }

    if (event.key === 'Tab') {
      setIsOpen(false);
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveFocusToIndex(
        getNextOptionIndex(focusedIndex, STEP_NEXT, collections.length)
      );
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveFocusToIndex(
        getNextOptionIndex(focusedIndex, STEP_PREV, collections.length)
      );
      return;
    }

    if (event.key === 'Home') {
      event.preventDefault();
      moveFocusToIndex(FIRST_INDEX);
      return;
    }

    if (event.key === 'End') {
      event.preventDefault();
      moveFocusToIndex(collections.length - 1);
      return;
    }

    if (
      (event.key === 'Enter' || event.key === ' ') &&
      event.target !== footerButtonRef.current
    ) {
      event.preventDefault();
      const target = collections[focusedIndex];
      if (target) {
        selectCollectionById(target.id, true);
      }
    }
  };

  const popoverPlacementClass =
    placement === 'top' ? 'bottom-full right-0 mb-2.5' : 'top-full right-0 mt-2';

  return (
    <div
      ref={containerRef}
      onKeyDown={handleContainerKeyDown}
      className="relative inline-flex items-center"
    >
      <button
        ref={triggerRef}
        type="button"
        disabled={isDisabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label="เลือกชุดข้อมูล"
        onClick={() => (open ? closeMenu(false) : openMenu())}
        className={`inline-flex items-center gap-1.5 rounded-full pl-3 pr-2.5 py-1.5 text-xs font-medium text-slate-100 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${open ? 'bg-[#2a2a2a]' : 'bg-transparent hover:bg-[#2a2a2a]'
          }`}
      >
        <span className="max-w-[160px] truncate">
          {activeCollection?.name ?? 'ไม่มีชุดข้อมูล'}
        </span>
        <ChevronDownIcon
          className={`w-3.5 h-3.5 text-slate-300 shrink-0 transition-transform duration-150 ${open ? 'rotate-180' : ''
            }`}
        />
      </button>

      {open && (
        <div
          className={`absolute ${popoverPlacementClass} z-50 w-72 sm:w-80 rounded-[20px] bg-[#1e1e1e] border border-[#2f2f2f] shadow-2xl shadow-black/60 p-2 animate-popover-up`}
        >
          <div
            id={listboxId}
            role="listbox"
            aria-label="รายการชุดข้อมูล"
            className="max-h-72 overflow-y-auto space-y-0.5"
          >
            {collections.map((collection, index) => {
              const isSelected = collection.id === activeCollectionId;
              const isFocused = index === focusedIndex;

              return (
                <button
                  key={collection.id}
                  ref={(el) => {
                    optionRefs.current[index] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => setFocusedIndex(index)}
                  onClick={() => selectCollectionById(collection.id, true)}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-2xl text-left transition-colors cursor-pointer ${isFocused ? 'bg-[#2a2a2a]' : 'hover:bg-[#2a2a2a]'
                    }`}
                >
                  <span className="w-4 shrink-0 flex items-center justify-center">
                    {isSelected ? (
                      <CheckIcon className="w-4 h-4 text-slate-100" />
                    ) : (
                      <span className="w-4 h-4" aria-hidden="true" />
                    )}
                  </span>

                  <span className="flex-1 min-w-0">
                    <span className="block text-[13px] font-medium text-slate-100 leading-snug truncate">
                      {collection.name}
                    </span>

                  </span>

                  <span className="px-2.5 py-0.5 rounded-full bg-[#2e2e2e] text-[11px] font-medium text-slate-300 shrink-0">
                    {collection.document_count} เอกสาร
                  </span>
                </button>
              );
            })}
          </div>

          {onManageCollections && (
            <div className="mt-1.5 pt-1.5 border-t border-[#2c2c2c]">
              <button
                ref={footerButtonRef}
                type="button"
                onClick={() => {
                  closeMenu(false);
                  onManageCollections();
                }}
                className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl hover:bg-[#2f2f2f] text-[13px] font-medium text-slate-100 transition-colors cursor-pointer"
              >
                <span className="pl-7">จัดการชุดข้อมูล</span>
                <ChevronRightIcon className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
