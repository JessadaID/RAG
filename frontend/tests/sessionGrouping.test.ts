import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatSession } from '../src/types/index.ts';
import {
  filterSessionsByQuery,
  getSessionGroupKey,
  groupSessionsByDate,
} from '../src/utils/sessionGrouping.ts';

function makeSession(
  id: string,
  title: string,
  updatedAt: string,
  createdAt: string = updatedAt
): ChatSession {
  return {
    id,
    collection_id: 'col-1',
    title,
    model: 'llama-3.3-70b-versatile',
    created_at: createdAt,
    updated_at: updatedAt,
  };
}

test('getSessionGroupKey maps timestamps across local calendar day boundaries', () => {
  const now = new Date(2026, 10, 27, 0, 5, 0); // 2026-11-27 00:05 local time

  const today = new Date(2026, 10, 27, 0, 1, 0).toISOString();
  const yesterdayLate = new Date(2026, 10, 26, 23, 55, 0).toISOString();
  const twoDaysAgo = new Date(2026, 10, 25, 12, 0, 0).toISOString();
  const sevenDaysAgo = new Date(2026, 10, 20, 12, 0, 0).toISOString();
  const eightDaysAgo = new Date(2026, 10, 19, 12, 0, 0).toISOString();
  const thirtyDaysAgo = new Date(2026, 9, 28, 12, 0, 0).toISOString();
  const thirtyOneDaysAgo = new Date(2026, 9, 27, 12, 0, 0).toISOString();

  assert.equal(getSessionGroupKey(today, now), 'today');
  assert.equal(getSessionGroupKey(yesterdayLate, now), 'yesterday');
  assert.equal(getSessionGroupKey(twoDaysAgo, now), 'last7Days');
  assert.equal(getSessionGroupKey(sevenDaysAgo, now), 'last7Days');
  assert.equal(getSessionGroupKey(eightDaysAgo, now), 'last30Days');
  assert.equal(getSessionGroupKey(thirtyDaysAgo, now), 'last30Days');
  assert.equal(getSessionGroupKey(thirtyOneDaysAgo, now), 'older');
  assert.equal(getSessionGroupKey('invalid-date', now), 'older');
});

test('groupSessionsByDate returns Thai buckets in order and omits empty groups', () => {
  const now = new Date(2026, 10, 27, 15, 0, 0);

  assert.deepEqual(groupSessionsByDate([], now), []);

  const sessions: ChatSession[] = [
    makeSession('s-today', 'แชท A', new Date(2026, 10, 27, 10, 0, 0).toISOString()),
    makeSession('s-yesterday', 'แชท C', new Date(2026, 10, 26, 18, 0, 0).toISOString()),
    makeSession('s-7d', 'แชทสัปดาห์นี้', new Date(2026, 10, 23, 9, 0, 0).toISOString()),
    makeSession('s-30d', 'แชทเดือนนี้', new Date(2026, 10, 10, 9, 0, 0).toISOString()),
    makeSession(
      's-older',
      'แชทเก่า',
      '',
      new Date(2026, 8, 1, 9, 0, 0).toISOString()
    ),
  ];

  const grouped = groupSessionsByDate(sessions, now);
  assert.deepEqual(
    grouped.map((g) => ({ key: g.key, label: g.label, ids: g.sessions.map((s) => s.id) })),
    [
      { key: 'today', label: 'วันนี้', ids: ['s-today'] },
      { key: 'yesterday', label: 'เมื่อวาน', ids: ['s-yesterday'] },
      { key: 'last7Days', label: '7 วันที่ผ่านมา', ids: ['s-7d'] },
      { key: 'last30Days', label: '30 วันที่ผ่านมา', ids: ['s-30d'] },
      { key: 'older', label: 'ก่อนหน้านี้', ids: ['s-older'] },
    ]
  );
});

test('filterSessionsByQuery filters Thai and English titles case-insensitively', () => {
  const sessions: ChatSession[] = [
    makeSession('1', 'สรุปรายงานการเงิน Q4', '2026-11-27T10:00:00Z'),
    makeSession('2', 'RAG Architecture Review', '2026-11-27T09:00:00Z'),
    makeSession('3', 'คู่มือพนักงานใหม่', '2026-11-26T10:00:00Z'),
  ];

  assert.equal(filterSessionsByQuery(sessions, '').length, 3);
  assert.equal(filterSessionsByQuery(sessions, '   ').length, 3);
  assert.deepEqual(
    filterSessionsByQuery(sessions, 'การเงิน').map((s) => s.id),
    ['1']
  );
  assert.deepEqual(
    filterSessionsByQuery(sessions, 'rag').map((s) => s.id),
    ['2']
  );
  assert.deepEqual(filterSessionsByQuery(sessions, 'ไม่พบข้อความ'), []);
});
