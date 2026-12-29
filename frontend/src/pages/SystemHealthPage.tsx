import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import { AuroraPageShell } from '../components/AuroraPageShell';
import { RefreshIcon } from '../components/Icons';
import { AlertBanner } from '../components/ui/AlertBanner';
import type { ComponentHealth, SystemHealth } from '../types';
import { FOCUS_RING, cn } from '../utils/ui';

interface StatusMeta {
  label: string;
  badgeClass: string;
  dotClass: string;
}

const STATUS_META: Record<string, StatusMeta> = {
  healthy: {
    label: 'ปกติ',
    badgeClass: 'bg-emerald-500/12 border-emerald-400/30 text-emerald-300',
    dotClass: 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]',
  },
  degraded: {
    label: 'บางส่วน',
    badgeClass: 'bg-amber-500/12 border-amber-400/30 text-amber-300',
    dotClass: 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.85)]',
  },
  unhealthy: {
    label: 'ขัดข้อง',
    badgeClass: 'bg-red-500/12 border-red-400/30 text-red-300',
    dotClass: 'bg-red-400 shadow-[0_0_8px_rgba(248,113,113,0.85)]',
  },
  disabled: {
    label: 'ปิดใช้งาน',
    badgeClass: 'bg-white/[0.06] border-white/[0.10] text-slate-300',
    dotClass: 'bg-slate-400',
  },
};

function getStatusMeta(status: string): StatusMeta {
  return STATUS_META[status] ?? STATUS_META.unhealthy;
}

const OverallStatusBanner: React.FC<{ health: SystemHealth }> = ({ health }) => {
  const coreComponents = [
    health.postgres,
    health.redis,
    health.arq_worker,
    health.ocr_server,
    health.ollama,
    health.llm,
  ];
  const optionalComponents = [
    health.reranker,
    health.prompt_guard,
    health.query_rewriter,
    health.contextualizer,
  ].filter((c) => c && c.status !== 'disabled');
  const components = [...coreComponents, ...optionalComponents];
  const healthyCount = components.filter((c) => c.status === 'healthy').length;
  const totalCount = components.length;
  const allHealthy = healthyCount === totalCount;
  const noneHealthy = healthyCount === 0;
  const overallKey = allHealthy ? 'healthy' : noneHealthy ? 'unhealthy' : 'degraded';
  const meta = getStatusMeta(overallKey);

  const summaryTitle = allHealthy
    ? 'ระบบพร้อมใช้งานครบทุกบริการ'
    : noneHealthy
      ? 'พบปัญหาการเชื่อมต่อบริการหลัก'
      : 'ระบบทำงานได้บางส่วน';

  return (
    <div className="aurora-glass-card rounded-[20px] px-5 py-4 flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className={`w-2.5 h-2.5 rounded-full ${meta.dotClass}`} />
        <div>
          <div className="text-sm font-semibold text-slate-100">{summaryTitle}</div>
          <div className="text-[11px] text-slate-400">
            สถานะการเชื่อมต่อบริการโครงสร้างพื้นฐานและโมเดล AI ทั้งหมด
          </div>
        </div>
      </div>
      <span className={`px-3 py-1 rounded-full border text-xs font-medium tabular-nums ${meta.badgeClass}`}>
        พร้อมใช้งาน {healthyCount}/{totalCount} บริการ
      </span>
    </div>
  );
};

const HealthCard: React.FC<{ title: string; component: ComponentHealth }> = ({
  title,
  component,
}) => {
  const meta = getStatusMeta(component.status);
  return (
    <div className="aurora-glass-card rounded-[22px] p-5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-slate-100 truncate">{title}</span>
        <span
          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 text-[11px] font-medium rounded-full border shrink-0 ${meta.badgeClass}`}
        >
          <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full ${meta.dotClass}`} />
          <span>{meta.label}</span>
        </span>
      </div>
      <div className="pt-3 border-t border-white/[0.07] text-xs space-y-1.5">
        {Object.entries(component.details).map(([k, v]) => (
          <div key={k} className="flex justify-between gap-3">
            <span className="text-slate-400 shrink-0">{k}:</span>
            <span className="text-slate-200 font-mono text-[11px] truncate max-w-[14rem]">
              {Array.isArray(v) ? v.join(', ') : String(v)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
};

export const SystemHealthPage: React.FC = () => {
  const [health, setHealth] = useState<SystemHealth | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadHealth = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.getHealth();
      setHealth(data);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .getHealth()
      .then((data) => {
        if (!cancelled) setHealth(data);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setInitialLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <AuroraPageShell maxWidthClass="max-w-5xl">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-100 drop-shadow-[0_2px_16px_rgba(16,185,129,0.14)]">
            สถานะระบบ
          </h1>
        </div>
        <button
          type="button"
          onClick={loadHealth}
          disabled={loading}
          className={cn(
            'px-4 py-2 rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.10] disabled:opacity-50 text-slate-100 text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer',
            FOCUS_RING
          )}
        >
          <RefreshIcon className={cn('w-3.5 h-3.5', loading && 'animate-spin motion-reduce:animate-none')} />
          <span>{loading ? 'กำลังตรวจสอบ…' : 'ตรวจสอบอีกครั้ง'}</span>
        </button>
      </div>

      {error && <AlertBanner variant="error">{error}</AlertBanner>}

      {initialLoading && !health && (
        <div role="status" aria-live="polite" className="aurora-glass-card rounded-[24px] p-10 text-center text-sm text-slate-400">
          กำลังตรวจสอบสถานะบริการทั้งหมด…
        </div>
      )}

      {health && (
        <>
          <OverallStatusBanner health={health} />

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            <HealthCard title="PostgreSQL (pgvector)" component={health.postgres} />
            <HealthCard title="Redis (ARQ Queue)" component={health.redis} />
            <HealthCard title="ARQ Worker" component={health.arq_worker} />
            <HealthCard title="OpenThai 2.1 OCR" component={health.ocr_server} />
            <HealthCard title="Ollama (BAAI/bge-m3)" component={health.ollama} />
            <HealthCard title="Local LLM Server API" component={health.llm} />
            <HealthCard title="Query Rewriter LLM" component={health.query_rewriter} />
            <HealthCard title="Contextualizer LLM" component={health.contextualizer} />
            <HealthCard title="Reranker (bge-reranker-v2-m3)" component={health.reranker} />
            <HealthCard title="Prompt Guard" component={health.prompt_guard} />
          </div>
        </>
      )}
    </AuroraPageShell>
  );
};
