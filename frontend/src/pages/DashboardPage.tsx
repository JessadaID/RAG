import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { api, type AnalyticsQueryParams } from '../api/client';
import { AuroraPageShell } from '../components/AuroraPageShell';
import { DownloadIcon, RefreshIcon } from '../components/Icons';
import { AlertBanner } from '../components/ui/AlertBanner';
import type { DailyTrendPoint, DashboardResponse } from '../types';
import { readQueryParam, replaceQueryParams } from '../utils/appRoute';
import {
  APPLE_SPRING_CONTROL,
  FOCUS_RING,
  PRESS_FEEDBACK,
  cn,
  formatNumber,
  formatShortDate,
} from '../utils/ui';

const PRESETS: ReadonlyArray<{ label: string; days: number }> = [
  { label: 'วันนี้', days: 1 },
  { label: '7 วัน', days: 7 },
  { label: '30 วัน', days: 30 },
];

const DailyTrendChart: React.FC<{ data: DailyTrendPoint[] }> = ({ data }) => {
  if (data.length === 0) {
    return (
      <div className="py-10 text-center text-xs text-slate-400">ยังไม่มีข้อมูลในช่วงเวลานี้</div>
    );
  }
  const maxReq = Math.max(1, ...data.map((d) => d.requests));
  const width = 760;
  const height = 180;
  const padX = 28;
  const padTop = 16;
  const padBottom = 28;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;
  const barGap = 4;
  const barW = Math.max(6, (plotW - barGap * (data.length - 1)) / data.length);

  return (
    <div className="w-full overflow-x-auto">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full min-w-[420px] h-48">
        <defs>
          <linearGradient id="trendBarGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#34d399" stopOpacity="0.9" />
            <stop offset="100%" stopColor="#3b82f6" stopOpacity="0.55" />
          </linearGradient>
        </defs>
        <line
          x1={padX}
          y1={height - padBottom}
          x2={width - padX}
          y2={height - padBottom}
          stroke="rgba(255,255,255,0.12)"
          strokeWidth="1"
        />
        {data.map((point, idx) => {
          const barH = Math.max(point.requests > 0 ? 4 : 0, (point.requests / maxReq) * plotH);
          const x = padX + idx * (barW + barGap);
          const y = height - padBottom - barH;
          const showLabel =
            data.length <= 14 || idx === 0 || idx === data.length - 1 || idx % Math.ceil(data.length / 8) === 0;
          return (
            <g key={point.date}>
              <title>
                {`${point.date}\nคำถาม: ${formatNumber(point.requests)}\nTokens: ${formatNumber(point.total_tokens)}\nความเร็วเฉลี่ย: ${formatNumber(point.avg_latency_ms)} ms\nGuard Blocked: ${formatNumber(point.guard_blocked)}\nNo-Context: ${formatNumber(point.no_context)}`}
              </title>
              <rect
                x={x}
                y={y}
                width={barW}
                height={barH}
                rx={Math.min(6, barW / 2)}
                fill="url(#trendBarGrad)"
              />
              {showLabel && (
                <text
                  x={x + barW / 2}
                  y={height - 10}
                  textAnchor="middle"
                  fill="rgba(148,163,184,0.85)"
                  fontSize="10"
                >
                  {formatShortDate(point.date)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
};

function parseInitialDaysPreset(): number | null {
  const raw = readQueryParam('days');
  if (raw === 'custom') return null;
  const parsed = Number(raw);
  if (parsed === 1 || parsed === 7 || parsed === 30) return parsed;
  return 7;
}

export const DashboardPage: React.FC = () => {
  const [daysPreset, setDaysPreset] = useState<number | null>(() => parseInitialDaysPreset());
  const [dateFrom, setDateFrom] = useState(() => readQueryParam('from'));
  const [dateTo, setDateTo] = useState(() => readQueryParam('to'));
  const [systemFilter, setSystemFilter] = useState(() => readQueryParam('system'));
  const [branchFilter, setBranchFilter] = useState(() => readQueryParam('branch'));
  const [collectionFilter, setCollectionFilter] = useState(() => readQueryParam('collection'));
  const [sourceFilter, setSourceFilter] = useState(() => readQueryParam('source'));

  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    replaceQueryParams({
      days: daysPreset === null ? 'custom' : daysPreset === 7 ? null : String(daysPreset),
      from: daysPreset === null ? dateFrom || null : null,
      to: daysPreset === null ? dateTo || null : null,
      system: systemFilter || null,
      branch: branchFilter || null,
      collection: collectionFilter || null,
      source: sourceFilter || null,
    });
  }, [daysPreset, dateFrom, dateTo, systemFilter, branchFilter, collectionFilter, sourceFilter]);

  useEffect(() => {
    const handlePopState = () => {
      setDaysPreset(parseInitialDaysPreset());
      setDateFrom(readQueryParam('from'));
      setDateTo(readQueryParam('to'));
      setSystemFilter(readQueryParam('system'));
      setBranchFilter(readQueryParam('branch'));
      setCollectionFilter(readQueryParam('collection'));
      setSourceFilter(readQueryParam('source'));
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const queryParams: AnalyticsQueryParams = useMemo(() => {
    const p: AnalyticsQueryParams = {};
    if (daysPreset !== null) {
      p.days = daysPreset;
    } else if (dateFrom && dateTo) {
      p.date_from = dateFrom;
      p.date_to = dateTo;
    } else {
      p.days = 7;
    }
    if (systemFilter) p.system_name = systemFilter;
    if (branchFilter) p.branch = branchFilter;
    if (collectionFilter) p.collection_id = collectionFilter;
    if (sourceFilter) p.source = sourceFilter;
    return p;
  }, [daysPreset, dateFrom, dateTo, systemFilter, branchFilter, collectionFilter, sourceFilter]);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getAnalyticsDashboard(queryParams);
      setData(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [queryParams]);

  useEffect(() => {
    let cancelled = false;
    api
      .getAnalyticsDashboard(queryParams)
      .then((res) => {
        if (!cancelled) {
          setData(res);
          setError(null);
        }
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
  }, [queryParams]);

  const maxSystemTokens = Math.max(1, ...(data?.by_system.map((s) => s.total_tokens) ?? [1]));

  return (
    <AuroraPageShell maxWidthClass="max-w-6xl">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-100 drop-shadow-[0_2px_16px_rgba(16,185,129,0.14)]">
            แดชบอร์ดรายงานการใช้งาน
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            ภาพรวมความเร็วในการตอบ, Token แต่ละระบบ, เอกสารยอดนิยม, การใช้งานตามสาขา/พนักงาน และอัตราติด Guardrail
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              api.downloadAnalyticsCsv(queryParams).catch((err: Error) => setError(err.message));
            }}
            className={cn(
              'px-4 py-2 rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.10] text-slate-100 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer',
              PRESS_FEEDBACK,
              FOCUS_RING
            )}
          >
            <DownloadIcon className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </button>
          <button
            type="button"
            onClick={() => void loadDashboard()}
            disabled={loading}
            className={cn(
              'px-4 py-2 rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.10] disabled:opacity-50 text-slate-100 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer',
              PRESS_FEEDBACK,
              FOCUS_RING
            )}
          >
            <RefreshIcon className={cn('w-3.5 h-3.5', loading && 'animate-spin motion-reduce:animate-none')} />
            <span>รีเฟรช</span>
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="aurora-glass-card rounded-[22px] p-4 flex flex-wrap items-center gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          {PRESETS.map((preset) => (
            <button
              key={preset.days}
              type="button"
              aria-pressed={daysPreset === preset.days}
              onClick={() => setDaysPreset(preset.days)}
              className={cn(
                'relative px-3 py-1.5 rounded-full border cursor-pointer',
                daysPreset === preset.days
                  ? 'border-emerald-400/40 text-emerald-200'
                  : 'bg-white/[0.04] border-white/[0.08] text-slate-300 hover:bg-white/[0.08]',
                PRESS_FEEDBACK,
                FOCUS_RING
              )}
            >
              {daysPreset === preset.days && (
                <motion.span
                  layoutId="dashboard-preset-pill"
                  transition={APPLE_SPRING_CONTROL}
                  aria-hidden="true"
                  className="absolute inset-0 rounded-full bg-emerald-500/20"
                />
              )}
              <span className="relative z-10">{preset.label}</span>
            </button>
          ))}
          <button
            type="button"
            aria-pressed={daysPreset === null}
            onClick={() => setDaysPreset(null)}
            className={cn(
              'relative px-3 py-1.5 rounded-full border cursor-pointer',
              daysPreset === null
                ? 'border-emerald-400/40 text-emerald-200'
                : 'bg-white/[0.04] border-white/[0.08] text-slate-300 hover:bg-white/[0.08]',
              PRESS_FEEDBACK,
              FOCUS_RING
            )}
          >
            {daysPreset === null && (
              <motion.span
                layoutId="dashboard-preset-pill"
                transition={APPLE_SPRING_CONTROL}
                aria-hidden="true"
                className="absolute inset-0 rounded-full bg-emerald-500/20"
              />
            )}
            <span className="relative z-10">กำหนดเอง</span>
          </button>
        </div>

        {daysPreset === null && (
          <div className="flex items-center gap-2">
            <input
              type="date"
              name="date_from"
              aria-label="วันที่เริ่มต้น"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="aurora-input rounded-xl px-2.5 py-1.5 text-xs"
            />
            <span className="text-slate-500">ถึง</span>
            <input
              type="date"
              name="date_to"
              aria-label="วันที่สิ้นสุด"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="aurora-input rounded-xl px-2.5 py-1.5 text-xs"
            />
          </div>
        )}

        <select
          name="system_name"
          aria-label="กรองตามระบบ"
          value={systemFilter}
          onChange={(e) => setSystemFilter(e.target.value)}
          className="aurora-input rounded-xl px-3 py-1.5 text-xs"
        >
          <option value="" className="bg-[#171a21]">ทุกระบบ</option>
          {(data?.filter_options.systems ?? []).map((s) => (
            <option key={s} value={s} className="bg-[#171a21]">{s}</option>
          ))}
        </select>

        <select
          name="branch"
          aria-label="กรองตามสาขา"
          value={branchFilter}
          onChange={(e) => setBranchFilter(e.target.value)}
          className="aurora-input rounded-xl px-3 py-1.5 text-xs"
        >
          <option value="" className="bg-[#171a21]">ทุกสาขา</option>
          <option value="Web UI" className="bg-[#171a21]">Web UI</option>
          {(data?.filter_options.branches ?? []).map((b) => (
            <option key={b} value={b} className="bg-[#171a21]">{b}</option>
          ))}
        </select>

        <select
          name="collection_id"
          aria-label="กรองตามชุดข้อมูล"
          value={collectionFilter}
          onChange={(e) => setCollectionFilter(e.target.value)}
          className="aurora-input rounded-xl px-3 py-1.5 text-xs"
        >
          <option value="" className="bg-[#171a21]">ทุกชุดข้อมูล</option>
          {(data?.filter_options.collections ?? []).map((c) => (
            <option key={c.id} value={c.id} className="bg-[#171a21]">{c.name}</option>
          ))}
        </select>

        <select
          name="source"
          aria-label="กรองตามช่องทาง"
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value)}
          className="aurora-input rounded-xl px-3 py-1.5 text-xs"
        >
          <option value="" className="bg-[#171a21]">ทุกช่องทาง</option>
          <option value="external_api" className="bg-[#171a21]">External API</option>
          <option value="web_ui" className="bg-[#171a21]">Web UI</option>
        </select>
      </div>

      {error && <AlertBanner variant="error">{error}</AlertBanner>}

      {!data && loading && (
        <div role="status" aria-live="polite" className="aurora-glass-card rounded-[24px] p-10 text-center text-sm text-slate-400">
          กำลังโหลดรายงาน…
        </div>
      )}

      {data && (
        <>
          {/* KPI Summary */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="aurora-glass-card rounded-[22px] p-5 space-y-1">
              <div className="text-[11px] text-slate-400">คำถามทั้งหมด</div>
              <div className="text-2xl font-semibold text-slate-100 tabular-nums">
                {formatNumber(data.summary.total_requests)}
              </div>
              <div className="text-[11px] text-slate-400 tabular-nums">
                ผู้ใช้งานไม่ซ้ำ {formatNumber(data.summary.unique_employees)} รหัสพนักงาน
              </div>
            </div>

            <div className="aurora-glass-card rounded-[22px] p-5 space-y-1">
              <div className="text-[11px] text-slate-400">ความเร็วเฉลี่ยการตอบ</div>
              <div className="text-2xl font-semibold text-emerald-300 tabular-nums">
                {formatNumber(data.summary.avg_latency_ms)} <span className="text-xs font-normal">ms</span>
              </div>
              <div className="text-[11px] text-slate-400 tabular-nums">
                P50: {formatNumber(data.summary.p50_latency_ms)}&nbsp;ms | P95: {formatNumber(data.summary.p95_latency_ms)}&nbsp;ms
              </div>
            </div>

            <div className="aurora-glass-card rounded-[22px] p-5 space-y-1">
              <div className="text-[11px] text-slate-400">ปริมาณ Token รวม</div>
              <div className="text-2xl font-semibold text-blue-300 tabular-nums">
                {formatNumber(data.summary.total_tokens)}
              </div>
              <div className="text-[11px] text-slate-400 tabular-nums">
                In: {formatNumber(data.summary.total_prompt_tokens)} | Out:{' '}
                {formatNumber(data.summary.total_completion_tokens)}
              </div>
            </div>

            <div className="aurora-glass-card rounded-[22px] p-5 space-y-1">
              <div className="text-[11px] text-slate-400">อัตราการติด Guardrail</div>
              <div className="text-2xl font-semibold text-amber-300 tabular-nums">
                {data.summary.guard_blocked_rate}%
              </div>
              <div className="text-[11px] text-slate-400 tabular-nums">
                Blocked: {data.summary.guard_blocked_count} | No-Context: {data.summary.no_context_rate}% ({data.summary.no_context_count})
              </div>
            </div>
          </div>

          {/* Daily Trend */}
          <section className="aurora-glass-card rounded-[24px] p-6 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-100">แนวโน้มการใช้งานรายวัน</h2>
              <span className="text-[11px] text-slate-400 tabular-nums">
                {data.date_from} ถึง {data.date_to}
              </span>
            </div>
            <DailyTrendChart data={data.daily_trend} />
          </section>

          {/* Token Usage by System */}
          <section className="aurora-glass-card rounded-[24px] p-6 space-y-4">
            <h2 className="text-sm font-semibold text-slate-100">ปริมาณการใช้ Token แต่ละระบบ</h2>
            {data.by_system.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-400">ยังไม่มีข้อมูล</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="text-[11px] text-slate-400 border-b border-white/[0.08]">
                    <tr>
                      <th className="py-2 pr-4">ระบบ</th>
                      <th className="py-2 pr-4">ช่องทาง</th>
                      <th className="py-2 pr-4 text-right">คำถาม</th>
                      <th className="py-2 pr-4 text-right">Prompt</th>
                      <th className="py-2 pr-4 text-right">Completion</th>
                      <th className="py-2 pr-4 text-right">รวม Token</th>
                      <th className="py-2 pr-4 w-36">สัดส่วน</th>
                      <th className="py-2 text-right">เฉลี่ย (ms)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06]">
                    {data.by_system.map((item) => (
                      <tr key={`${item.system_name}-${item.source}`}>
                        <td className="py-2.5 pr-4 font-medium text-slate-100">{item.system_name}</td>
                        <td className="py-2.5 pr-4 text-slate-400">{item.source}</td>
                        <td className="py-2.5 pr-4 text-right tabular-nums">{formatNumber(item.requests)}</td>
                        <td className="py-2.5 pr-4 text-right tabular-nums text-slate-300">{formatNumber(item.prompt_tokens)}</td>
                        <td className="py-2.5 pr-4 text-right tabular-nums text-slate-300">{formatNumber(item.completion_tokens)}</td>
                        <td className="py-2.5 pr-4 text-right tabular-nums font-medium text-blue-300">{formatNumber(item.total_tokens)}</td>
                        <td className="py-2.5 pr-4">
                          <div className="h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
                            <div
                              className="h-full rounded-full bg-gradient-to-r from-blue-500 to-emerald-400"
                              style={{ width: `${Math.max(4, (item.total_tokens / maxSystemTokens) * 100)}%` }}
                            />
                          </div>
                        </td>
                        <td className="py-2.5 text-right tabular-nums text-slate-300">{item.avg_latency_ms}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Top Documents & Popular Questions */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <section className="aurora-glass-card rounded-[24px] p-6 space-y-3">
              <h2 className="text-sm font-semibold text-slate-100">เอกสารที่ถูกอ้างอิงบ่อยที่สุด</h2>
              {data.top_documents.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-400">ยังไม่มีข้อมูลการอ้างอิง</div>
              ) : (
                <div className="space-y-2">
                  {data.top_documents.map((doc) => (
                    <div
                      key={doc.document_id || doc.filename}
                      className="aurora-glass-panel rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                    >
                      <span className="truncate text-slate-100">{doc.filename}</span>
                      <span className="shrink-0 text-emerald-300 tabular-nums font-medium">
                        {doc.citation_count} ครั้ง
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="aurora-glass-card rounded-[24px] p-6 space-y-3">
              <h2 className="text-sm font-semibold text-slate-100">คำถามยอดฮิต (Top 5)</h2>
              {data.top_questions.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-400">ยังไม่มีข้อมูลคำถาม</div>
              ) : (
                <div className="space-y-2">
                  {data.top_questions.map((q) => (
                    <div
                      key={q.question}
                      className="aurora-glass-panel rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                    >
                      <span className="truncate text-slate-100" title={q.question}>
                        {q.question}
                      </span>
                      <span className="shrink-0 text-blue-300 tabular-nums font-medium">
                        {q.count} ครั้ง
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          {/* Branch Summary & Per-Employee Usage */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <section className="aurora-glass-card rounded-[24px] p-6 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-100">
                  การใช้งานแยกตามสาขา (Top 5)
                </h2>
                <span className="text-[11px] text-slate-400">คลิกสาขาเพื่อกรองข้อมูล</span>
              </div>
              {data.by_branch.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-400">ยังไม่มีข้อมูลสาขา</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="text-[11px] text-slate-400 border-b border-white/[0.08]">
                      <tr>
                        <th className="py-2 pr-3">สาขา</th>
                        <th className="py-2 pr-3 text-right">คำถาม</th>
                        <th className="py-2 pr-3 text-right">พนักงาน</th>
                        <th className="py-2 text-right">Token รวม</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.06]">
                      {data.by_branch.map((b) => (
                        <tr
                          key={b.branch}
                          className={cn(
                            'transition-colors hover:bg-white/[0.04]',
                            branchFilter === b.branch && 'bg-emerald-500/10'
                          )}
                        >
                          <td className="py-2 pr-3">
                            <button
                              type="button"
                              aria-pressed={branchFilter === b.branch}
                              onClick={() =>
                                setBranchFilter((prev) => (prev === b.branch ? '' : b.branch))
                              }
                              className={cn(
                                'text-left font-medium text-slate-100 hover:text-emerald-300 rounded px-1 -mx-1 transition-colors cursor-pointer',
                                FOCUS_RING
                              )}
                            >
                              {b.branch}
                            </button>
                          </td>
                          <td className="py-2 pr-3 text-right tabular-nums">{formatNumber(b.requests)}</td>
                          <td className="py-2 pr-3 text-right tabular-nums">{formatNumber(b.unique_employees)}</td>
                          <td className="py-2 text-right tabular-nums text-blue-300">
                            {formatNumber(b.total_tokens)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="aurora-glass-card rounded-[24px] p-6 space-y-3">
              <h2 className="text-sm font-semibold text-slate-100">การใช้งานต่อพนักงาน (Top 5)</h2>
              {data.by_employee.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-400">ยังไม่มีข้อมูลพนักงาน</div>
              ) : (
                <div className="overflow-x-auto max-h-72 overflow-y-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="text-[11px] text-slate-400 border-b border-white/[0.08]">
                      <tr>
                        <th className="py-2 pr-3">รหัสพนักงาน</th>
                        <th className="py-2 pr-3">สาขา</th>
                        <th className="py-2 pr-3 text-right">คำถาม</th>
                        <th className="py-2 text-right">Token รวม</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.06]">
                      {data.by_employee.map((emp) => (
                        <tr key={`${emp.employee_id}-${emp.branch}`}>
                          <td className="py-2 pr-3 font-mono text-slate-100">{emp.employee_id}</td>
                          <td className="py-2 pr-3 text-slate-400">{emp.branch}</td>
                          <td className="py-2 pr-3 text-right tabular-nums">{formatNumber(emp.requests)}</td>
                          <td className="py-2 text-right tabular-nums text-blue-300">
                            {formatNumber(emp.total_tokens)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>

          {/* Guardrail Breakdown & Knowledge Gap Report */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <section className="aurora-glass-card rounded-[24px] p-6 space-y-3">
              <h2 className="text-sm font-semibold text-slate-100">รายละเอียด Guardrail</h2>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="aurora-glass-panel rounded-xl p-3">
                  <div className="text-[11px] text-slate-400">Prompt Guard Blocked</div>
                  <div className="text-lg font-semibold text-amber-300 tabular-nums">
                    {data.guardrail_breakdown.guard_blocked_rate}% ({data.guardrail_breakdown.guard_blocked_count})
                  </div>
                </div>
                <div className="aurora-glass-panel rounded-xl p-3">
                  <div className="text-[11px] text-slate-400">No-Context Refusal</div>
                  <div className="text-lg font-semibold text-slate-200 tabular-nums">
                    {data.guardrail_breakdown.no_context_rate}% ({data.guardrail_breakdown.no_context_count})
                  </div>
                </div>
              </div>
              {data.guardrail_breakdown.categories.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  {data.guardrail_breakdown.categories.map((cat) => (
                    <div
                      key={cat.category}
                      className="flex items-center justify-between text-xs px-3 py-1.5 rounded-lg bg-white/[0.03]"
                    >
                      <span className="text-slate-200">{cat.category}</span>
                      <span className="text-amber-300 tabular-nums">{cat.count}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="aurora-glass-card rounded-[24px] p-6 space-y-3">
              <h2 className="text-sm font-semibold text-slate-100">
                Knowledge Gap Report (Top 5 คำถามที่หาเอกสารไม่เจอ)
              </h2>
              {data.knowledge_gaps.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-400">
                  ยังไม่พบคำถามที่ติด No-Context Refusal
                </div>
              ) : (
                <div className="space-y-2">
                  {data.knowledge_gaps.map((gap) => (
                    <div
                      key={gap.question}
                      className="aurora-glass-panel rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                    >
                      <span className="truncate text-slate-100" title={gap.question}>
                        {gap.question}
                      </span>
                      <span className="shrink-0 text-amber-300 tabular-nums font-medium">
                        {gap.count} ครั้ง
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </AuroraPageShell>
  );
};
