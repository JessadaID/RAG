const FIRST_INDEX = 0;
const EMPTY_LENGTH = 0;
const LAST_INDEX_OFFSET = 1;

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60 focus-visible:ring-offset-1 focus-visible:ring-offset-[#0f0f0f]';

export const PRESS_FEEDBACK =
  'active:scale-[0.97] transition-[transform,colors,opacity] duration-100 motion-reduce:active:scale-100';

export const APPLE_SPRING_DRAWER = {
  type: 'spring' as const,
  visualDuration: 0.3,
  bounce: 0.08,
};

export const APPLE_SPRING_POPOVER = {
  type: 'spring' as const,
  visualDuration: 0.22,
  bounce: 0.06,
};

export const APPLE_SPRING_CONTROL = {
  type: 'spring' as const,
  visualDuration: 0.24,
  bounce: 0.14,
};

/**
 * Join conditional CSS class strings without introducing external dependencies.
 */
export function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(' ');
}

/**
 * Keep Tab / Shift+Tab keyboard focus trapped inside a modal container.
 */
export function trapFocusInContainer(
  container: HTMLElement | null,
  event: KeyboardEvent
): void {
  if (!container) return;

  const focusable = Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
  );
  if (focusable.length === EMPTY_LENGTH) return;

  const first = focusable[FIRST_INDEX];
  const last = focusable[focusable.length - LAST_INDEX_OFFSET];
  const activeElement = document.activeElement;

  if (event.shiftKey) {
    if (activeElement === first || !container.contains(activeElement)) {
      event.preventDefault();
      last?.focus();
    }
    return;
  }

  if (activeElement === last || !container.contains(activeElement)) {
    event.preventDefault();
    first?.focus();
  }
}

const NUMBER_FORMATTER = new Intl.NumberFormat('th-TH');
const SHORT_DATE_FORMATTER = new Intl.DateTimeFormat('th-TH', {
  day: '2-digit',
  month: 'short',
});
const DATE_TIME_FORMATTER = new Intl.DateTimeFormat('th-TH', {
  dateStyle: 'short',
  timeStyle: 'short',
});

export function formatNumber(value: number): string {
  return NUMBER_FORMATTER.format(value);
}

/**
 * Format an ISO date string (YYYY-MM-DD) safely in local time without UTC shift.
 */
export function formatShortDate(isoDate: string): string {
  const parts = isoDate.split('-').map(Number);
  if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
    const localDate = new Date(parts[0], parts[1] - 1, parts[2]);
    return SHORT_DATE_FORMATTER.format(localDate);
  }
  const parsed = new Date(isoDate);
  return Number.isNaN(parsed.getTime()) ? isoDate : SHORT_DATE_FORMATTER.format(parsed);
}

export function formatDateTime(iso: string | null): string {
  if (!iso) return '-';
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? iso : DATE_TIME_FORMATTER.format(parsed);
}
