import React, { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { api } from '../api/client';
import { AuroraPageShell } from '../components/AuroraPageShell';
import { CollectionSelector } from '../components/CollectionSelector';
import { ChevronDownIcon } from '../components/Icons';
import { ToggleSwitch } from '../components/ToggleSwitch';
import { AlertBanner } from '../components/ui/AlertBanner';
import { useModal } from '../context/modalContext';
import type {
  Collection,
  CollectionSettings,
  ModelSettings,
  ReasoningEffort,
  RerankerProvider,
  RuntimeSettingsResponse,
  RuntimeSettingsUpdate,
  RuntimeSettingsValues,
  SubLLMProvider,
} from '../types';
import { readQueryParam, replaceQueryParams } from '../utils/appRoute';
import { APPLE_SPRING_CONTROL, FOCUS_RING, PRESS_FEEDBACK, cn } from '../utils/ui';

const MAX_PERCENT = 100;
const DEFAULT_WEIGHT_PERCENT = 50;

type SettingsTab = 'collection' | 'runtime';
type RuntimeKey = keyof RuntimeSettingsValues;

const REASONING_OPTIONS: ReasoningEffort[] = ['none', 'low', 'medium', 'high'];
const RERANKER_OPTIONS: RerankerProvider[] = ['disabled', 'http'];
const SUB_LLM_OPTIONS: SubLLMProvider[] = ['disabled', 'openai_compatible', 'ollama'];

const ADVANCED_KEYS: RuntimeKey[] = [
  'ocr_render_dpi',
  'ocr_timeout_seconds',
  'llm_rate_limit_max_retries',
  'llm_rate_limit_max_wait_seconds',
  'reranker_timeout_seconds',
  'query_rewriter_model',
  'query_rewriter_temperature',
  'query_rewriter_max_tokens',
  'query_rewriter_timeout_seconds',
  'query_rewriter_history_messages',
  'query_rewriter_reasoning_effort',
  'query_rewriter_fail_open',
  'prompt_guard_model',
  'prompt_guard_timeout_seconds',
  'prompt_guard_block_controversial',
  'prompt_guard_fail_open',
  'contextualizer_model',
  'contextualizer_temperature',
  'contextualizer_max_tokens',
  'contextualizer_timeout_seconds',
  'contextualizer_concurrency',
  'contextualizer_rate_limit_max_retries',
  'contextualizer_rate_limit_max_wait_seconds',
  'contextualizer_reasoning_effort',
  'contextualizer_fail_open',
];

interface SettingsPageProps {
  collections: Collection[];
  activeCollectionId: string;
  onSelectCollection: (id: string) => void;
  modelSettings: ModelSettings | null;
  onRefreshCollections: () => Promise<void>;
  onRefreshModelSettings?: () => Promise<void>;
}

const OverrideBadge: React.FC<{ overridden: boolean }> = ({ overridden }) => (
  <span
    className={`px-2 py-0.5 rounded-full border text-[10px] font-medium ${overridden
      ? 'bg-emerald-500/12 border-emerald-400/30 text-emerald-300'
      : 'bg-white/[0.05] border-white/[0.10] text-slate-400'
      }`}
  >
    {overridden ? 'กำหนดเอง (DB)' : 'ค่าจาก .env'}
  </span>
);

const EnvSummaryStrip: React.FC<{ modelSettings: ModelSettings }> = ({
  modelSettings,
}) => (
  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
    <div className="aurora-glass-card rounded-[20px] p-4 space-y-1">
      <div className="text-[11px] text-slate-400">LLM Server API</div>
      <div
        className="text-slate-100 font-medium truncate"
        title={modelSettings.llm_api_base_url}
      >
        {modelSettings.llm_api_base_url || '-'}
      </div>
    </div>

    <div className="aurora-glass-card rounded-[20px] p-4 space-y-1">
      <div className="text-[11px] text-slate-400">ระบบ OCR</div>
      <div className="text-slate-100 font-medium truncate" title={modelSettings.ocr_model}>
        {modelSettings.ocr_model}
      </div>
    </div>

    <div className="aurora-glass-card rounded-[20px] p-4 space-y-1">
      <div className="text-[11px] text-slate-400">โมเดล Embedding</div>
      <div className="text-slate-100 font-medium truncate">
        {modelSettings.embedding_model} ({modelSettings.embedding_dimension}d)
      </div>
    </div>

    <div className="aurora-glass-card rounded-[20px] p-4 space-y-1">
      <div className="text-[11px] text-slate-400">Query Rewriter</div>
      <div
        className="text-slate-100 font-medium truncate"
        title={
          modelSettings.query_rewriter_provider === 'disabled'
            ? 'disabled'
            : modelSettings.query_rewriter_model || modelSettings.query_rewriter_provider
        }
      >
        {modelSettings.query_rewriter_provider === 'disabled'
          ? 'disabled'
          : modelSettings.query_rewriter_model || modelSettings.query_rewriter_provider}
      </div>
    </div>

    <div className="aurora-glass-card rounded-[20px] p-4 space-y-1">
      <div className="text-[11px] text-slate-400">Reranker</div>
      <div
        className="text-slate-100 font-medium truncate"
        title={
          modelSettings.reranker_provider === 'disabled'
            ? 'disabled'
            : modelSettings.reranker_model
        }
      >
        {modelSettings.reranker_provider === 'disabled'
          ? 'disabled'
          : modelSettings.reranker_model}
      </div>
    </div>

    <div className="aurora-glass-card rounded-[20px] p-4 space-y-1">
      <div className="text-[11px] text-slate-400">Prompt Guard</div>
      <div
        className="text-slate-100 font-medium truncate"
        title={
          modelSettings.prompt_guard_provider === 'disabled'
            ? 'disabled'
            : modelSettings.prompt_guard_model
        }
      >
        {modelSettings.prompt_guard_provider === 'disabled'
          ? 'disabled'
          : modelSettings.prompt_guard_model}
      </div>
    </div>

    <div className="aurora-glass-card rounded-[20px] p-4 space-y-1">
      <div className="text-[11px] text-slate-400">Contextualizer</div>
      <div
        className="text-slate-100 font-medium truncate"
        title={
          modelSettings.contextualizer_provider === 'disabled'
            ? 'disabled'
            : modelSettings.contextualizer_model || modelSettings.contextualizer_provider
        }
      >
        {modelSettings.contextualizer_provider === 'disabled'
          ? 'disabled'
          : modelSettings.contextualizer_model || modelSettings.contextualizer_provider}
      </div>
    </div>

    <div className="aurora-glass-card rounded-[20px] p-4 space-y-1.5">
      <div className="text-[11px] text-slate-400">No-Context Guard</div>
      <div>
        <span
          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-medium ${modelSettings.no_context_refusal_enabled
            ? 'bg-emerald-500/12 border-emerald-400/30 text-emerald-300'
            : 'bg-white/[0.06] border-white/[0.10] text-slate-300'
            }`}
        >
          {modelSettings.no_context_refusal_enabled ? 'เปิดใช้งาน' : 'ปิดใช้งาน'}
        </span>
      </div>
    </div>
  </div>
);

const HybridWeightBalance: React.FC<{
  denseWeight: number;
  lexicalWeight: number;
  onChangeDense: (dense: number) => void;
  onChangeLexical: (lexical: number) => void;
}> = ({ denseWeight, lexicalWeight, onChangeDense, onChangeLexical }) => {
  const total = Math.max(0, denseWeight) + Math.max(0, lexicalWeight);
  const densePct =
    total > 0
      ? Math.round((Math.max(0, denseWeight) / total) * MAX_PERCENT)
      : DEFAULT_WEIGHT_PERCENT;
  const lexicalPct = MAX_PERCENT - densePct;
  const sliderProgress = `${Math.min(MAX_PERCENT, Math.max(0, denseWeight * MAX_PERCENT))}%`;

  return (
    <div className="aurora-glass-panel rounded-2xl p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-xs font-medium text-slate-200">
            สัดส่วนการค้นหาแบบ Hybrid Search
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            ปรับน้ำหนักระหว่างความหมายเชิงลึก (Dense Vector) และการค้นหาคำตรงตัว (FTS + Trigram)
          </div>
        </div>
        <div className="flex items-center gap-3 text-[11px]">
          <span className="inline-flex items-center gap-1.5 text-blue-300 tabular-nums">
            <span className="w-2 h-2 rounded-full bg-blue-500" aria-hidden="true" />
            Dense Vector {densePct}%
          </span>
          <span className="inline-flex items-center gap-1.5 text-emerald-300 tabular-nums">
            <span className="w-2 h-2 rounded-full bg-emerald-400" aria-hidden="true" />
            Lexical {lexicalPct}%
          </span>
        </div>
      </div>

      {/* Real-time visual proportion bar (compositor-only scaleX) */}
      <div className="relative h-2 rounded-full bg-emerald-400/90 overflow-hidden">
        <div
          className="absolute inset-0 bg-blue-500 origin-left transition-transform duration-150 motion-reduce:transition-none"
          style={{ transform: `scaleX(${densePct / 100})` }}
        />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label htmlFor="collection-dense-weight" className="text-xs font-medium text-slate-300">
              น้ำหนัก Dense Vector
            </label>
            <span className="px-2 py-0.5 rounded-full bg-white/[0.08] text-[11px] text-slate-200 tabular-nums">
              {denseWeight.toFixed(2)}
            </span>
          </div>
          <input
            id="collection-dense-weight"
            name="dense_weight"
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={denseWeight}
            onChange={(e) => onChangeDense(Number(e.target.value))}
            style={{ '--range-progress': sliderProgress } as React.CSSProperties}
            className="aurora-range"
          />
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label htmlFor="collection-lexical-weight" className="text-xs font-medium text-slate-300">
              น้ำหนัก Lexical FTS + Trigram
            </label>
            <span className="px-2 py-0.5 rounded-full bg-white/[0.08] text-[11px] text-slate-200 tabular-nums">
              {lexicalWeight.toFixed(2)}
            </span>
          </div>
          <input
            id="collection-lexical-weight"
            name="lexical_weight"
            type="number"
            min={0}
            max={1}
            step={0.05}
            value={lexicalWeight}
            onChange={(e) => onChangeLexical(Number(e.target.value))}
            className="aurora-input w-full rounded-2xl px-3.5 py-2 text-xs tabular-nums"
          />
        </div>
      </div>
    </div>
  );
};

interface RuntimeSettingsPanelProps {
  onRefreshModelSettings?: () => Promise<void>;
}

const RuntimeSettingsPanel: React.FC<RuntimeSettingsPanelProps> = ({
  onRefreshModelSettings,
}) => {
  const modal = useModal();
  const [data, setData] = useState<RuntimeSettingsResponse | null>(null);
  const [form, setForm] = useState<RuntimeSettingsValues | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getRuntimeSettings()
      .then((res) => {
        if (cancelled) return;
        setData(res);
        setForm(res.effective);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError((err as Error).message);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const hasUnsavedChanges =
    data !== null &&
    form !== null &&
    (Object.keys(form) as RuntimeKey[]).some(
      (key) => form[key] !== data.effective[key]
    );

  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [hasUnsavedChanges]);

  if (loading) {
    return (
      <div role="status" aria-live="polite" className="aurora-glass-card rounded-[24px] p-10 text-center text-xs text-slate-400">
        กำลังโหลดการตั้งค่าระดับระบบ…
      </div>
    );
  }

  if (!data || !form) {
    return (
      <div className="aurora-glass-card rounded-[24px] p-8 text-center text-xs text-red-300">
        {error || 'ไม่สามารถโหลดการตั้งค่าระดับระบบได้'}
      </div>
    );
  }

  const overriddenSet = new Set<RuntimeKey>(data.overridden_keys);
  const isOverridden = (key: RuntimeKey) => overriddenSet.has(key);
  const advancedOverrideCount = ADVANCED_KEYS.filter((k) => overriddenSet.has(k)).length;
  const setField = <K extends RuntimeKey>(key: K, value: RuntimeSettingsValues[K]) => {
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const renderLabel = (label: string, key: RuntimeKey) => (
    <div className="flex items-center justify-between gap-2 mb-1.5">
      <label htmlFor={`runtime-${key}`} className="text-xs font-medium text-slate-300">
        {label}
      </label>
      <OverrideBadge overridden={isOverridden(key)} />
    </div>
  );

  const renderDefaultHint = (key: RuntimeKey) =>
    isOverridden(key) ? (
      <div className="text-[10px] text-slate-400 mt-1">
        ค่าเริ่มต้น .env: <span className="text-slate-300">{String(data.defaults[key])}</span>
      </div>
    ) : null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      const payload: RuntimeSettingsUpdate = {};
      const keys = Object.keys(form) as RuntimeKey[];
      for (const key of keys) {
        if (form[key] !== data.effective[key]) {
          const nextValue = form[key];
          const defaultValue = data.defaults[key];
          (payload as Record<string, unknown>)[key] =
            nextValue === defaultValue ? null : nextValue;
        }
      }
      if (Object.keys(payload).length === 0) {
        setMessage('ไม่มีการเปลี่ยนแปลงค่า');
        return;
      }
      const updated = await api.updateRuntimeSettings(payload);
      setData(updated);
      setForm(updated.effective);
      await onRefreshModelSettings?.();
      setMessage('บันทึกการตั้งค่าระดับระบบเรียบร้อยแล้ว');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleResetAll = async () => {
    const confirmed = await modal.confirm({
      title: 'คืนค่าเริ่มต้นจาก .env ทั้งหมด?',
      description: `ระบบจะล้างค่าที่กำหนดเองผ่านฐานข้อมูลทั้งหมด ${data.overridden_keys.length} ค่า และกลับไปใช้ค่าเริ่มต้นจากไฟล์ .env`,
      confirmLabel: 'คืนค่าเริ่มต้น',
      cancelLabel: 'ยกเลิก',
    });
    if (!confirmed) return;

    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      const updated = await api.updateRuntimeSettings({ reset_all: true });
      setData(updated);
      setForm(updated.effective);
      await onRefreshModelSettings?.();
      setMessage('คืนค่าการตั้งค่าระดับระบบกลับไปใช้ .env ทั้งหมดแล้ว');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSave} className="space-y-5">
      {/* Section 1: Retrieval & Context Budget */}
      <section className="aurora-glass-card rounded-[24px] p-6 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-slate-100">
            เกณฑ์การค้นหาและบริบท (Retrieval &amp; Context Budget)
          </h2>
          <p className="text-[11px] text-slate-400 mt-0.5">
            มีผลทันทีกับคำถามถัดไปทั้งจากหน้าแชทและ External API (ไม่มีผลย้อนหลังต่อข้อความเดิม)
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            {renderLabel('Min Vector Similarity (0–1)', 'retrieval_min_vector_similarity')}
            <input
              id="runtime-retrieval_min_vector_similarity"
              name="retrieval_min_vector_similarity"
              type="number"
              min={0}
              max={1}
              step={0.01}
              value={form.retrieval_min_vector_similarity}
              onChange={(e) =>
                setField('retrieval_min_vector_similarity', Number(e.target.value))
              }
              className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
            />
            {renderDefaultHint('retrieval_min_vector_similarity')}
          </div>

          <div>
            {renderLabel('Exact Lexical Trgm (0–1)', 'retrieval_exact_lexical_trgm_threshold')}
            <input
              id="runtime-retrieval_exact_lexical_trgm_threshold"
              name="retrieval_exact_lexical_trgm_threshold"
              type="number"
              min={0}
              max={1}
              step={0.01}
              value={form.retrieval_exact_lexical_trgm_threshold}
              onChange={(e) =>
                setField('retrieval_exact_lexical_trgm_threshold', Number(e.target.value))
              }
              className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
            />
            {renderDefaultHint('retrieval_exact_lexical_trgm_threshold')}
          </div>

          <div>
            {renderLabel('Min Reranker Score (0–1)', 'retrieval_min_reranker_score')}
            <input
              id="runtime-retrieval_min_reranker_score"
              name="retrieval_min_reranker_score"
              type="number"
              min={0}
              max={1}
              step={0.01}
              value={form.retrieval_min_reranker_score}
              onChange={(e) => setField('retrieval_min_reranker_score', Number(e.target.value))}
              className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
            />
            {renderDefaultHint('retrieval_min_reranker_score')}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            {renderLabel('Max Context Chars (500–32000)', 'llm_max_context_chars')}
            <input
              id="runtime-llm_max_context_chars"
              name="llm_max_context_chars"
              type="number"
              min={500}
              max={32000}
              step={100}
              value={form.llm_max_context_chars}
              onChange={(e) => setField('llm_max_context_chars', Number(e.target.value))}
              className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
            />
            {renderDefaultHint('llm_max_context_chars')}
          </div>

          <div>
            {renderLabel('Max History Message Chars (100–8000)', 'llm_max_history_message_chars')}
            <input
              id="runtime-llm_max_history_message_chars"
              name="llm_max_history_message_chars"
              type="number"
              min={100}
              max={8000}
              step={50}
              value={form.llm_max_history_message_chars}
              onChange={(e) => setField('llm_max_history_message_chars', Number(e.target.value))}
              className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
            />
            {renderDefaultHint('llm_max_history_message_chars')}
          </div>
        </div>
      </section>

      {/* Section 2: Main Answer LLM */}
      <section className="aurora-glass-card rounded-[24px] p-6 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-slate-100">
            โมเดลภาษาหลัก (Main Answer LLM)
          </h2>
          <p className="text-[11px] text-slate-400 mt-0.5">
            กำหนดชื่อโมเดลเริ่มต้น รายการโมเดลในตัวเลือก และระดับ reasoning effort (Server URL และ API Key ยังคงอยู่ใน .env)
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            {renderLabel('Default LLM Model', 'llm_model')}
            <input
              id="runtime-llm_model"
              name="llm_model"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={form.llm_model}
              onChange={(e) => setField('llm_model', e.target.value)}
              className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs"
              required
            />
            {renderDefaultHint('llm_model')}
          </div>

          <div>
            {renderLabel('Reasoning Effort', 'llm_reasoning_effort')}
            <div className="relative">
              <select
                id="runtime-llm_reasoning_effort"
                name="llm_reasoning_effort"
                value={form.llm_reasoning_effort}
                onChange={(e) =>
                  setField('llm_reasoning_effort', e.target.value as ReasoningEffort)
                }
                className="aurora-input w-full appearance-none rounded-2xl pl-3.5 pr-9 py-2.5 text-xs cursor-pointer"
              >
                {REASONING_OPTIONS.map((opt) => (
                  <option key={opt} value={opt} className="bg-[#171a21] text-slate-100">
                    {opt}
                  </option>
                ))}
              </select>
              <ChevronDownIcon className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2" />
            </div>
            {renderDefaultHint('llm_reasoning_effort')}
          </div>
        </div>

        <div>
          {renderLabel('Available Models (คั่นด้วย comma)', 'llm_available_models')}
          <input
            id="runtime-llm_available_models"
            name="llm_available_models"
            type="text"
            autoComplete="off"
            spellCheck={false}
            value={form.llm_available_models}
            onChange={(e) => setField('llm_available_models', e.target.value)}
            placeholder="qwen3:8b,qwen3:14b…"
            className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs"
          />
          {renderDefaultHint('llm_available_models')}
        </div>
      </section>

      {/* Section 3: Feature Toggles & Providers */}
      <section className="aurora-glass-card rounded-[24px] p-6 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-slate-100">
            ฟีเจอร์เสริมและความปลอดภัย (Feature Toggles &amp; Providers)
          </h2>
          <p className="text-[11px] text-slate-400 mt-0.5">
            สลับเปิด/ปิดหรือเลือกชนิด provider (Endpoint URL และ API Key ต้องตั้งค่าไว้ใน .env ก่อนเปิดใช้งาน)
          </p>
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-end">
            <OverrideBadge overridden={isOverridden('no_context_refusal_enabled')} />
          </div>
          <ToggleSwitch
            id="runtime-no_context_refusal_enabled"
            checked={form.no_context_refusal_enabled}
            onChange={(checked) => setField('no_context_refusal_enabled', checked)}
            label="เปิดใช้งาน No-Context Refusal Guardrail"
            description="ปฏิเสธคำถามทันทีเมื่อค้นไม่พบเอกสารที่ผ่านเกณฑ์ความเกี่ยวข้อง (มีผลกับชุดข้อมูลที่ปิด Hybrid Mode / ใช้ Strict RAG)"
          />
          {renderDefaultHint('no_context_refusal_enabled')}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
          <div>
            {renderLabel('Reranker Provider', 'reranker_provider')}
            <div className="relative">
              <select
                id="runtime-reranker_provider"
                name="reranker_provider"
                value={form.reranker_provider}
                onChange={(e) =>
                  setField('reranker_provider', e.target.value as RerankerProvider)
                }
                className="aurora-input w-full appearance-none rounded-2xl pl-3.5 pr-9 py-2.5 text-xs cursor-pointer"
              >
                {RERANKER_OPTIONS.map((opt) => (
                  <option key={opt} value={opt} className="bg-[#171a21] text-slate-100">
                    {opt}
                  </option>
                ))}
              </select>
              <ChevronDownIcon className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2" />
            </div>
            {renderDefaultHint('reranker_provider')}
          </div>

          <div>
            {renderLabel('Prompt Guard Provider', 'prompt_guard_provider')}
            <div className="relative">
              <select
                id="runtime-prompt_guard_provider"
                name="prompt_guard_provider"
                value={form.prompt_guard_provider}
                onChange={(e) =>
                  setField('prompt_guard_provider', e.target.value as SubLLMProvider)
                }
                className="aurora-input w-full appearance-none rounded-2xl pl-3.5 pr-9 py-2.5 text-xs cursor-pointer"
              >
                {SUB_LLM_OPTIONS.map((opt) => (
                  <option key={opt} value={opt} className="bg-[#171a21] text-slate-100">
                    {opt}
                  </option>
                ))}
              </select>
              <ChevronDownIcon className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2" />
            </div>
            {renderDefaultHint('prompt_guard_provider')}
          </div>

          <div>
            {renderLabel('Query Rewriter Provider', 'query_rewriter_provider')}
            <div className="relative">
              <select
                id="runtime-query_rewriter_provider"
                name="query_rewriter_provider"
                value={form.query_rewriter_provider}
                onChange={(e) =>
                  setField('query_rewriter_provider', e.target.value as SubLLMProvider)
                }
                className="aurora-input w-full appearance-none rounded-2xl pl-3.5 pr-9 py-2.5 text-xs cursor-pointer"
              >
                {SUB_LLM_OPTIONS.map((opt) => (
                  <option key={opt} value={opt} className="bg-[#171a21] text-slate-100">
                    {opt}
                  </option>
                ))}
              </select>
              <ChevronDownIcon className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2" />
            </div>
            {renderDefaultHint('query_rewriter_provider')}
          </div>

          <div>
            {renderLabel('Contextualizer Provider', 'contextualizer_provider')}
            <div className="relative">
              <select
                id="runtime-contextualizer_provider"
                name="contextualizer_provider"
                value={form.contextualizer_provider}
                onChange={(e) =>
                  setField('contextualizer_provider', e.target.value as SubLLMProvider)
                }
                className="aurora-input w-full appearance-none rounded-2xl pl-3.5 pr-9 py-2.5 text-xs cursor-pointer"
              >
                {SUB_LLM_OPTIONS.map((opt) => (
                  <option key={opt} value={opt} className="bg-[#171a21] text-slate-100">
                    {opt}
                  </option>
                ))}
              </select>
              <ChevronDownIcon className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2" />
            </div>
            <div className="text-[10px] text-amber-300/90 mt-1">
              มีผลกับงานอัปโหลดเอกสารใหม่หรือการสั่ง Re-index ใน ARQ Worker เท่านั้น
            </div>
            {renderDefaultHint('contextualizer_provider')}
          </div>
        </div>
      </section>

      {/* Section 4: External Integration API */}
      <section className="aurora-glass-card rounded-[24px] p-6 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-slate-100">External Integration API</h2>
          <p className="text-[11px] text-slate-400 mt-0.5">
            ใช้สร้างตัวอย่าง .env และ curl snippet ตอนออก API Token ใหม่ในหน้า API Keys
          </p>
        </div>

        <div>
          {renderLabel('Public Base URL', 'external_api_public_base_url')}
          <input
            id="runtime-external_api_public_base_url"
            name="external_api_public_base_url"
            type="url"
            autoComplete="url"
            spellCheck={false}
            value={form.external_api_public_base_url}
            onChange={(e) => setField('external_api_public_base_url', e.target.value)}
            placeholder="http://localhost:8000"
            className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs"
            required
          />
          {renderDefaultHint('external_api_public_base_url')}
        </div>
      </section>

      {/* Section 5: Collapsible Advanced Tuning (25 keys) */}
      <section className="aurora-glass-card rounded-[24px] overflow-hidden">
        <button
          type="button"
          onClick={() => setAdvancedOpen((prev) => !prev)}
          aria-expanded={advancedOpen}
          className={cn(
            'w-full px-6 py-4 flex items-center justify-between gap-3 text-left hover:bg-white/[0.03] transition-colors cursor-pointer rounded-[24px]',
            FOCUS_RING
          )}
        >
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-slate-100">
                การตั้งค่าขั้นสูง (Advanced Tuning — 25 ค่า)
              </h2>
              {advancedOverrideCount > 0 && (
                <span className="px-2 py-0.5 rounded-full border border-emerald-400/30 bg-emerald-500/12 text-[10px] font-medium text-emerald-300 tabular-nums">
                  กำหนดเอง {advancedOverrideCount} ค่า
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              ปรับค่า OCR DPI, Retry/Timeout, และพารามิเตอร์ย่อยของ Query Rewriter, Prompt Guard, Contextualizer
            </p>
          </div>
          <ChevronDownIcon
            className={`w-4 h-4 text-slate-400 transition-transform motion-reduce:transition-none ${advancedOpen ? 'rotate-180' : ''}`}
          />
        </button>

        {advancedOpen && (
          <div className="px-6 pb-6 pt-2 border-t border-white/[0.06] space-y-6">
            {/* 5.1 OCR Client */}
            <div className="space-y-3">
              <div>
                <h3 className="text-xs font-semibold text-slate-200">OCR Client (ARQ Worker)</h3>
                <p className="text-[10px] text-amber-300/90 mt-0.5">
                  มีผลกับงานอัปโหลดเอกสารใหม่ใน ARQ Worker เท่านั้น
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  {renderLabel('OCR Render DPI (72–400)', 'ocr_render_dpi')}
                  <input
                    id="runtime-ocr_render_dpi"
                    name="ocr_render_dpi"
                    type="number"
                    min={72}
                    max={400}
                    value={form.ocr_render_dpi}
                    onChange={(e) => setField('ocr_render_dpi', Number(e.target.value))}
                    className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
                  />
                  {renderDefaultHint('ocr_render_dpi')}
                </div>
                <div>
                  {renderLabel('OCR Timeout (วินาที, >=10)', 'ocr_timeout_seconds')}
                  <input
                    id="runtime-ocr_timeout_seconds"
                    name="ocr_timeout_seconds"
                    type="number"
                    min={10}
                    step={1}
                    value={form.ocr_timeout_seconds}
                    onChange={(e) => setField('ocr_timeout_seconds', Number(e.target.value))}
                    className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
                  />
                  {renderDefaultHint('ocr_timeout_seconds')}
                </div>
              </div>
            </div>

            {/* 5.2 Main LLM Retry & Reranker Timeout */}
            <div className="space-y-3 pt-4 border-t border-white/[0.06]">
              <h3 className="text-xs font-semibold text-slate-200">
                Main LLM Retry &amp; Reranker Timeout
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  {renderLabel('LLM Max Retries (0–5)', 'llm_rate_limit_max_retries')}
                  <input
                    id="runtime-llm_rate_limit_max_retries"
                    name="llm_rate_limit_max_retries"
                    type="number"
                    min={0}
                    max={5}
                    value={form.llm_rate_limit_max_retries}
                    onChange={(e) => setField('llm_rate_limit_max_retries', Number(e.target.value))}
                    className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
                  />
                  {renderDefaultHint('llm_rate_limit_max_retries')}
                </div>
                <div>
                  {renderLabel('LLM Max Wait (วินาที, 0–60)', 'llm_rate_limit_max_wait_seconds')}
                  <input
                    id="runtime-llm_rate_limit_max_wait_seconds"
                    name="llm_rate_limit_max_wait_seconds"
                    type="number"
                    min={0}
                    max={60}
                    step={0.5}
                    value={form.llm_rate_limit_max_wait_seconds}
                    onChange={(e) =>
                      setField('llm_rate_limit_max_wait_seconds', Number(e.target.value))
                    }
                    className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
                  />
                  {renderDefaultHint('llm_rate_limit_max_wait_seconds')}
                </div>
                <div>
                  {renderLabel('Reranker Timeout (0.5–60s)', 'reranker_timeout_seconds')}
                  <input
                    id="runtime-reranker_timeout_seconds"
                    name="reranker_timeout_seconds"
                    type="number"
                    min={0.5}
                    max={60}
                    step={0.5}
                    value={form.reranker_timeout_seconds}
                    onChange={(e) => setField('reranker_timeout_seconds', Number(e.target.value))}
                    className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
                  />
                  {renderDefaultHint('reranker_timeout_seconds')}
                </div>
              </div>
            </div>

            {/* 5.3 Query Rewriter Tuning */}
            <div className="space-y-3 pt-4 border-t border-white/[0.06]">
              <h3 className="text-xs font-semibold text-slate-200">Query Rewriter Tuning</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  {renderLabel('Model Name', 'query_rewriter_model')}
                  <input
                    id="runtime-query_rewriter_model"
                    name="query_rewriter_model"
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    value={form.query_rewriter_model}
                    onChange={(e) => setField('query_rewriter_model', e.target.value)}
                    placeholder="เช่น qwen3:4b…"
                    className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs"
                  />
                  {renderDefaultHint('query_rewriter_model')}
                </div>
                <div>
                  {renderLabel('Reasoning Effort', 'query_rewriter_reasoning_effort')}
                  <div className="relative">
                    <select
                      id="runtime-query_rewriter_reasoning_effort"
                      name="query_rewriter_reasoning_effort"
                      value={form.query_rewriter_reasoning_effort}
                      onChange={(e) =>
                        setField('query_rewriter_reasoning_effort', e.target.value as ReasoningEffort)
                      }
                      className="aurora-input w-full appearance-none rounded-2xl pl-3.5 pr-9 py-2.5 text-xs cursor-pointer"
                    >
                      {REASONING_OPTIONS.map((opt) => (
                        <option key={opt} value={opt} className="bg-[#171a21] text-slate-100">
                          {opt}
                        </option>
                      ))}
                    </select>
                    <ChevronDownIcon className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2" />
                  </div>
                  {renderDefaultHint('query_rewriter_reasoning_effort')}
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                <div>
                  {renderLabel('Temp (0–1)', 'query_rewriter_temperature')}
                  <input
                    id="runtime-query_rewriter_temperature"
                    name="query_rewriter_temperature"
                    type="number"
                    min={0}
                    max={1}
                    step={0.05}
                    value={form.query_rewriter_temperature}
                    onChange={(e) => setField('query_rewriter_temperature', Number(e.target.value))}
                    className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
                  />
                  {renderDefaultHint('query_rewriter_temperature')}
                </div>
                <div>
                  {renderLabel('Max Tokens (32–1024)', 'query_rewriter_max_tokens')}
                  <input
                    id="runtime-query_rewriter_max_tokens"
                    name="query_rewriter_max_tokens"
                    type="number"
                    min={32}
                    max={1024}
                    value={form.query_rewriter_max_tokens}
                    onChange={(e) => setField('query_rewriter_max_tokens', Number(e.target.value))}
                    className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
                  />
                  {renderDefaultHint('query_rewriter_max_tokens')}
                </div>
                <div>
                  {renderLabel('Timeout (0.5–30s)', 'query_rewriter_timeout_seconds')}
                  <input
                    id="runtime-query_rewriter_timeout_seconds"
                    name="query_rewriter_timeout_seconds"
                    type="number"
                    min={0.5}
                    max={30}
                    step={0.5}
                    value={form.query_rewriter_timeout_seconds}
                    onChange={(e) =>
                      setField('query_rewriter_timeout_seconds', Number(e.target.value))
                    }
                    className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
                  />
                  {renderDefaultHint('query_rewriter_timeout_seconds')}
                </div>
                <div>
                  {renderLabel('History Msgs (0–20)', 'query_rewriter_history_messages')}
                  <input
                    id="runtime-query_rewriter_history_messages"
                    name="query_rewriter_history_messages"
                    type="number"
                    min={0}
                    max={20}
                    value={form.query_rewriter_history_messages}
                    onChange={(e) =>
                      setField('query_rewriter_history_messages', Number(e.target.value))
                    }
                    className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
                  />
                  {renderDefaultHint('query_rewriter_history_messages')}
                </div>
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-end">
                  <OverrideBadge overridden={isOverridden('query_rewriter_fail_open')} />
                </div>
                <ToggleSwitch
                  id="runtime-query_rewriter_fail_open"
                  checked={form.query_rewriter_fail_open}
                  onChange={(checked) => setField('query_rewriter_fail_open', checked)}
                  label="Query Rewriter Fail-Open"
                  description="หาก Rewriter ล่มหรือ timeout ให้กลับไปใช้คำถามเดิมแทนการหยุดทำงาน"
                />
                {renderDefaultHint('query_rewriter_fail_open')}
              </div>
            </div>

            {/* 5.4 Prompt Guard Tuning */}
            <div className="space-y-3 pt-4 border-t border-white/[0.06]">
              <h3 className="text-xs font-semibold text-slate-200">Prompt Guard Tuning</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  {renderLabel('Model Name', 'prompt_guard_model')}
                  <input
                    id="runtime-prompt_guard_model"
                    name="prompt_guard_model"
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    value={form.prompt_guard_model}
                    onChange={(e) => setField('prompt_guard_model', e.target.value)}
                    placeholder="sileader/qwen3guard:0.6b…"
                    className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs"
                  />
                  {renderDefaultHint('prompt_guard_model')}
                </div>
                <div>
                  {renderLabel('Timeout (0.2–30s)', 'prompt_guard_timeout_seconds')}
                  <input
                    id="runtime-prompt_guard_timeout_seconds"
                    name="prompt_guard_timeout_seconds"
                    type="number"
                    min={0.2}
                    max={30}
                    step={0.1}
                    value={form.prompt_guard_timeout_seconds}
                    onChange={(e) => setField('prompt_guard_timeout_seconds', Number(e.target.value))}
                    className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
                  />
                  {renderDefaultHint('prompt_guard_timeout_seconds')}
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <div className="flex items-center justify-end">
                    <OverrideBadge overridden={isOverridden('prompt_guard_block_controversial')} />
                  </div>
                  <ToggleSwitch
                    id="runtime-prompt_guard_block_controversial"
                    checked={form.prompt_guard_block_controversial}
                    onChange={(checked) => setField('prompt_guard_block_controversial', checked)}
                    label="Block Controversial"
                    description="บล็อกคำถามที่จัดอยู่ในกลุ่ม Controversial นอกเหนือจาก Unsafe"
                  />
                  {renderDefaultHint('prompt_guard_block_controversial')}
                </div>
                <div className="space-y-1">
                  <div className="flex items-center justify-end">
                    <OverrideBadge overridden={isOverridden('prompt_guard_fail_open')} />
                  </div>
                  <ToggleSwitch
                    id="runtime-prompt_guard_fail_open"
                    checked={form.prompt_guard_fail_open}
                    onChange={(checked) => setField('prompt_guard_fail_open', checked)}
                    label="Prompt Guard Fail-Open"
                    description="หาก Guard ล่มหรือ timeout ให้ปล่อยผ่านแทนการบล็อกทุกคำถาม"
                  />
                  {renderDefaultHint('prompt_guard_fail_open')}
                </div>
              </div>
            </div>

            {/* 5.5 Contextualizer Tuning */}
            <div className="space-y-3 pt-4 border-t border-white/[0.06]">
              <div>
                <h3 className="text-xs font-semibold text-slate-200">
                  Contextualizer Tuning (ARQ Worker)
                </h3>
                <p className="text-[10px] text-amber-300/90 mt-0.5">
                  มีผลกับงานอัปโหลดเอกสารใหม่หรือการสั่ง Re-index ใน ARQ Worker เท่านั้น
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  {renderLabel('Model Name', 'contextualizer_model')}
                  <input
                    id="runtime-contextualizer_model"
                    name="contextualizer_model"
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    value={form.contextualizer_model}
                    onChange={(e) => setField('contextualizer_model', e.target.value)}
                    placeholder="เช่น qwen3:4b…"
                    className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs"
                  />
                  {renderDefaultHint('contextualizer_model')}
                </div>
                <div>
                  {renderLabel('Reasoning Effort', 'contextualizer_reasoning_effort')}
                  <div className="relative">
                    <select
                      id="runtime-contextualizer_reasoning_effort"
                      name="contextualizer_reasoning_effort"
                      value={form.contextualizer_reasoning_effort}
                      onChange={(e) =>
                        setField('contextualizer_reasoning_effort', e.target.value as ReasoningEffort)
                      }
                      className="aurora-input w-full appearance-none rounded-2xl pl-3.5 pr-9 py-2.5 text-xs cursor-pointer"
                    >
                      {REASONING_OPTIONS.map((opt) => (
                        <option key={opt} value={opt} className="bg-[#171a21] text-slate-100">
                          {opt}
                        </option>
                      ))}
                    </select>
                    <ChevronDownIcon className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2" />
                  </div>
                  {renderDefaultHint('contextualizer_reasoning_effort')}
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                <div>
                  {renderLabel('Temp (0–1)', 'contextualizer_temperature')}
                  <input
                    id="runtime-contextualizer_temperature"
                    name="contextualizer_temperature"
                    type="number"
                    min={0}
                    max={1}
                    step={0.05}
                    value={form.contextualizer_temperature}
                    onChange={(e) => setField('contextualizer_temperature', Number(e.target.value))}
                    className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
                  />
                  {renderDefaultHint('contextualizer_temperature')}
                </div>
                <div>
                  {renderLabel('Max Tokens (32–512)', 'contextualizer_max_tokens')}
                  <input
                    id="runtime-contextualizer_max_tokens"
                    name="contextualizer_max_tokens"
                    type="number"
                    min={32}
                    max={512}
                    value={form.contextualizer_max_tokens}
                    onChange={(e) => setField('contextualizer_max_tokens', Number(e.target.value))}
                    className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
                  />
                  {renderDefaultHint('contextualizer_max_tokens')}
                </div>
                <div>
                  {renderLabel('Timeout (1–60s)', 'contextualizer_timeout_seconds')}
                  <input
                    id="runtime-contextualizer_timeout_seconds"
                    name="contextualizer_timeout_seconds"
                    type="number"
                    min={1}
                    max={60}
                    step={0.5}
                    value={form.contextualizer_timeout_seconds}
                    onChange={(e) =>
                      setField('contextualizer_timeout_seconds', Number(e.target.value))
                    }
                    className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
                  />
                  {renderDefaultHint('contextualizer_timeout_seconds')}
                </div>
                <div>
                  {renderLabel('Concurrency (1–16)', 'contextualizer_concurrency')}
                  <input
                    id="runtime-contextualizer_concurrency"
                    name="contextualizer_concurrency"
                    type="number"
                    min={1}
                    max={16}
                    value={form.contextualizer_concurrency}
                    onChange={(e) => setField('contextualizer_concurrency', Number(e.target.value))}
                    className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
                  />
                  {renderDefaultHint('contextualizer_concurrency')}
                </div>
                <div>
                  {renderLabel('Max Retries (0–5)', 'contextualizer_rate_limit_max_retries')}
                  <input
                    id="runtime-contextualizer_rate_limit_max_retries"
                    name="contextualizer_rate_limit_max_retries"
                    type="number"
                    min={0}
                    max={5}
                    value={form.contextualizer_rate_limit_max_retries}
                    onChange={(e) =>
                      setField('contextualizer_rate_limit_max_retries', Number(e.target.value))
                    }
                    className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
                  />
                  {renderDefaultHint('contextualizer_rate_limit_max_retries')}
                </div>
                <div>
                  {renderLabel('Max Wait (0–60s)', 'contextualizer_rate_limit_max_wait_seconds')}
                  <input
                    id="runtime-contextualizer_rate_limit_max_wait_seconds"
                    name="contextualizer_rate_limit_max_wait_seconds"
                    type="number"
                    min={0}
                    max={60}
                    step={0.5}
                    value={form.contextualizer_rate_limit_max_wait_seconds}
                    onChange={(e) =>
                      setField('contextualizer_rate_limit_max_wait_seconds', Number(e.target.value))
                    }
                    className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
                  />
                  {renderDefaultHint('contextualizer_rate_limit_max_wait_seconds')}
                </div>
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-end">
                  <OverrideBadge overridden={isOverridden('contextualizer_fail_open')} />
                </div>
                <ToggleSwitch
                  id="runtime-contextualizer_fail_open"
                  checked={form.contextualizer_fail_open}
                  onChange={(checked) => setField('contextualizer_fail_open', checked)}
                  label="Contextualizer Fail-Open"
                  description="หากสร้างบริบทไม่สำเร็จ ให้ทำ Index ต่อด้วยเนื้อหาเดิมแทนการให้ Job ล้มเหลว"
                />
                {renderDefaultHint('contextualizer_fail_open')}
              </div>
            </div>
          </div>
        )}
      </section>

      {message && <AlertBanner variant="success">{message}</AlertBanner>}
      {error && <AlertBanner variant="error">{error}</AlertBanner>}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-[11px] text-slate-400 tabular-nums">
          {data.overridden_keys.length > 0
            ? `กำหนดเองผ่าน DB อยู่ ${data.overridden_keys.length} ค่า`
            : 'กำลังใช้ค่าเริ่มต้นจากไฟล์ .env ทั้งหมด'}
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            disabled={saving || data.overridden_keys.length === 0}
            onClick={() => void handleResetAll()}
            className={cn(
              'px-5 py-2.5 rounded-full border border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.08] disabled:opacity-40 text-slate-200 text-xs font-medium cursor-pointer',
              PRESS_FEEDBACK,
              FOCUS_RING
            )}
          >
            คืนค่าเริ่มต้น (.env)
          </button>
          <button
            type="submit"
            disabled={saving}
            className={cn(
              'px-6 py-2.5 rounded-full bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer',
              PRESS_FEEDBACK,
              FOCUS_RING
            )}
          >
            {saving ? 'กำลังบันทึก…' : 'บันทึกการตั้งค่าระบบ'}
          </button>
        </div>
      </div>
    </form>
  );
};

function readInitialSettingsTab(): SettingsTab {
  return readQueryParam('tab') === 'runtime' ? 'runtime' : 'collection';
}

export const SettingsPage: React.FC<SettingsPageProps> = ({
  collections,
  activeCollectionId,
  onSelectCollection,
  modelSettings,
  onRefreshCollections,
  onRefreshModelSettings,
}) => {
  const activeCollection = collections.find((c) => c.id === activeCollectionId);
  const [activeTab, setActiveTab] = useState<SettingsTab>(() => readInitialSettingsTab());
  const [drafts, setDrafts] = useState<Record<string, CollectionSettings>>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    replaceQueryParams({ tab: activeTab === 'runtime' ? 'runtime' : null });
  }, [activeTab]);

  useEffect(() => {
    const handlePopState = () => {
      setActiveTab(readInitialSettingsTab());
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const hasUnsavedCollectionDraft = activeCollection
    ? Boolean(drafts[activeCollection.id])
    : false;

  useEffect(() => {
    if (!hasUnsavedCollectionDraft) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [hasUnsavedCollectionDraft]);

  const form: CollectionSettings | null = activeCollection
    ? drafts[activeCollection.id] ?? {
      ...activeCollection.settings,
      allow_general_chat: activeCollection.settings.allow_general_chat ?? true,
      llm_model:
        activeCollection.settings.llm_model || modelSettings?.llm_default_model || '',
    }
    : null;

  const setForm = (next: CollectionSettings) => {
    if (!activeCollection) return;
    setDrafts((prev) => ({ ...prev, [activeCollection.id]: next }));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeCollection || !form) return;
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      await api.updateCollection(activeCollection.id, { settings: form });
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[activeCollection.id];
        return next;
      });
      await onRefreshCollections();
      setMessage('บันทึกการตั้งค่า RAG ของชุดข้อมูลเรียบร้อยแล้ว');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const tempProgress = form
    ? `${Math.min(MAX_PERCENT, Math.max(0, form.temperature * MAX_PERCENT))}%`
    : '0%';

  return (
    <AuroraPageShell maxWidthClass="max-w-4xl">
      <div className="flex flex-wrap items-center justify-between gap-4 relative z-20">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-100 drop-shadow-[0_2px_16px_rgba(16,185,129,0.14)]">
            ตั้งค่า RAG และโมเดล
          </h1>
        </div>
        {activeTab === 'collection' && activeCollection && (
          <CollectionSelector
            collections={collections}
            activeCollectionId={activeCollectionId}
            onSelectCollection={onSelectCollection}
            variant="glass"
            placement="bottom"
            align="right"
          />
        )}
      </div>

      {/* Mode Switcher */}
      <div role="tablist" aria-label="ประเภทการตั้งค่า" className="inline-flex p-1 rounded-full bg-white/[0.05] border border-white/[0.08] w-fit">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'collection'}
          onClick={() => setActiveTab('collection')}
          className={cn(
            'relative px-4 py-1.5 rounded-full text-xs font-medium cursor-pointer',
            activeTab === 'collection' ? 'text-white' : 'text-slate-300 hover:text-slate-100',
            PRESS_FEEDBACK,
            FOCUS_RING
          )}
        >
          {activeTab === 'collection' && (
            <motion.span
              layoutId="settings-mode-pill"
              transition={APPLE_SPRING_CONTROL}
              aria-hidden="true"
              className="absolute inset-0 rounded-full bg-blue-600 shadow-sm"
            />
          )}
          <span className="relative z-10">ตั้งค่ารายชุดข้อมูล</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'runtime'}
          onClick={() => setActiveTab('runtime')}
          className={cn(
            'relative px-4 py-1.5 rounded-full text-xs font-medium cursor-pointer',
            activeTab === 'runtime' ? 'text-white' : 'text-slate-300 hover:text-slate-100',
            PRESS_FEEDBACK,
            FOCUS_RING
          )}
        >
          {activeTab === 'runtime' && (
            <motion.span
              layoutId="settings-mode-pill"
              transition={APPLE_SPRING_CONTROL}
              aria-hidden="true"
              className="absolute inset-0 rounded-full bg-blue-600 shadow-sm"
            />
          )}
          <span className="relative z-10">ตั้งค่าระดับระบบ (Runtime)</span>
        </button>
      </div>

      {activeTab === 'runtime' ? (
        <RuntimeSettingsPanel onRefreshModelSettings={onRefreshModelSettings} />
      ) : !activeCollection || !form ? (
        <div className="aurora-glass-card rounded-[24px] p-10 text-center text-sm text-slate-300">
          กรุณาเลือกหรือสร้างชุดข้อมูลก่อนเพื่อปรับแต่งการตั้งค่า
        </div>
      ) : (
        <>
          {modelSettings && <EnvSummaryStrip modelSettings={modelSettings} />}

          <form onSubmit={handleSave} className="space-y-5">
            {/* Section 1: Model & Retrieval */}
            <section className="aurora-glass-card rounded-[24px] p-6 space-y-5">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">โมเดลและการค้นหา</h2>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  กำหนดโมเดลภาษาและพารามิเตอร์การดึงบริบทอ้างอิงสำหรับชุดข้อมูล &ldquo;{activeCollection.name}&rdquo;
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="collection-llm-model" className="block text-xs font-medium text-slate-300 mb-1.5">
                    โมเดล LLM หลัก
                  </label>
                  <div className="relative">
                    <select
                      id="collection-llm-model"
                      name="llm_model"
                      value={form.llm_model ?? ''}
                      onChange={(e) => setForm({ ...form, llm_model: e.target.value })}
                      className="aurora-input w-full appearance-none rounded-2xl pl-3.5 pr-9 py-2.5 text-xs cursor-pointer"
                    >
                      {(modelSettings?.llm_available_models ?? []).map((m) => (
                        <option key={m} value={m} className="bg-[#171a21] text-slate-100">
                          {m}
                        </option>
                      ))}
                    </select>
                    <ChevronDownIcon className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2" />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label htmlFor="collection-top-k" className="text-xs font-medium text-slate-300">
                      จำนวน Parent Sections (Top-K)
                    </label>
                    <span className="px-2 py-0.5 rounded-full bg-white/[0.08] text-[11px] text-slate-200 tabular-nums">
                      {form.top_k} ส่วน
                    </span>
                  </div>
                  <input
                    id="collection-top-k"
                    name="top_k"
                    type="number"
                    min={1}
                    max={20}
                    value={form.top_k}
                    onChange={(e) => setForm({ ...form, top_k: Number(e.target.value) })}
                    className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
                  />
                </div>

                <div className="space-y-2 pt-1">
                  <div className="flex items-center justify-between">
                    <label htmlFor="collection-temperature" className="text-xs font-medium text-slate-300">
                      Temperature
                    </label>
                    <span className="px-2 py-0.5 rounded-full bg-white/[0.08] text-[11px] text-slate-200 tabular-nums">
                      {form.temperature.toFixed(2)}
                    </span>
                  </div>
                  <input
                    id="collection-temperature"
                    name="temperature"
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={form.temperature}
                    onChange={(e) => setForm({ ...form, temperature: Number(e.target.value) })}
                    style={{ '--range-progress': tempProgress } as React.CSSProperties}
                    className="aurora-range"
                  />
                </div>

                <div>
                  <label htmlFor="collection-max-tokens" className="block text-xs font-medium text-slate-300 mb-1.5">
                    ความยาวคำตอบสูงสุด (Max Tokens)
                  </label>
                  <input
                    id="collection-max-tokens"
                    name="max_tokens"
                    type="number"
                    min={128}
                    max={8192}
                    step={128}
                    value={form.max_tokens}
                    onChange={(e) => setForm({ ...form, max_tokens: Number(e.target.value) })}
                    className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
                  />
                </div>
              </div>

              <HybridWeightBalance
                denseWeight={form.dense_weight}
                lexicalWeight={form.lexical_weight}
                onChangeDense={(dense) =>
                  setForm({
                    ...form,
                    dense_weight: dense,
                    lexical_weight: Number((1 - dense).toFixed(2)),
                  })
                }
                onChangeLexical={(lexical) => setForm({ ...form, lexical_weight: lexical })}
              />
            </section>

            {/* Section 2: Chunking Strategy */}
            <section className="aurora-glass-card rounded-[24px] p-6 space-y-4">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">
                  การแบ่งชิ้นส่วนเอกสาร (Chunking Strategy)
                </h2>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  การเปลี่ยนแปลงขนาด Chunk จะมีผลกับเอกสารที่อัปโหลดใหม่หรือเมื่อสั่ง Re-index ในหน้าฐานความรู้
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label htmlFor="collection-parent-chunk" className="block text-xs font-medium text-slate-300 mb-1.5">
                    ขนาด Parent Chunk (ตัวอักษร)
                  </label>
                  <input
                    id="collection-parent-chunk"
                    name="parent_chunk_size"
                    type="number"
                    min={400}
                    max={6000}
                    value={form.parent_chunk_size}
                    onChange={(e) =>
                      setForm({ ...form, parent_chunk_size: Number(e.target.value) })
                    }
                    className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="collection-child-chunk" className="block text-xs font-medium text-slate-300 mb-1.5">
                    ขนาด Child Chunk (ตัวอักษร)
                  </label>
                  <input
                    id="collection-child-chunk"
                    name="child_chunk_size"
                    type="number"
                    min={150}
                    max={2000}
                    value={form.child_chunk_size}
                    onChange={(e) =>
                      setForm({ ...form, child_chunk_size: Number(e.target.value) })
                    }
                    className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="collection-child-overlap" className="block text-xs font-medium text-slate-300 mb-1.5">
                    ระยะซ้อนทับ Child Overlap (ตัวอักษร)
                  </label>
                  <input
                    id="collection-child-overlap"
                    name="child_overlap"
                    type="number"
                    min={0}
                    max={400}
                    value={form.child_overlap}
                    onChange={(e) =>
                      setForm({ ...form, child_overlap: Number(e.target.value) })
                    }
                    className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs tabular-nums"
                  />
                </div>
              </div>
            </section>

            {/* Section 3: Reranker & Chat Mode */}
            <section className="aurora-glass-card rounded-[24px] p-6 space-y-4">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">
                  ตัวจัดอันดับผลลัพธ์และโหมดการตอบ (Reranker &amp; Chat Mode)
                </h2>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  ควบคุมการคัดกรองบริบทและการตอบคำถามทั่วไปสำหรับชุดข้อมูลนี้
                </p>
              </div>

              <ToggleSwitch
                id="collection-use-reranker"
                checked={form.use_reranker}
                onChange={(checked) => setForm({ ...form, use_reranker: checked })}
                label="เปิดใช้งาน Reranker"
                description="จัดอันดับความเกี่ยวข้องของเนื้อหาใหม่ (ต้องตั้งค่า RERANKER_PROVIDER != disabled ใน .env หรือแท็บ Runtime)"
              />

              <div className="pt-3 border-t border-white/[0.06]">
                <ToggleSwitch
                  id="collection-allow-general-chat"
                  checked={form.allow_general_chat}
                  onChange={(checked) => setForm({ ...form, allow_general_chat: checked })}
                  label="อนุญาตคำถามทั่วไปและคุยเล่น (Hybrid Mode)"
                  description="หากค้นไม่พบเอกสารที่เกี่ยวข้อง จะให้ AI ตอบคำถามทั่วไปหรือคุยเล่นได้โดยไม่แต่งข้อมูลองค์กร (ปิดเพื่อบังคับตอบเฉพาะจากเอกสารเท่านั้น)"
                />
              </div>
            </section>

            {message && <AlertBanner variant="success">{message}</AlertBanner>}
            {error && <AlertBanner variant="error">{error}</AlertBanner>}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className={cn(
                  'px-6 py-2.5 rounded-full bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium transition-colors cursor-pointer',
                  FOCUS_RING
                )}
              >
                {saving ? 'กำลังบันทึก…' : 'บันทึกการตั้งค่า'}
              </button>
            </div>
          </form>
        </>
      )}
    </AuroraPageShell>
  );
};
