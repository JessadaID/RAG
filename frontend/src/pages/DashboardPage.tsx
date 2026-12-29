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
  formatDateTime,
  formatNumber,
  formatShortDate,
} from '../utils/ui';

type ChartMetric = 'requests' | 'tokens' | 'latency';
type RightPanelTab = 'gaps' | 'guardrail';
type ContentTab = 'docs' | 'questions';
type OrgTab = 'branches' | 'employees';

const PRESETS: ReadonlyArray<{ label: string; days: number }> = [
  { label: 'วันนี้', days: 1 },
  { label: '7 วัน', days: 7 },
  { label: '30 วัน', days: 30 },
];

const METRIC_META: Record<
  ChartMetric,
  { label: string; stroke: string; gradStart: string; gradEnd: string; unit: string }
> = {
  requests: {
    label: 'คำถาม',
    stroke: '#34d399',
    gradStart: 'rgba(52, 211, 153, 0.32)',
    gradEnd: 'rgba(52, 211, 153, 0.0)',
    unit: 'ครั้ง',
  },
  tokens: {
    label: 'Tokens',
    stroke: '#60a5fa',
    gradStart: 'rgba(96, 165, 250, 0.32)',
    gradEnd: 'rgba(96, 165, 250, 0.0)',
    unit: 'tokens',
  },
  latency: {
    label: 'ความเร็ว',
    stroke: '#a78bfa',
    gradStart: 'rgba(167, 139, 250, 0.30)',
    gradEnd: 'rgba(167, 139, 250, 0.0)',
    unit: 'ms',
  },
};

function getMetricValue(point: DailyTrendPoint, metric: ChartMetric): number {
  if (metric === 'tokens') return point.total_tokens;
  if (metric === 'latency') return point.avg_latency_ms;
  return point.requests;
}

function buildClampedSmoothPath(
  pts: Array<{ x: number; y: number }>,
  minY: number,
  maxY: number
): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y}`;
  const clamp = (v: number) => Math.min(maxY, Math.max(minY, v));
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const dx = (p1.x - p0.x) * 0.42;
    const cp1y = clamp(p0.y);
    const cp2y = clamp(p1.y);
    d += ` C ${p0.x + dx} ${cp1y}, ${p1.x - dx} ${cp2y}, ${p1.x} ${p1.y}`;
  }
  return d;
}

function formatCompactAxis(val: number): string {
  if (val >= 1000000) return `${(val / 1000000).toFixed(1)}M`;
  if (val >= 1000) return `${(val / 1000).toFixed(val >= 10000 ? 0 : 1)}k`;
  return String(Math.round(val));
}

function formatBucketTick(bucket: string, granularity: 'day' | 'hour'): string {
  if (granularity === 'hour') {
    const match = bucket.match(/T(\d{2}:\d{2})/);
    return match ? match[1] : bucket;
  }
  return formatShortDate(bucket);
}

function formatBucketTooltipTitle(bucket: string, granularity: 'day' | 'hour'): string {
  if (granularity === 'hour') {
    const match = bucket.match(/T(\d{2}):/);
    if (match) return `${match[1]}:00 – ${match[1]}:59`;
  }
  return `${formatShortDate(bucket)} (${bucket})`;
}

const DailyTrendLineChart: React.FC<{
  data: DailyTrendPoint[];
  metric: ChartMetric;
  granularity: 'day' | 'hour';
}> = ({ data, metric, granularity }) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const meta = METRIC_META[metric];

  if (data.length === 0) {
    return (
      <div className="py-14 text-center text-xs text-slate-400">
        ยังไม่มีข้อมูลในช่วงเวลานี้
      </div>
    );
  }

  const width = 760;
  const height = 224;
  const padLeft = 46;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 30;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const plotBottom = padTop + plotH;

  const primaryValues = data.map((d) => getMetricValue(d, metric));
  const issueValues = data.map((d) => d.no_context + d.guard_blocked);
  const ttftValues = data.map((d) => d.avg_ttft_ms ?? 0);
  const showIssueLine = metric === 'requests' && issueValues.some((v) => v > 0);
  const showTtftLine = metric === 'latency' && ttftValues.some((v) => v > 0);

  const rawMax = Math.max(
    1,
    ...primaryValues,
    ...(showIssueLine ? issueValues : []),
    ...(showTtftLine ? ttftValues : [])
  );
  const maxVal = rawMax <= 4 ? Math.ceil(rawMax) : Math.ceil((rawMax * 1.12) / 2) * 2;

  const getX = (idx: number) =>
    data.length === 1
      ? padLeft + plotW / 2
      : padLeft + (idx / (data.length - 1)) * plotW;

  const getY = (val: number) =>
    plotBottom - Math.min(1, Math.max(0, val / maxVal)) * plotH;

  const pts = data.map((point, idx) => ({
    x: getX(idx),
    y: getY(getMetricValue(point, metric)),
    point,
    val: getMetricValue(point, metric),
  }));

  const issuePts = data.map((point, idx) => ({
    x: getX(idx),
    y: getY(point.no_context + point.guard_blocked),
  }));

  const ttftPts = data.map((point, idx) => ({
    x: getX(idx),
    y: getY(point.avg_ttft_ms ?? 0),
  }));

  const linePath = buildClampedSmoothPath(pts, padTop, plotBottom);
  const areaPath =
    pts.length > 1
      ? `${linePath} L ${pts[pts.length - 1].x} ${plotBottom} L ${pts[0].x} ${plotBottom} Z`
      : '';
  const issuePath = showIssueLine
    ? buildClampedSmoothPath(issuePts, padTop, plotBottom)
    : '';
  const ttftPath = showTtftLine
    ? buildClampedSmoothPath(ttftPts, padTop, plotBottom)
    : '';

  const yTicks = [0, maxVal / 2, maxVal];
  const hovered = hoveredIdx !== null ? pts[hoveredIdx] : null;
  const gradId = `trendAreaGrad-${metric}`;

  // Flip tooltip horizontally when near the right edge so it never clips.
  const tooltipLeftPct = hovered ? (hovered.x / width) * 100 : 50;
  const tooltipAlignRight = tooltipLeftPct > 72;
  const tooltipAlignLeft = tooltipLeftPct < 18;

  const hitWidth = data.length === 1 ? plotW : plotW / Math.max(1, data.length - 1);

  return (
    <div className="relative w-full" onMouseLeave={() => setHoveredIdx(null)}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-56 select-none overflow-visible"
        role="img"
        aria-label={`กราฟเส้นแนวโน้ม${meta.label}รายวัน`}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={meta.gradStart} />
            <stop offset="100%" stopColor={meta.gradEnd} />
          </linearGradient>
        </defs>

        {/* Horizontal dashed gridlines & Y ticks */}
        {yTicks.map((tick, idx) => {
          const y = getY(tick);
          return (
            <g key={idx}>
              <line
                x1={padLeft}
                y1={y}
                x2={width - padRight}
                y2={y}
                stroke={idx === 0 ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.06)'}
                strokeDasharray={idx === 0 ? undefined : '4 4'}
                strokeWidth="1"
              />
              <text
                x={padLeft - 8}
                y={y + 3.5}
                textAnchor="end"
                fill="rgba(148,163,184,0.75)"
                fontSize="10"
              >
                {formatCompactAxis(tick)}
              </text>
            </g>
          );
        })}

        {/* Area fill */}
        {areaPath && <path d={areaPath} fill={`url(#${gradId})`} />}

        {/* Secondary dashed line for Guard/No-Context issues */}
        {issuePath && (
          <path
            d={issuePath}
            fill="none"
            stroke="#f59e0b"
            strokeWidth="1.75"
            strokeDasharray="4 4"
            strokeLinecap="round"
            opacity="0.85"
          />
        )}

        {/* Secondary cyan line for Time-To-First-Token (TTFT) */}
        {ttftPath && (
          <path
            d={ttftPath}
            fill="none"
            stroke="#22d3ee"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity="0.95"
          />
        )}

        {/* Primary line */}
        {pts.length > 1 && (
          <path
            d={linePath}
            fill="none"
            stroke={meta.stroke}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}

        {/* Hover vertical crosshair */}
        {hovered && (
          <line
            x1={hovered.x}
            y1={padTop}
            x2={hovered.x}
            y2={plotBottom}
            stroke="rgba(255,255,255,0.22)"
            strokeWidth="1"
            strokeDasharray="3 3"
          />
        )}

        {/* Data dots & X-axis labels */}
        {pts.map((pt, idx) => {
          const isHovered = hoveredIdx === idx;
          const showLabel =
            granularity === 'hour'
              ? idx % 4 === 0 || idx === pts.length - 1
              : data.length <= 10 ||
              idx === 0 ||
              idx === data.length - 1 ||
              idx % Math.ceil(data.length / 7) === 0;
          return (
            <g key={pt.point.date}>
              {showIssueLine && issueValues[idx] > 0 && (
                <circle
                  cx={issuePts[idx].x}
                  cy={issuePts[idx].y}
                  r={isHovered ? 4 : 2.5}
                  fill="#0f1116"
                  stroke="#f59e0b"
                  strokeWidth="1.75"
                />
              )}
              {showTtftLine && ttftValues[idx] > 0 && (
                <circle
                  cx={ttftPts[idx].x}
                  cy={ttftPts[idx].y}
                  r={isHovered ? 4.5 : 2.8}
                  fill="#0f1116"
                  stroke="#22d3ee"
                  strokeWidth="2"
                />
              )}
              <circle
                cx={pt.x}
                cy={pt.y}
                r={isHovered ? 5.5 : pts.length === 1 ? 6 : 3.2}
                fill={isHovered ? meta.stroke : '#111827'}
                stroke={meta.stroke}
                strokeWidth={isHovered ? 2.5 : 2}
              />
              {showLabel && (
                <text
                  x={pt.x}
                  y={height - 10}
                  textAnchor="middle"
                  fill={isHovered ? '#f8fafc' : 'rgba(148,163,184,0.78)'}
                  fontSize="10"
                >
                  {formatBucketTick(pt.point.date, granularity)}
                </text>
              )}
            </g>
          );
        })}

        {/* Invisible hover hit zones */}
        {pts.map((pt, idx) => (
          <rect
            key={`hit-${pt.point.date}`}
            x={Math.max(padLeft, pt.x - hitWidth / 2)}
            y={padTop}
            width={Math.min(plotW, hitWidth)}
            height={plotH}
            fill="transparent"
            onMouseEnter={() => setHoveredIdx(idx)}
            onFocus={() => setHoveredIdx(idx)}
            className="cursor-crosshair outline-none"
            tabIndex={0}
            aria-label={`${formatBucketTooltipTitle(pt.point.date, granularity)}: ${formatNumber(pt.val)} ${meta.unit}`}
          />
        ))}
      </svg>

      {/* Floating glass tooltip */}
      {hovered && (
        <div
          style={{
            left: `${tooltipLeftPct}%`,
            transform: tooltipAlignRight
              ? 'translate(-100%, 0)'
              : tooltipAlignLeft
                ? 'translate(0, 0)'
                : 'translate(-50%, 0)',
          }}
          className="pointer-events-none absolute top-1 z-20 min-w-[168px] rounded-2xl bg-[#171a21]/95 backdrop-blur-xl border border-white/[0.12] px-3 py-2.5 text-[11px] shadow-2xl space-y-1"
        >
          <div className="font-semibold text-slate-100 border-b border-white/[0.08] pb-1">
            {formatBucketTooltipTitle(hovered.point.date, granularity)}
          </div>
          <div className="flex justify-between gap-3">
            <span className="text-slate-400">คำถาม</span>
            <span className="text-emerald-300 font-medium tabular-nums">
              {formatNumber(hovered.point.requests)}
            </span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="text-slate-400">Tokens</span>
            <span className="text-blue-300 font-medium tabular-nums">
              {formatNumber(hovered.point.total_tokens)}
            </span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="text-slate-400">เวลาตอบจบ</span>
            <span className="text-violet-300 font-medium tabular-nums">
              {formatNumber(hovered.point.avg_latency_ms)} ms
            </span>
          </div>
          {((hovered.point.avg_ttft_ms ?? 0) > 0 || metric === 'latency') && (
            <div className="flex justify-between gap-3">
              <span className="text-slate-400">First Token</span>
              <span className="text-cyan-300 font-medium tabular-nums">
                {(hovered.point.avg_ttft_ms ?? 0) > 0
                  ? `${formatNumber(hovered.point.avg_ttft_ms)} ms`
                  : '-'}
              </span>
            </div>
          )}
          {(hovered.point.no_context > 0 || hovered.point.guard_blocked > 0) && (
            <div className="flex justify-between gap-3 pt-0.5 border-t border-white/[0.06]">
              <span className="text-amber-300">No-Ctx / Guard</span>
              <span className="text-amber-200 tabular-nums">
                {hovered.point.no_context} / {hovered.point.guard_blocked}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Legend */}
      <div className="flex flex-wrap items-center gap-4 px-2 pt-1 text-[11px] text-slate-400">
        <span className="inline-flex items-center gap-1.5">
          <span
            className="inline-block w-3 h-0.5 rounded-full"
            style={{ backgroundColor: meta.stroke }}
          />
          <span>
            {metric === 'latency'
              ? 'เวลาตอบจบ (Total)'
              : `${meta.label}${granularity === 'hour' ? 'รายชั่วโมง' : 'รายวัน'}`}
          </span>
        </span>
        {metric === 'latency' && (
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-3 h-0.5 rounded-full bg-cyan-400" />
            <span>First Token (TTFT)</span>
          </span>
        )}
        {showIssueLine && (
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-3 border-t-2 border-dashed border-amber-400" />
            <span>No-Context + Guard Blocked</span>
          </span>
        )}
      </div>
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
  const [collectionFilter, setCollectionFilter] = useState(() => readQueryParam('collection'));
  const [sourceFilter, setSourceFilter] = useState(() => readQueryParam('source'));

  const [chartMetric, setChartMetric] = useState<ChartMetric>('requests');
  const [rightTab, setRightTab] = useState<RightPanelTab>('gaps');
  const [contentTab, setContentTab] = useState<ContentTab>('docs');
  const [orgTab, setOrgTab] = useState<OrgTab>('branches');

  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    replaceQueryParams({
      days: daysPreset === null ? 'custom' : daysPreset === 7 ? null : String(daysPreset),
      from: daysPreset === null ? dateFrom || null : null,
      to: daysPreset === null ? dateTo || null : null,
      system: systemFilter || null,
      collection: collectionFilter || null,
      source: sourceFilter || null,
    });
  }, [daysPreset, dateFrom, dateTo, systemFilter, collectionFilter, sourceFilter]);

  useEffect(() => {
    const handlePopState = () => {
      setDaysPreset(parseInitialDaysPreset());
      setDateFrom(readQueryParam('from'));
      setDateTo(readQueryParam('to'));
      setSystemFilter(readQueryParam('system'));
      setCollectionFilter(readQueryParam('collection'));
      setSourceFilter(readQueryParam('source'));
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const queryParams: AnalyticsQueryParams = useMemo(() => {
    const p: AnalyticsQueryParams = {
      tz_offset_minutes: -new Date().getTimezoneOffset(),
    };
    if (daysPreset !== null) {
      p.days = daysPreset;
    } else if (dateFrom && dateTo) {
      p.date_from = dateFrom;
      p.date_to = dateTo;
    } else {
      p.days = 7;
    }
    if (systemFilter) p.system_name = systemFilter;
    if (collectionFilter) p.collection_id = collectionFilter;
    if (sourceFilter) p.source = sourceFilter;
    return p;
  }, [daysPreset, dateFrom, dateTo, systemFilter, collectionFilter, sourceFilter]);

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

  const hasActiveFilters = Boolean(
    systemFilter || collectionFilter || sourceFilter
  );

  const clearFilters = () => {
    setSystemFilter('');
    setCollectionFilter('');
    setSourceFilter('');
  };

  const maxSystemTokens = Math.max(1, ...(data?.by_system.map((s) => s.total_tokens) ?? [1]));
  const maxDocCitations = Math.max(1, ...(data?.top_documents.map((d) => d.citation_count) ?? [1]));

  const summary = data?.summary;
  const answerRate = summary
    ? Math.max(
      0,
      100 - summary.guard_blocked_rate - summary.no_context_rate - summary.error_rate
    )
    : 0;
  const avgTokensPerReq =
    summary && summary.total_requests > 0
      ? Math.round(summary.total_tokens / summary.total_requests)
      : 0;
  const promptSharePct =
    summary && summary.total_tokens > 0
      ? Math.round((summary.total_prompt_tokens / summary.total_tokens) * 100)
      : 50;
  const latencyColorClass = !summary
    ? 'text-slate-100'
    : summary.avg_latency_ms < 2500
      ? 'text-emerald-300'
      : summary.avg_latency_ms < 6000
        ? 'text-amber-300'
        : 'text-red-300';
  const latencyDotClass = !summary
    ? 'bg-slate-400'
    : summary.avg_latency_ms < 2500
      ? 'bg-emerald-400'
      : summary.avg_latency_ms < 6000
        ? 'bg-amber-400'
        : 'bg-red-400';

  const renderPillTabs = <T extends string>(
    layoutId: string,
    items: ReadonlyArray<{ id: T; label: string }>,
    activeId: T,
    onSelect: (id: T) => void
  ) => (
    <div className="inline-flex p-0.5 rounded-full bg-white/[0.04] border border-white/[0.07]">
      {items.map((item) => {
        const active = activeId === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelect(item.id)}
            className={cn(
              'relative px-2.5 py-1 rounded-full text-[11px] font-medium whitespace-nowrap cursor-pointer',
              active ? 'text-white' : 'text-slate-400 hover:text-slate-200',
              PRESS_FEEDBACK,
              FOCUS_RING
            )}
          >
            {active && (
              <motion.span
                layoutId={layoutId}
                transition={APPLE_SPRING_CONTROL}
                aria-hidden="true"
                className="absolute inset-0 rounded-full bg-white/[0.12]"
              />
            )}
            <span className="relative z-10">{item.label}</span>
          </button>
        );
      })}
    </div>
  );

  return (
    <AuroraPageShell maxWidthClass="max-w-6xl">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-100 drop-shadow-[0_2px_16px_rgba(16,185,129,0.14)]">
            แดชบอร์ดรายงานการใช้งาน
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            ติดตามแนวโน้มคำถาม, ความเร็ว, Token, สาขา/พนักงาน และคำถามที่ยังไม่มีคำตอบ
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              api.downloadAnalyticsCsv(queryParams).catch((err: Error) => setError(err.message));
            }}
            className={cn(
              'px-3.5 py-2 rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-slate-100 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer',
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
              'px-3.5 py-2 rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] disabled:opacity-50 text-slate-100 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer',
              PRESS_FEEDBACK,
              FOCUS_RING
            )}
          >
            <RefreshIcon className={cn('w-3.5 h-3.5', loading && 'animate-spin motion-reduce:animate-none')} />
            <span>รีเฟรช</span>
          </button>
        </div>
      </div>

      {/* Compact Filter Bar */}
      <div className="aurora-glass-card rounded-[18px] p-3 flex flex-wrap items-center gap-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-1">
          {PRESETS.map((preset) => (
            <button
              key={preset.days}
              type="button"
              aria-pressed={daysPreset === preset.days}
              onClick={() => setDaysPreset(preset.days)}
              className={cn(
                'relative px-3 py-1 rounded-full cursor-pointer',
                daysPreset === preset.days
                  ? 'text-emerald-200'
                  : 'text-slate-300 hover:text-white hover:bg-white/[0.06]',
                PRESS_FEEDBACK,
                FOCUS_RING
              )}
            >
              {daysPreset === preset.days && (
                <motion.span
                  layoutId="dashboard-preset-pill"
                  transition={APPLE_SPRING_CONTROL}
                  aria-hidden="true"
                  className="absolute inset-0 rounded-full bg-emerald-500/20 border border-emerald-400/35"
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
              'relative px-3 py-1 rounded-full cursor-pointer',
              daysPreset === null
                ? 'text-emerald-200'
                : 'text-slate-300 hover:text-white hover:bg-white/[0.06]',
              PRESS_FEEDBACK,
              FOCUS_RING
            )}
          >
            {daysPreset === null && (
              <motion.span
                layoutId="dashboard-preset-pill"
                transition={APPLE_SPRING_CONTROL}
                aria-hidden="true"
                className="absolute inset-0 rounded-full bg-emerald-500/20 border border-emerald-400/35"
              />
            )}
            <span className="relative z-10">กำหนดเอง</span>
          </button>
        </div>

        <span aria-hidden="true" className="hidden sm:inline-block h-4 w-px bg-white/[0.10]" />

        {daysPreset === null && (
          <div className="flex items-center gap-1.5">
            <input
              type="date"
              name="date_from"
              aria-label="วันที่เริ่มต้น"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="aurora-input rounded-xl px-2.5 py-1 text-xs"
            />
            <span className="text-slate-500">–</span>
            <input
              type="date"
              name="date_to"
              aria-label="วันที่สิ้นสุด"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="aurora-input rounded-xl px-2.5 py-1 text-xs"
            />
          </div>
        )}

        <select
          aria-label="กรองตามระบบ"
          value={systemFilter}
          onChange={(e) => setSystemFilter(e.target.value)}
          className="aurora-input rounded-xl px-2.5 py-1 text-xs"
        >
          <option value="" className="bg-[#171a21]">ทุกระบบ</option>
          {(data?.filter_options.systems ?? []).map((s) => (
            <option key={s} value={s} className="bg-[#171a21]">{s}</option>
          ))}
        </select>

        <select
          aria-label="กรองตามชุดข้อมูล"
          value={collectionFilter}
          onChange={(e) => setCollectionFilter(e.target.value)}
          className="aurora-input rounded-xl px-2.5 py-1 text-xs"
        >
          <option value="" className="bg-[#171a21]">ทุกชุดข้อมูล</option>
          {(data?.filter_options.collections ?? []).map((c) => (
            <option key={c.id} value={c.id} className="bg-[#171a21]">{c.name}</option>
          ))}
        </select>

        <select
          aria-label="กรองตามช่องทาง"
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value)}
          className="aurora-input rounded-xl px-2.5 py-1 text-xs"
        >
          <option value="" className="bg-[#171a21]">ทุกช่องทาง</option>
          <option value="external_api" className="bg-[#171a21]">External API</option>
          <option value="web_ui" className="bg-[#171a21]">Web UI</option>
        </select>

        {hasActiveFilters && (
          <button
            type="button"
            onClick={clearFilters}
            className={cn(
              'ml-auto px-2.5 py-1 rounded-full text-[11px] text-amber-300 hover:bg-amber-500/10 cursor-pointer',
              PRESS_FEEDBACK,
              FOCUS_RING
            )}
          >
            ล้างตัวกรอง
          </button>
        )}
      </div>

      {error && <AlertBanner variant="error">{error}</AlertBanner>}

      {!data && loading && (
        <div role="status" aria-live="polite" className="aurora-glass-card rounded-[22px] p-12 text-center text-sm text-slate-400">
          กำลังโหลดรายงาน…
        </div>
      )}

      {data && summary && (
        <>
          {/* Enhanced 4 KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div className="aurora-glass-card rounded-[20px] p-4 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                <span>คำถามทั้งหมด</span>
                <span className="text-emerald-300 font-medium tabular-nums">
                  ตอบสำเร็จ {answerRate.toFixed(1)}%
                </span>
              </div>
              <div className="text-2xl font-semibold text-slate-100 tabular-nums">
                {formatNumber(summary.total_requests)}
              </div>
              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400 tabular-nums">
                <span>{formatNumber(summary.unique_employees)} คน</span>
                {summary.error_count > 0 && (
                  <span className="text-red-300">Error {summary.error_count}</span>
                )}
              </div>
            </div>

            <div className="aurora-glass-card rounded-[20px] p-4 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                <span>ความเร็วในการตอบ</span>
                <span className="inline-flex items-center gap-1">
                  <span className={cn('w-1.5 h-1.5 rounded-full', latencyDotClass)} />
                  <span>{summary.avg_latency_ms < 2500 ? 'เร็ว' : summary.avg_latency_ms < 6000 ? 'ปานกลาง' : 'ช้า'}</span>
                </span>
              </div>
              <div className={cn('text-2xl font-semibold tabular-nums', latencyColorClass)}>
                {formatNumber(summary.avg_latency_ms)}{' '}
                <span className="text-xs font-normal text-slate-400">ms</span>
              </div>
              <div className="text-[11px] text-slate-400 tabular-nums">
                TTFT {summary.avg_ttft_ms > 0 ? `${formatNumber(summary.avg_ttft_ms)} ms` : '-'} · P50 {formatNumber(summary.p50_latency_ms)} · P95 {formatNumber(summary.p95_latency_ms)}
              </div>
            </div>

            <div className="aurora-glass-card rounded-[20px] p-4 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                <span>ปริมาณ Token รวม</span>
                <span className="text-slate-300 tabular-nums">
                  ~{formatNumber(avgTokensPerReq)}/คำถาม
                </span>
              </div>
              <div className="text-2xl font-semibold text-blue-300 tabular-nums">
                {formatNumber(summary.total_tokens)}
              </div>
              <div className="space-y-1">
                <div className="relative h-1 rounded-full bg-emerald-400/50 overflow-hidden">
                  <div
                    className="absolute inset-0 bg-blue-400 origin-left transition-transform duration-200 motion-reduce:transition-none"
                    style={{ transform: `scaleX(${summary.total_tokens > 0 ? promptSharePct / 100 : 0})` }}
                  />
                </div>
                <div className="text-[11px] text-slate-400 tabular-nums">
                  In {formatNumber(summary.total_prompt_tokens)} · Out {formatNumber(summary.total_completion_tokens)}
                </div>
              </div>
            </div>

            <div className="aurora-glass-card rounded-[20px] p-4 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                <span>หาเอกสารไม่เจอ (No-Context)</span>
                <span className="text-slate-400 tabular-nums">
                  Blocked {summary.guard_blocked_rate}%
                </span>
              </div>
              <div
                className={cn(
                  'text-2xl font-semibold tabular-nums',
                  summary.no_context_rate >= 15 ? 'text-amber-300' : 'text-slate-100'
                )}
              >
                {summary.no_context_rate}%
              </div>
              <div className="text-[11px] text-slate-400 tabular-nums">
                ไม่พบ {summary.no_context_count} · Guard {summary.guard_blocked_count} ครั้ง
              </div>
            </div>
          </div>

          {/* Asymmetric Hero Row: Interactive Line Chart + Actionable Gaps/Guardrail */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
            <section className="xl:col-span-8 aurora-glass-card rounded-[22px] p-5 flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-slate-100">
                    {data.trend_granularity === 'hour'
                      ? 'แนวโน้มการใช้งานรายชั่วโมง'
                      : 'แนวโน้มการใช้งานรายวัน'}
                  </h2>
                  <p className="text-[11px] text-slate-400 tabular-nums mt-0.5">
                    {data.date_from === data.date_to
                      ? `${formatShortDate(data.date_from)} (00:00 – 23:59)`
                      : `${data.date_from} ถึง ${data.date_to}`}
                  </p>
                </div>
                {renderPillTabs<ChartMetric>(
                  'dashboard-chart-metric',
                  [
                    { id: 'requests', label: 'คำถาม' },
                    { id: 'tokens', label: 'Tokens' },
                    { id: 'latency', label: 'ความเร็ว' },
                  ],
                  chartMetric,
                  setChartMetric
                )}
              </div>
              <DailyTrendLineChart
                data={data.daily_trend}
                metric={chartMetric}
                granularity={data.trend_granularity ?? 'day'}
              />
            </section>

            <section className="xl:col-span-4 aurora-glass-card rounded-[22px] p-5 flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-100">
                  {rightTab === 'gaps' ? 'คำถามที่ต้องเพิ่มเอกสาร' : 'Guardrail'}
                </h2>
                {renderPillTabs<RightPanelTab>(
                  'dashboard-right-tab',
                  [
                    { id: 'gaps', label: `Gaps (${data.knowledge_gaps.length})` },
                    { id: 'guardrail', label: 'Guard' },
                  ],
                  rightTab,
                  setRightTab
                )}
              </div>

              {rightTab === 'gaps' ? (
                data.knowledge_gaps.length === 0 ? (
                  <div className="flex-1 flex items-center justify-center py-8 text-center text-xs text-slate-400">
                    ยอดเยี่ยม! ไม่พบคำถามที่ติด No-Context
                  </div>
                ) : (
                  <div className="divide-y divide-white/[0.06] flex-1">
                    {data.knowledge_gaps.map((gap) => (
                      <div key={gap.question} className="py-2.5 flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-xs text-slate-100 line-clamp-2" title={gap.question}>
                            {gap.question}
                          </div>
                          <div className="text-[10px] text-slate-500 mt-0.5 tabular-nums">
                            ล่าสุด {formatDateTime(gap.last_asked_at)}
                          </div>
                        </div>
                        <span className="shrink-0 px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 text-[11px] font-medium tabular-nums">
                          {gap.count}
                        </span>
                      </div>
                    ))}
                  </div>
                )
              ) : (
                <div className="space-y-3 flex-1">
                  <div className="space-y-2 text-xs">
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-slate-300">Prompt Guard Blocked</span>
                        <span className="text-amber-300 tabular-nums">
                          {data.guardrail_breakdown.guard_blocked_rate}% ({data.guardrail_breakdown.guard_blocked_count})
                        </span>
                      </div>
                      <div className="relative h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
                        <div
                          className="absolute inset-0 bg-amber-400 origin-left"
                          style={{
                            transform: `scaleX(${Math.min(1, data.guardrail_breakdown.guard_blocked_rate / 100)})`,
                          }}
                        />
                      </div>
                    </div>
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-slate-300">No-Context Refusal</span>
                        <span className="text-slate-200 tabular-nums">
                          {data.guardrail_breakdown.no_context_rate}% ({data.guardrail_breakdown.no_context_count})
                        </span>
                      </div>
                      <div className="relative h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
                        <div
                          className="absolute inset-0 bg-slate-300 origin-left"
                          style={{
                            transform: `scaleX(${Math.min(1, data.guardrail_breakdown.no_context_rate / 100)})`,
                          }}
                        />
                      </div>
                    </div>
                  </div>
                  {data.guardrail_breakdown.categories.length === 0 ? (
                    <div className="py-6 text-center text-xs text-slate-500">
                      ไม่พบการบล็อกตามหมวดความปลอดภัย
                    </div>
                  ) : (
                    <div className="divide-y divide-white/[0.06] pt-1">
                      {data.guardrail_breakdown.categories.map((cat) => (
                        <div
                          key={cat.category}
                          className="py-2 flex items-center justify-between text-xs"
                        >
                          <span className="text-slate-200 truncate">{cat.category}</span>
                          <span className="text-amber-300 tabular-nums font-medium">{cat.count}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>

          {/* Compact Tabbed Insights Row */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <section className="aurora-glass-card rounded-[22px] p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-100">เนื้อหายอดนิยม</h2>
                {renderPillTabs<ContentTab>(
                  'dashboard-content-tab',
                  [
                    { id: 'docs', label: 'เอกสารอ้างอิง' },
                    { id: 'questions', label: 'คำถามยอดฮิต' },
                  ],
                  contentTab,
                  setContentTab
                )}
              </div>

              {contentTab === 'docs' ? (
                data.top_documents.length === 0 ? (
                  <div className="py-8 text-center text-xs text-slate-400">ยังไม่มีข้อมูลการอ้างอิง</div>
                ) : (
                  <div className="divide-y divide-white/[0.06]">
                    {data.top_documents.map((doc, idx) => (
                      <div key={doc.document_id || doc.filename} className="py-2.5 space-y-1.5">
                        <div className="flex items-center justify-between gap-3 text-xs">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-[11px] text-slate-500 w-4 tabular-nums">#{idx + 1}</span>
                            <span className="truncate text-slate-100" title={doc.filename}>
                              {doc.filename}
                            </span>
                          </div>
                          <div className="flex items-center gap-3 shrink-0 tabular-nums">
                            <span className="text-[11px] text-slate-400">
                              score {(doc.avg_score * 100).toFixed(0)}%
                            </span>
                            <span className="text-emerald-300 font-medium">
                              {doc.citation_count} ครั้ง
                            </span>
                          </div>
                        </div>
                        <div className="relative h-1 rounded-full bg-white/[0.06] overflow-hidden ml-6">
                          <div
                            className="absolute inset-0 bg-gradient-to-r from-blue-500 to-emerald-400 origin-left"
                            style={{ transform: `scaleX(${doc.citation_count / maxDocCitations})` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )
              ) : data.top_questions.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-400">ยังไม่มีข้อมูลคำถาม</div>
              ) : (
                <div className="divide-y divide-white/[0.06]">
                  {data.top_questions.map((q, idx) => (
                    <div key={q.question} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-[11px] text-slate-500 w-4 tabular-nums">#{idx + 1}</span>
                        <div className="min-w-0">
                          <div className="truncate text-slate-100" title={q.question}>
                            {q.question}
                          </div>
                          <div className="text-[10px] text-slate-500 tabular-nums">
                            เฉลี่ย {formatNumber(q.avg_latency_ms)} ms · {formatDateTime(q.last_asked_at)}
                          </div>
                        </div>
                      </div>
                      <span className="shrink-0 text-blue-300 tabular-nums font-medium">
                        {q.count} ครั้ง
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="aurora-glass-card rounded-[22px] p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-100">การใช้งานแยกตามหน่วยงาน</h2>
                {renderPillTabs<OrgTab>(
                  'dashboard-org-tab',
                  [
                    { id: 'branches', label: 'สาขา' },
                    { id: 'employees', label: 'พนักงาน' },
                  ],
                  orgTab,
                  setOrgTab
                )}
              </div>

              {orgTab === 'branches' ? (
                data.by_branch.length === 0 ? (
                  <div className="py-8 text-center text-xs text-slate-400">ยังไม่มีข้อมูลสาขา</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="text-[11px] text-slate-400 border-b border-white/[0.06]">
                        <tr>
                          <th className="py-2 pr-3 font-medium">สาขา</th>
                          <th className="py-2 pr-3 text-right font-medium">คำถาม</th>
                          <th className="py-2 pr-3 text-right font-medium">พนักงาน</th>
                          <th className="py-2 pr-3 text-right font-medium">เฉลี่ย (ms)</th>
                          <th className="py-2 text-right font-medium">Tokens</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/[0.06]">
                        {data.by_branch.map((b) => (
                          <tr
                            key={b.branch}
                            className="transition-colors hover:bg-white/[0.04]"
                          >
                            <td className="py-2 pr-3 font-medium text-slate-100">
                              {b.branch}
                            </td>
                            <td className="py-2 pr-3 text-right tabular-nums">{formatNumber(b.requests)}</td>
                            <td className="py-2 pr-3 text-right tabular-nums text-slate-300">{formatNumber(b.unique_employees)}</td>
                            <td className="py-2 pr-3 text-right tabular-nums text-slate-400">{formatNumber(b.avg_latency_ms)}</td>
                            <td className="py-2 text-right tabular-nums text-blue-300">{formatNumber(b.total_tokens)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              ) : data.by_employee.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-400">ยังไม่มีข้อมูลพนักงาน</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="text-[11px] text-slate-400 border-b border-white/[0.06]">
                      <tr>
                        <th className="py-2 pr-3 font-medium">รหัสพนักงาน</th>
                        <th className="py-2 pr-3 font-medium">สาขา</th>
                        <th className="py-2 pr-3 text-right font-medium">คำถาม</th>
                        <th className="py-2 pr-3 text-right font-medium">เฉลี่ย (ms)</th>
                        <th className="py-2 text-right font-medium">Tokens</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.06]">
                      {data.by_employee.map((emp) => (
                        <tr key={`${emp.employee_id}-${emp.branch}`} className="hover:bg-white/[0.03]">
                          <td className="py-2 pr-3 font-mono text-slate-100">{emp.employee_id}</td>
                          <td className="py-2 pr-3 text-slate-400">{emp.branch}</td>
                          <td className="py-2 pr-3 text-right tabular-nums">{formatNumber(emp.requests)}</td>
                          <td className="py-2 pr-3 text-right tabular-nums text-slate-400">{formatNumber(emp.avg_latency_ms)}</td>
                          <td className="py-2 text-right tabular-nums text-blue-300">{formatNumber(emp.total_tokens)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>

          {/* Token Usage by System */}
          <section className="aurora-glass-card rounded-[22px] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-white/[0.08] flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-100">สรุปการใช้งานแยกตามระบบ</h2>
              <span className="text-[11px] text-slate-400">คลิกชื่อระบบเพื่อกรองข้อมูล</span>
            </div>
            {data.by_system.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">ยังไม่มีข้อมูล</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="text-[11px] text-slate-400 border-b border-white/[0.06]">
                    <tr>
                      <th className="px-5 py-2.5 font-medium">ระบบ</th>
                      <th className="px-4 py-2.5 font-medium">ช่องทาง</th>
                      <th className="px-4 py-2.5 text-right font-medium">คำถาม</th>
                      <th className="px-4 py-2.5 text-right font-medium">Prompt</th>
                      <th className="px-4 py-2.5 text-right font-medium">Completion</th>
                      <th className="px-4 py-2.5 text-right font-medium">รวม Token</th>
                      <th className="px-4 py-2.5 w-32 font-medium">สัดส่วน</th>
                      <th className="px-4 py-2.5 text-right font-medium">เฉลี่ย (ms)</th>
                      <th className="px-5 py-2.5 text-right font-medium">Guard</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06]">
                    {data.by_system.map((item) => (
                      <tr
                        key={`${item.system_name}-${item.source}`}
                        className={cn(
                          'transition-colors hover:bg-white/[0.03]',
                          systemFilter === item.system_name && 'bg-blue-500/10'
                        )}
                      >
                        <td className="px-5 py-2.5">
                          <button
                            type="button"
                            onClick={() =>
                              setSystemFilter((prev) =>
                                prev === item.system_name ? '' : item.system_name
                              )
                            }
                            className={cn(
                              'font-medium text-slate-100 hover:text-emerald-300 cursor-pointer rounded px-1 -mx-1',
                              FOCUS_RING
                            )}
                          >
                            {item.system_name}
                          </button>
                        </td>
                        <td className="px-4 py-2.5 text-slate-400">{item.source}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums">{formatNumber(item.requests)}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums text-slate-300">{formatNumber(item.prompt_tokens)}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums text-slate-300">{formatNumber(item.completion_tokens)}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums font-medium text-blue-300">{formatNumber(item.total_tokens)}</td>
                        <td className="px-4 py-2.5">
                          <div className="relative h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
                            <div
                              className="absolute inset-0 bg-gradient-to-r from-blue-500 to-emerald-400 origin-left"
                              style={{
                                transform: `scaleX(${item.total_tokens > 0 ? Math.max(0.04, item.total_tokens / maxSystemTokens) : 0})`,
                              }}
                            />
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums text-slate-300">{formatNumber(item.avg_latency_ms)}</td>
                        <td className="px-5 py-2.5 text-right tabular-nums text-amber-300">{item.guard_blocked_rate}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </AuroraPageShell>
  );
};
