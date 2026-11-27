import type { ChatSession } from '../types';

export type SessionDateGroupKey =
  | 'today'
  | 'yesterday'
  | 'last7Days'
  | 'last30Days'
  | 'older';

export interface SessionGroup {
  key: SessionDateGroupKey;
  label: string;
  sessions: ChatSession[];
}

const MS_PER_DAY = 86_400_000;
const PREVIOUS_7_DAYS_LIMIT = 7;
const PREVIOUS_30_DAYS_LIMIT = 30;

const GROUP_DEFINITIONS: ReadonlyArray<{ key: SessionDateGroupKey; label: string }> = [
  { key: 'today', label: 'วันนี้' },
  { key: 'yesterday', label: 'เมื่อวาน' },
  { key: 'last7Days', label: '7 วันที่ผ่านมา' },
  { key: 'last30Days', label: '30 วันที่ผ่านมา' },
  { key: 'older', label: 'ก่อนหน้านี้' },
];

function startOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/**
 * Filter chat sessions by a case-insensitive title search query.
 */
export function filterSessionsByQuery(
  sessions: ChatSession[],
  query: string
): ChatSession[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return sessions;
  return sessions.filter((session) =>
    session.title.toLowerCase().includes(normalized)
  );
}

/**
 * Map an ISO timestamp to its Thai calendar-day bucket relative to `now`.
 */
export function getSessionGroupKey(
  isoTimestamp: string,
  now: Date = new Date()
): SessionDateGroupKey {
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) return 'older';

  const diffDays = Math.floor(
    (startOfLocalDay(now) - startOfLocalDay(parsed)) / MS_PER_DAY
  );

  if (diffDays <= 0) return 'today';
  if (diffDays === 1) return 'yesterday';
  if (diffDays <= PREVIOUS_7_DAYS_LIMIT) return 'last7Days';
  if (diffDays <= PREVIOUS_30_DAYS_LIMIT) return 'last30Days';
  return 'older';
}

/**
 * Group chat sessions into chronological Thai date buckets, omitting empty groups.
 */
export function groupSessionsByDate(
  sessions: ChatSession[],
  now: Date = new Date()
): SessionGroup[] {
  if (sessions.length === 0) return [];

  const buckets: Record<SessionDateGroupKey, ChatSession[]> = {
    today: [],
    yesterday: [],
    last7Days: [],
    last30Days: [],
    older: [],
  };

  for (const session of sessions) {
    const timestamp = session.updated_at || session.created_at;
    const key = getSessionGroupKey(timestamp, now);
    buckets[key].push(session);
  }

  return GROUP_DEFINITIONS.filter((def) => buckets[def.key].length > 0).map(
    (def) => ({
      key: def.key,
      label: def.label,
      sessions: buckets[def.key],
    })
  );
}
