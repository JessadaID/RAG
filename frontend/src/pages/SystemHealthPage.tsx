import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import { RefreshIcon, TrashIcon } from '../components/Icons';
import { useModal } from '../context/modalContext';
import type { ComponentHealth, SystemHealth } from '../types';

const STATUS_STYLE: Record<string, string> = {
  healthy: 'bg-emerald-950 border-emerald-700 text-emerald-300',
  degraded: 'bg-amber-950 border-amber-700 text-amber-300',
  unhealthy: 'bg-red-950 border-red-800 text-red-300',
};

const HealthCard: React.FC<{ title: string; component: ComponentHealth }> = ({
  title,
  component,
}) => {
  const badgeClass = STATUS_STYLE[component.status] ?? STATUS_STYLE.unhealthy;
  return (
    <div className="bg-[#111827] border border-[#1f2937] rounded-lg p-4 space-y-2.5">
      <div className="flex items-center justify-between">
        <span className="text-sm font-semibold text-slate-100">{title}</span>
        <span className={`px-2 py-0.5 text-[11px] rounded border ${badgeClass}`}>
          {component.status}
        </span>
      </div>
      <div className="text-xs text-slate-400 space-y-1">
        {Object.entries(component.details).map(([k, v]) => (
          <div key={k} className="flex justify-between gap-2">
            <span className="text-slate-500">{k}:</span>
            <span className="text-slate-200 truncate max-w-[14rem]">
              {Array.isArray(v) ? v.join(', ') : String(v)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
};

export const SystemHealthPage: React.FC = () => {
  const modal = useModal();
  const [health, setHealth] = useState<SystemHealth | null>(null);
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
      setNotice(`Cleared ${res.cleared_keys} cached keys from Redis.`);
      await loadHealth();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto p-6 bg-[#0b0f19]">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h1 className="text-lg font-semibold text-slate-100">System Health & Redis Cache</h1>
            <p className="text-xs text-slate-400">
              Live diagnostics for PostgreSQL pgvector, Redis Cache/ARQ, OpenThai 2.1 OCR, Ollama
              bge-m3, and Groq API.
            </p>
          </div>
          <button
            type="button"
            onClick={loadHealth}
            disabled={loading}
            className="px-3 py-1.5 rounded bg-[#1e293b] hover:bg-[#334155] text-slate-100 text-xs inline-flex items-center gap-1.5"
          >
            <RefreshIcon className="w-3.5 h-3.5" />
            <span>{loading ? 'Checking...' : 'Refresh'}</span>
          </button>
        </div>

        {error && (
          <div className="px-3.5 py-2.5 rounded bg-red-950 border border-red-800 text-xs text-red-200">
            {error}
          </div>
        )}
        {notice && (
          <div className="px-3.5 py-2.5 rounded bg-emerald-950 border border-emerald-700 text-xs text-emerald-200">
            {notice}
          </div>
        )}

        {health && (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              <HealthCard title="PostgreSQL (pgvector)" component={health.postgres} />
              <HealthCard title="Redis" component={health.redis} />
              <HealthCard title="ARQ Worker" component={health.arq_worker} />
              <HealthCard title="OpenThai 2.1 OCR" component={health.ocr_server} />
              <HealthCard title="Ollama (BAAI/bge-m3)" component={health.ollama} />
              <HealthCard title="Groq LLM API" component={health.groq} />
            </div>

            <div className="bg-[#111827] border border-[#1f2937] rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-slate-100">
                    Redis Multi-Layer Cache
                  </span>
                  <span
                    className={`px-2 py-0.5 text-[11px] rounded border ${
                      health.cache_stats.enabled
                        ? STATUS_STYLE.healthy
                        : 'bg-slate-800 border-slate-700 text-slate-300'
                    }`}
                  >
                    {health.cache_stats.enabled ? 'CACHE_ENABLED=true' : 'CACHE_ENABLED=false'}
                  </span>
                </div>
                <div className="text-xs text-slate-400 flex flex-wrap gap-4">
                  <span>Hits: {health.cache_stats.hits}</span>
                  <span>Misses: {health.cache_stats.misses}</span>
                  <span>Hit Rate: {health.cache_stats.hit_rate_percent}%</span>
                  <span>Redis Memory: {health.cache_stats.memory_used_human}</span>
                </div>
              </div>
              <button
                type="button"
                onClick={handleClearCache}
                disabled={clearing}
                className="px-3 py-1.5 rounded bg-[#1e293b] hover:bg-red-900 border border-[#334155] text-slate-100 text-xs inline-flex items-center gap-1.5"
              >
                <TrashIcon className="w-3.5 h-3.5" />
                <span>{clearing ? 'Clearing...' : 'Clear RAG Cache'}</span>
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
