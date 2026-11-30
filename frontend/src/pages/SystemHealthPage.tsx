import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import { AuroraPageShell } from '../components/AuroraPageShell';
import { RefreshIcon, TrashIcon } from '../components/Icons';
import { useModal } from '../context/modalContext';
import type { CacheStats, ComponentHealth, SystemHealth } from '../types';

const MAX_PERCENT = 100;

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
    health.groq,
  ];
  const optionalComponents = [health.reranker, health.prompt_guard].filter(
    (c) => c && c.status !== 'disabled'
  );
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

const RedisCacheCard: React.FC<{
  cacheStats: CacheStats;
  clearing: boolean;
  onClearCache: () => void;
}> = ({ cacheStats, clearing, onClearCache }) => {
  const hitRateClamped = Math.min(
    MAX_PERCENT,
    Math.max(0, cacheStats.hit_rate_percent)
  );

  return (
    <div className="aurora-glass-card rounded-[24px] p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-sm font-semibold text-slate-100">
            Redis Multi-Layer Cache
          </span>
          <span
            className={`px-2.5 py-0.5 text-[11px] font-medium rounded-full border ${cacheStats.enabled
                ? STATUS_META.healthy.badgeClass
                : 'bg-white/[0.06] border-white/[0.10] text-slate-300'
              }`}
          >
            {cacheStats.enabled ? 'CACHE_ENABLED=true' : 'CACHE_ENABLED=false'}
          </span>
        </div>

        <button
          type="button"
          onClick={onClearCache}
          disabled={clearing}
          className="px-4 py-2 rounded-full bg-white/[0.06] hover:bg-red-500/20 border border-white/[0.10] hover:border-red-500/35 disabled:opacity-50 text-slate-100 hover:text-red-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <TrashIcon className="w-3.5 h-3.5" />
          <span>{clearing ? 'กำลังล้างแคช...' : 'ล้างแคช RAG'}</span>
        </button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="aurora-glass-panel rounded-2xl p-3.5 space-y-1">
          <div className="text-[11px] text-slate-400">Cache Hits</div>
          <div className="text-lg font-semibold text-slate-100 tabular-nums">
            {cacheStats.hits.toLocaleString()}
          </div>
        </div>

        <div className="aurora-glass-panel rounded-2xl p-3.5 space-y-1">
          <div className="text-[11px] text-slate-400">Cache Misses</div>
          <div className="text-lg font-semibold text-slate-100 tabular-nums">
            {cacheStats.misses.toLocaleString()}
          </div>
        </div>

        <div className="aurora-glass-panel rounded-2xl p-3.5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-slate-400">อัตรา Hit Rate</span>
            <span className="text-xs font-semibold text-emerald-300 tabular-nums">
              {cacheStats.hit_rate_percent}%
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-blue-500 to-emerald-400 transition-all duration-300"
              style={{ width: `${hitRateClamped}%` }}
            />
          </div>
        </div>

        <div className="aurora-glass-panel rounded-2xl p-3.5 space-y-1">
          <div className="text-[11px] text-slate-400">หน่วยความจำ Redis</div>
          <div className="text-lg font-semibold text-slate-100 tabular-nums">
            {cacheStats.memory_used_human}
          </div>
        </div>
      </div>
    </div>
  );
};

export const SystemHealthPage: React.FC = () => {
  const modal = useModal();
  const [health, setHealth] = useState<SystemHealth | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [loading, setLoading] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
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

  const handleClearCache = async () => {
    const confirmed = await modal.confirm({
      title: 'ล้างแคช RAG',
      description: 'ต้องการล้างแคช Embedding และคำตอบใน Redis ทั้งหมดใช่หรือไม่?',
      confirmLabel: 'ล้างแคช',
      cancelLabel: 'ยกเลิก',
    });
    if (!confirmed) return;

    setClearing(true);
    setNotice(null);
    try {
      const res = await api.clearCache();
      setNotice(`ล้างแคชใน Redis เรียบร้อยแล้ว (${res.cleared_keys} คีย์)`);
      await loadHealth();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setClearing(false);
    }
  };

  return (
    <AuroraPageShell maxWidthClass="max-w-5xl">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-100 drop-shadow-[0_2px_16px_rgba(16,185,129,0.14)]">
            สถานะระบบและ Redis Cache
          </h1>

        </div>
        <button
          type="button"
          onClick={loadHealth}
          disabled={loading}
          className="px-4 py-2 rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.10] disabled:opacity-50 text-slate-100 text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <RefreshIcon className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>{loading ? 'กำลังตรวจสอบ...' : 'ตรวจสอบอีกครั้ง'}</span>
        </button>
      </div>

      {error && (
        <div className="px-4 py-3 rounded-2xl bg-red-500/10 border border-red-500/30 text-xs text-red-200">
          {error}
        </div>
      )}
      {notice && (
        <div className="px-4 py-3 rounded-2xl bg-emerald-500/12 border border-emerald-400/30 text-xs text-emerald-200">
          {notice}
        </div>
      )}

      {initialLoading && !health && (
        <div className="aurora-glass-card rounded-[24px] p-10 text-center text-sm text-slate-400">
          กำลังตรวจสอบสถานะบริการทั้งหมด...
        </div>
      )}

      {health && (
        <>
          <OverallStatusBanner health={health} />

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            <HealthCard title="PostgreSQL (pgvector)" component={health.postgres} />
            <HealthCard title="Redis" component={health.redis} />
            <HealthCard title="ARQ Worker" component={health.arq_worker} />
            <HealthCard title="OpenThai 2.1 OCR" component={health.ocr_server} />
            <HealthCard title="Ollama (BAAI/bge-m3)" component={health.ollama} />
            <HealthCard title="Groq LLM API" component={health.groq} />
            <HealthCard title="Reranker (bge-reranker-v2-m3)" component={health.reranker} />
            <HealthCard title="Prompt Guard (Qwen3Guard)" component={health.prompt_guard} />
          </div>

          <RedisCacheCard
            cacheStats={health.cache_stats}
            clearing={clearing}
            onClearCache={handleClearCache}
          />
        </>
      )}
    </AuroraPageShell>
  );
};
