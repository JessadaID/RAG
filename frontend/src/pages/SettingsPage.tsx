import React, { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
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

type SettingsSection = 'collection' | 'models' | 'retrieval' | 'advanced';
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

const SECTION_META: ReadonlyArray<{
  id: SettingsSection;
  group: 'collection' | 'runtime';
  label: string;
}> = [
  { id: 'collection', group: 'collection', label: 'ชุดข้อมูล & RAG' },
  { id: 'models', group: 'runtime', label: 'โมเดล AI & Pipeline' },
  { id: 'retrieval', group: 'runtime', label: 'การค้นหาและบริบท' },
  { id: 'advanced', group: 'runtime', label: 'ปรับแต่งขั้นสูง' },
];

interface SettingsPageProps {
  collections: Collection[];
  activeCollectionId: string;
  onSelectCollection: (id: string) => void;
  modelSettings: ModelSettings | null;
  onRefreshCollections: () => Promise<void>;
  onRefreshModelSettings?: () => Promise<void>;
}

const SettingRow: React.FC<{
  label: string;
  description?: string;
  htmlFor?: string;
  badge?: React.ReactNode;
  children: React.ReactNode;
}> = ({ label, description, htmlFor, badge, children }) => (
  <div className="py-3.5 px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
    <div className="min-w-0 flex-1 pr-2">
      <div className="flex flex-wrap items-center gap-2">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="text-xs font-medium text-slate-100">
            {label}
          </label>
        ) : (
          <span className="text-xs font-medium text-slate-100">{label}</span>
        )}
        {badge}
      </div>
      {description && (
        <p className="text-[11px] text-slate-400 mt-0.5 leading-relaxed">{description}</p>
      )}
    </div>
    <div className="w-full sm:w-auto sm:min-w-[140px] flex sm:justify-end shrink-0">
      {children}
    </div>
  </div>
);

const SelectInput: React.FC<{
  id: string;
  value: string;
  options: readonly string[];
  onChange: (value: string) => void;
}> = ({ id, value, options, onChange }) => (
  <div className="relative w-full sm:w-48">
    <select
      id={id}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="aurora-input w-full appearance-none rounded-xl pl-3 pr-8 py-1.5 text-xs cursor-pointer"
    >
      {options.map((opt) => (
        <option key={opt} value={opt} className="bg-[#171a21] text-slate-100">
          {opt}
        </option>
      ))}
    </select>
    <ChevronDownIcon className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
  </div>
);

const NumberInput: React.FC<{
  id: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (value: number) => void;
}> = ({ id, value, min, max, step, onChange }) => (
  <input
    id={id}
    type="number"
    min={min}
    max={max}
    step={step}
    value={value}
    onChange={(e) => onChange(Number(e.target.value))}
    className="aurora-input w-full sm:w-32 rounded-xl px-3 py-1.5 text-xs text-right tabular-nums"
  />
);

const TextInput: React.FC<{
  id: string;
  value: string;
  placeholder?: string;
  wide?: boolean;
  onChange: (value: string) => void;
}> = ({ id, value, placeholder, wide = false, onChange }) => (
  <input
    id={id}
    type="text"
    autoComplete="off"
    spellCheck={false}
    value={value}
    placeholder={placeholder}
    onChange={(e) => onChange(e.target.value)}
    className={cn('aurora-input w-full rounded-xl px-3 py-1.5 text-xs', wide ? 'sm:w-72' : 'sm:w-56')}
  />
);

const EnvSummaryStrip: React.FC<{ modelSettings: ModelSettings }> = ({ modelSettings }) => (
  <details className="aurora-glass-card rounded-[20px] group overflow-hidden">
    <summary className="px-5 py-3 flex items-center justify-between cursor-pointer list-none text-xs font-medium text-slate-400 hover:text-slate-200 select-none">
      <span>สรุปการเชื่อมต่อปัจจุบัน (.env + DB)</span>
      <ChevronDownIcon className="w-4 h-4 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
    </summary>
    <div className="px-5 pb-4 pt-2 border-t border-white/[0.06] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-2.5 text-xs">
      <div>
        <div className="text-[11px] text-slate-500">LLM Server API</div>
        <div className="text-slate-200 truncate" title={modelSettings.llm_api_base_url}>
          {modelSettings.llm_api_base_url || '-'}
        </div>
      </div>
      <div>
        <div className="text-[11px] text-slate-500">Embedding</div>
        <div className="text-slate-200 truncate">
          {modelSettings.embedding_model} ({modelSettings.embedding_dimension}d)
        </div>
      </div>
      <div>
        <div className="text-[11px] text-slate-500">OCR</div>
        <div className="text-slate-200 truncate">{modelSettings.ocr_model}</div>
      </div>
      <div>
        <div className="text-[11px] text-slate-500">Query Rewriter</div>
        <div className="text-slate-200 truncate">
          {modelSettings.query_rewriter_provider === 'disabled'
            ? 'disabled'
            : modelSettings.query_rewriter_model || modelSettings.query_rewriter_provider}
        </div>
      </div>
      <div>
        <div className="text-[11px] text-slate-500">Reranker</div>
        <div className="text-slate-200 truncate">
          {modelSettings.reranker_provider === 'disabled'
            ? 'disabled'
            : modelSettings.reranker_model}
        </div>
      </div>
      <div>
        <div className="text-[11px] text-slate-500">Prompt Guard / Contextualizer</div>
        <div className="text-slate-200 truncate">
          {modelSettings.prompt_guard_provider} / {modelSettings.contextualizer_provider}
        </div>
      </div>
    </div>
  </details>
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
    <div className="px-5 py-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-slate-100">สัดส่วน Hybrid Search</span>
        <div className="flex items-center gap-3 text-[11px] font-medium tabular-nums">
          <span className="inline-flex items-center gap-1.5 text-blue-300">
            <span className="w-2 h-2 rounded-full bg-blue-500" aria-hidden="true" />
            Dense {densePct}%
          </span>
          <span className="inline-flex items-center gap-1.5 text-emerald-300">
            <span className="w-2 h-2 rounded-full bg-emerald-400" aria-hidden="true" />
            Lexical {lexicalPct}%
          </span>
        </div>
      </div>

      <div className="relative h-2 rounded-full bg-emerald-400/90 overflow-hidden">
        <div
          className="absolute inset-0 bg-blue-500 origin-left transition-transform duration-150 motion-reduce:transition-none"
          style={{ transform: `scaleX(${densePct / 100})` }}
        />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center pt-1">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <label htmlFor="collection-dense-weight" className="text-slate-400">
              Dense Vector
            </label>
            <span className="text-slate-200 tabular-nums">{denseWeight.toFixed(2)}</span>
          </div>
          <input
            id="collection-dense-weight"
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
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="collection-lexical-weight" className="text-[11px] text-slate-400">
            Lexical (FTS + Trigram)
          </label>
          <NumberInput
            id="collection-lexical-weight"
            value={lexicalWeight}
            min={0}
            max={1}
            step={0.05}
            onChange={onChangeLexical}
          />
        </div>
      </div>
    </div>
  );
};

function readInitialSection(): SettingsSection {
  const param = readQueryParam('tab');
  if (param === 'runtime' || param === 'models') return 'models';
  if (param === 'retrieval') return 'retrieval';
  if (param === 'advanced') return 'advanced';
  return 'collection';
}

export const SettingsPage: React.FC<SettingsPageProps> = ({
  collections,
  activeCollectionId,
  onSelectCollection,
  modelSettings,
  onRefreshCollections,
  onRefreshModelSettings,
}) => {
  const modal = useModal();
  const activeCollection = collections.find((c) => c.id === activeCollectionId);
  const [section, setSection] = useState<SettingsSection>(() => readInitialSection());

  // Collection settings state
  const [drafts, setDrafts] = useState<Record<string, CollectionSettings>>({});
  const [colSaving, setColSaving] = useState(false);
  const [colMessage, setColMessage] = useState<string | null>(null);
  const [colError, setColError] = useState<string | null>(null);

  // Runtime settings state
  const [runtimeData, setRuntimeData] = useState<RuntimeSettingsResponse | null>(null);
  const [runtimeForm, setRuntimeForm] = useState<RuntimeSettingsValues | null>(null);
  const [runtimeLoading, setRuntimeLoading] = useState(true);
  const [runtimeSaving, setRuntimeSaving] = useState(false);
  const [runtimeMessage, setRuntimeMessage] = useState<string | null>(null);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);

  useEffect(() => {
    replaceQueryParams({ tab: section === 'collection' ? null : section });
  }, [section]);

  useEffect(() => {
    const handlePopState = () => setSection(readInitialSection());
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .getRuntimeSettings()
      .then((res) => {
        if (!cancelled) {
          setRuntimeData(res);
          setRuntimeForm(res.effective);
        }
      })
      .catch((err: Error) => {
        if (!cancelled) setRuntimeError(err.message);
      })
      .finally(() => {
        if (!cancelled) setRuntimeLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const colForm: CollectionSettings | null = activeCollection
    ? drafts[activeCollection.id] ?? activeCollection.settings
    : null;

  const setColForm = (next: CollectionSettings) => {
    if (!activeCollection) return;
    setDrafts((prev) => ({ ...prev, [activeCollection.id]: next }));
  };

  const dirtyCollectionCount = useMemo(() => {
    if (!activeCollection || !drafts[activeCollection.id]) return 0;
    const base = activeCollection.settings;
    const draft = drafts[activeCollection.id];
    const keys = Object.keys(base) as Array<keyof CollectionSettings>;
    return keys.filter((k) => base[k] !== draft[k]).length;
  }, [activeCollection, drafts]);

  const dirtyRuntimeKeys = useMemo<RuntimeKey[]>(() => {
    if (!runtimeData || !runtimeForm) return [];
    const keys = Object.keys(runtimeForm) as RuntimeKey[];
    return keys.filter((k) => runtimeForm[k] !== runtimeData.effective[k]);
  }, [runtimeData, runtimeForm]);

  const hasUnsavedAny = dirtyCollectionCount > 0 || dirtyRuntimeKeys.length > 0;

  useEffect(() => {
    if (!hasUnsavedAny) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [hasUnsavedAny]);

  const overriddenSet = useMemo(
    () => new Set<RuntimeKey>(runtimeData?.overridden_keys ?? []),
    [runtimeData]
  );

  const advancedOverrideCount = ADVANCED_KEYS.filter((k) => overriddenSet.has(k)).length;

  const setRuntimeField = <K extends RuntimeKey>(key: K, value: RuntimeSettingsValues[K]) => {
    setRuntimeForm((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  // Show a subtle indicator + single-field reset ONLY when overridden from .env.
  const renderOverrideBadge = (key: RuntimeKey) => {
    if (!runtimeData || !runtimeForm) return null;
    const overridden = overriddenSet.has(key);
    const defaultValue = runtimeData.defaults[key];
    const isModifiedFromDefault = runtimeForm[key] !== defaultValue;
    if (!overridden && !isModifiedFromDefault) return null;
    return (
      <span className="inline-flex items-center gap-1.5 text-[10px] text-emerald-300">
        <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
        <span>กำหนดเอง</span>
        <button
          type="button"
          onClick={() => setRuntimeField(key, defaultValue)}
          className="text-slate-400 hover:text-slate-100 underline underline-offset-2 cursor-pointer"
          title={`คืนค่าเริ่มต้น (${String(defaultValue)})`}
        >
          รีเซ็ต
        </button>
      </span>
    );
  };

  const handleSaveCollection = async () => {
    if (!activeCollection || !colForm) return;
    setColSaving(true);
    setColMessage(null);
    setColError(null);
    try {
      await api.updateCollection(activeCollection.id, { settings: colForm });
      await onRefreshCollections();
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[activeCollection.id];
        return next;
      });
      setColMessage('บันทึกการตั้งค่าชุดข้อมูลเรียบร้อยแล้ว');
    } catch (err) {
      setColError((err as Error).message);
    } finally {
      setColSaving(false);
    }
  };

  const handleRevertCollection = () => {
    if (!activeCollection) return;
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[activeCollection.id];
      return next;
    });
  };

  const handleSaveRuntime = async () => {
    if (!runtimeData || !runtimeForm) return;
    setRuntimeSaving(true);
    setRuntimeMessage(null);
    setRuntimeError(null);
    try {
      const payload: RuntimeSettingsUpdate = {};
      for (const key of dirtyRuntimeKeys) {
        const nextValue = runtimeForm[key];
        const defaultValue = runtimeData.defaults[key];
        (payload as Record<string, unknown>)[key] =
          nextValue === defaultValue ? null : nextValue;
      }
      if (Object.keys(payload).length === 0) return;
      const updated = await api.updateRuntimeSettings(payload);
      setRuntimeData(updated);
      setRuntimeForm(updated.effective);
      await onRefreshModelSettings?.();
      setRuntimeMessage('บันทึกการตั้งค่าระดับระบบเรียบร้อยแล้ว');
    } catch (err) {
      setRuntimeError((err as Error).message);
    } finally {
      setRuntimeSaving(false);
    }
  };

  const handleRevertRuntime = () => {
    if (runtimeData) setRuntimeForm(runtimeData.effective);
  };

  const handleResetAllRuntime = async () => {
    if (!runtimeData) return;
    const confirmed = await modal.confirm({
      title: 'คืนค่าเริ่มต้นจาก .env ทั้งหมด?',
      description: `ระบบจะล้างค่าที่กำหนดเองผ่านฐานข้อมูลทั้งหมด ${runtimeData.overridden_keys.length} ค่า และกลับไปใช้ค่าจากไฟล์ .env`,
      confirmLabel: 'คืนค่าเริ่มต้น',
      cancelLabel: 'ยกเลิก',
    });
    if (!confirmed) return;

    setRuntimeSaving(true);
    setRuntimeMessage(null);
    setRuntimeError(null);
    try {
      const updated = await api.updateRuntimeSettings({ reset_all: true });
      setRuntimeData(updated);
      setRuntimeForm(updated.effective);
      await onRefreshModelSettings?.();
      setRuntimeMessage('คืนค่ากลับไปใช้ .env ทั้งหมดแล้ว');
    } catch (err) {
      setRuntimeError((err as Error).message);
    } finally {
      setRuntimeSaving(false);
    }
  };

  const isRuntimeSection = section !== 'collection';
  const activeDirtyCount = isRuntimeSection ? dirtyRuntimeKeys.length : dirtyCollectionCount;
  const activeSaving = isRuntimeSection ? runtimeSaving : colSaving;
  const tempProgress = colForm
    ? `${Math.min(MAX_PERCENT, Math.max(0, colForm.temperature * MAX_PERCENT))}%`
    : '0%';

  const renderRuntimeNavGroup = (group: 'collection' | 'runtime', title: string) => (
    <div className="space-y-1">
      <div className="px-3 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500 hidden lg:block">
        {title}
      </div>
      {SECTION_META.filter((item) => item.group === group).map((item) => {
        const active = section === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              setSection(item.id);
              setColMessage(null);
              setRuntimeMessage(null);
            }}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'relative shrink-0 lg:w-full flex items-center justify-between gap-2 px-3 py-2 rounded-full lg:rounded-xl text-xs font-medium text-left cursor-pointer whitespace-nowrap',
              active ? 'text-white' : 'text-slate-300 hover:text-slate-100 hover:bg-white/[0.05]',
              PRESS_FEEDBACK,
              FOCUS_RING
            )}
          >
            {active && (
              <motion.span
                layoutId="settings-section-pill"
                transition={APPLE_SPRING_CONTROL}
                aria-hidden="true"
                className="absolute inset-0 rounded-full lg:rounded-xl bg-blue-600/90 shadow-sm"
              />
            )}
            <span className="relative z-10">{item.label}</span>
            {item.id === 'advanced' && advancedOverrideCount > 0 && (
              <span
                className={cn(
                  'relative z-10 px-1.5 py-0.5 rounded-full text-[10px] tabular-nums',
                  active ? 'bg-white/20 text-white' : 'bg-emerald-500/20 text-emerald-300'
                )}
              >
                {advancedOverrideCount}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );

  return (
    <AuroraPageShell maxWidthClass="max-w-6xl">
      <div className="flex flex-wrap items-center justify-between gap-4 relative z-20">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-100 drop-shadow-[0_2px_16px_rgba(16,185,129,0.14)]">
            ตั้งค่าระบบ
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            ปรับแต่งค่า RAG รายชุดข้อมูลและพฤติกรรมระดับระบบ
          </p>
        </div>

        {section === 'collection' && collections.length > 0 && (
          <CollectionSelector
            collections={collections}
            activeCollectionId={activeCollectionId}
            onSelectCollection={onSelectCollection}
            variant="glass"
            placement="bottom"
            align="right"
          />
        )}

        {isRuntimeSection && runtimeData && runtimeData.overridden_keys.length > 0 && (
          <button
            type="button"
            disabled={runtimeSaving}
            onClick={() => void handleResetAllRuntime()}
            className={cn(
              'px-3.5 py-1.5 rounded-full bg-white/[0.05] hover:bg-white/[0.10] border border-white/[0.08] text-xs text-slate-300 cursor-pointer',
              PRESS_FEEDBACK,
              FOCUS_RING
            )}
          >
            คืนค่า .env ทั้งหมด ({runtimeData.overridden_keys.length})
          </button>
        )}
      </div>

      {/* Apple System Settings 2-Column Layout */}
      <div className="flex flex-col lg:flex-row gap-6 items-start">
        <nav
          aria-label="หมวดการตั้งค่า"
          className="w-full lg:w-56 shrink-0 flex lg:flex-col gap-2 lg:gap-4 overflow-x-auto pb-1 lg:pb-0 lg:sticky lg:top-0"
        >
          {renderRuntimeNavGroup('collection', 'รายชุดข้อมูล')}
          {renderRuntimeNavGroup('runtime', 'ระดับระบบ (Runtime)')}
        </nav>

        <div className="flex-1 min-w-0 w-full space-y-5 pb-16">
          {section === 'collection' ? (
            !activeCollection || !colForm ? (
              <div className="aurora-glass-card rounded-[22px] p-10 text-center text-sm text-slate-300">
                กรุณาเลือกหรือสร้างชุดข้อมูลก่อนเพื่อปรับแต่งการตั้งค่า
              </div>
            ) : (
              <>
                {colMessage && <AlertBanner variant="success">{colMessage}</AlertBanner>}
                {colError && <AlertBanner variant="error">{colError}</AlertBanner>}

                <section className="aurora-glass-card rounded-[22px] overflow-hidden divide-y divide-white/[0.06]">
                  <div className="px-5 py-3.5">
                    <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                      โมเดลและการค้นหา — {activeCollection.name}
                    </h2>
                  </div>

                  <SettingRow label="โมเดล LLM หลัก" htmlFor="collection-llm-model">
                    <SelectInput
                      id="collection-llm-model"
                      value={colForm.llm_model ?? ''}
                      options={modelSettings?.llm_available_models ?? []}
                      onChange={(value) => setColForm({ ...colForm, llm_model: value })}
                    />
                  </SettingRow>

                  <SettingRow
                    label="จำนวน Parent Sections (Top-K)"
                    description="จำนวนเนื้อหาหลักที่ดึงมาเป็นบริบท"
                    htmlFor="collection-top-k"
                  >
                    <NumberInput
                      id="collection-top-k"
                      value={colForm.top_k}
                      min={1}
                      max={20}
                      onChange={(value) => setColForm({ ...colForm, top_k: value })}
                    />
                  </SettingRow>

                  <SettingRow label="Temperature" htmlFor="collection-temperature">
                    <div className="flex items-center gap-3 w-full sm:w-52">
                      <input
                        id="collection-temperature"
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={colForm.temperature}
                        onChange={(e) =>
                          setColForm({ ...colForm, temperature: Number(e.target.value) })
                        }
                        style={{ '--range-progress': tempProgress } as React.CSSProperties}
                        className="aurora-range flex-1"
                      />
                      <span className="text-xs text-slate-200 tabular-nums w-8 text-right">
                        {colForm.temperature.toFixed(2)}
                      </span>
                    </div>
                  </SettingRow>

                  <SettingRow
                    label="ความยาวคำตอบสูงสุด (Max Tokens)"
                    htmlFor="collection-max-tokens"
                  >
                    <NumberInput
                      id="collection-max-tokens"
                      value={colForm.max_tokens}
                      min={128}
                      max={8192}
                      step={128}
                      onChange={(value) => setColForm({ ...colForm, max_tokens: value })}
                    />
                  </SettingRow>

                  <HybridWeightBalance
                    denseWeight={colForm.dense_weight}
                    lexicalWeight={colForm.lexical_weight}
                    onChangeDense={(dense) =>
                      setColForm({
                        ...colForm,
                        dense_weight: dense,
                        lexical_weight: Number((1 - dense).toFixed(2)),
                      })
                    }
                    onChangeLexical={(lexical) =>
                      setColForm({ ...colForm, lexical_weight: lexical })
                    }
                  />
                </section>

                <section className="aurora-glass-card rounded-[22px] overflow-hidden divide-y divide-white/[0.06]">
                  <div className="px-5 py-3.5">
                    <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                      พฤติกรรมคำตอบ &amp; การแบ่ง Chunk
                    </h2>
                  </div>

                  <div className="px-5">
                    <ToggleSwitch
                      variant="row"
                      id="collection-use-reranker"
                      checked={colForm.use_reranker}
                      onChange={(checked) => setColForm({ ...colForm, use_reranker: checked })}
                      label="เปิดใช้งาน Reranker"
                      description="จัดอันดับผลลัพธ์ใหม่ก่อนส่งเข้า LLM (ต้องเปิด Reranker ในหมวดโมเดล AI)"
                    />
                  </div>

                  <div className="px-5">
                    <ToggleSwitch
                      variant="row"
                      id="collection-allow-general-chat"
                      checked={colForm.allow_general_chat}
                      onChange={(checked) =>
                        setColForm({ ...colForm, allow_general_chat: checked })
                      }
                      label="อนุญาตคำถามทั่วไป (Hybrid Mode)"
                      description="ตอบคุยเล่น/ความรู้ทั่วไปเมื่อไม่พบเอกสารโดยไม่แต่งข้อมูลองค์กร"
                    />
                  </div>

                  <SettingRow
                    label="ขนาด Parent Chunk"
                    description="มีผลกับไฟล์ใหม่หรือเมื่อสั่ง Re-index"
                    htmlFor="collection-parent-chunk"
                  >
                    <NumberInput
                      id="collection-parent-chunk"
                      value={colForm.parent_chunk_size}
                      min={400}
                      max={6000}
                      onChange={(value) => setColForm({ ...colForm, parent_chunk_size: value })}
                    />
                  </SettingRow>

                  <SettingRow label="ขนาด Child Chunk" htmlFor="collection-child-chunk">
                    <NumberInput
                      id="collection-child-chunk"
                      value={colForm.child_chunk_size}
                      min={150}
                      max={2000}
                      onChange={(value) => setColForm({ ...colForm, child_chunk_size: value })}
                    />
                  </SettingRow>

                  <SettingRow label="ระยะซ้อนทับ (Child Overlap)" htmlFor="collection-child-overlap">
                    <NumberInput
                      id="collection-child-overlap"
                      value={colForm.child_overlap}
                      min={0}
                      max={400}
                      onChange={(value) => setColForm({ ...colForm, child_overlap: value })}
                    />
                  </SettingRow>
                </section>

                {modelSettings && <EnvSummaryStrip modelSettings={modelSettings} />}
              </>
            )
          ) : runtimeLoading ? (
            <div className="aurora-glass-card rounded-[22px] p-10 text-center text-xs text-slate-400">
              กำลังโหลดการตั้งค่าระดับระบบ…
            </div>
          ) : !runtimeData || !runtimeForm ? (
            <AlertBanner variant="error">
              {runtimeError || 'ไม่สามารถโหลดการตั้งค่าระดับระบบได้'}
            </AlertBanner>
          ) : (
            <>
              {runtimeMessage && <AlertBanner variant="success">{runtimeMessage}</AlertBanner>}
              {runtimeError && <AlertBanner variant="error">{runtimeError}</AlertBanner>}

              {section === 'models' && (
                <>
                  <section className="aurora-glass-card rounded-[22px] overflow-hidden divide-y divide-white/[0.06]">
                    <div className="px-5 py-3.5">
                      <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                        โมเดลภาษาหลัก (Main Answer LLM)
                      </h2>
                    </div>

                    <SettingRow
                      label="Default LLM Model"
                      htmlFor="runtime-llm_model"
                      badge={renderOverrideBadge('llm_model')}
                    >
                      <TextInput
                        id="runtime-llm_model"
                        value={runtimeForm.llm_model}
                        placeholder="qwen3:8b"
                        onChange={(v) => setRuntimeField('llm_model', v)}
                      />
                    </SettingRow>

                    <SettingRow
                      label="Reasoning Effort"
                      htmlFor="runtime-llm_reasoning_effort"
                      badge={renderOverrideBadge('llm_reasoning_effort')}
                    >
                      <SelectInput
                        id="runtime-llm_reasoning_effort"
                        value={runtimeForm.llm_reasoning_effort}
                        options={REASONING_OPTIONS}
                        onChange={(v) =>
                          setRuntimeField('llm_reasoning_effort', v as ReasoningEffort)
                        }
                      />
                    </SettingRow>

                    <SettingRow
                      label="Available Models"
                      description="คั่นแต่ละชื่อโมเดลด้วย comma (,)"
                      htmlFor="runtime-llm_available_models"
                      badge={renderOverrideBadge('llm_available_models')}
                    >
                      <TextInput
                        id="runtime-llm_available_models"
                        value={runtimeForm.llm_available_models}
                        placeholder="qwen3:8b,qwen3:14b"
                        wide
                        onChange={(v) => setRuntimeField('llm_available_models', v)}
                      />
                    </SettingRow>
                  </section>

                  <section className="aurora-glass-card rounded-[22px] overflow-hidden divide-y divide-white/[0.06]">
                    <div className="px-5 py-3.5">
                      <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                        Guardrail &amp; Pipeline Providers
                      </h2>
                    </div>

                    <SettingRow
                      label="ปฏิเสธเมื่อไม่พบเอกสาร (Strict Mode)"
                      description="มีผลกับชุดข้อมูลที่ปิด Hybrid General Chat"
                      badge={renderOverrideBadge('no_context_refusal_enabled')}
                    >
                      <ToggleSwitch
                        variant="inline"
                        checked={runtimeForm.no_context_refusal_enabled}
                        onChange={(checked) =>
                          setRuntimeField('no_context_refusal_enabled', checked)
                        }
                        label="ปฏิเสธเมื่อไม่พบเอกสาร"
                      />
                    </SettingRow>

                    <SettingRow
                      label="Reranker Provider"
                      htmlFor="runtime-reranker_provider"
                      badge={renderOverrideBadge('reranker_provider')}
                    >
                      <SelectInput
                        id="runtime-reranker_provider"
                        value={runtimeForm.reranker_provider}
                        options={RERANKER_OPTIONS}
                        onChange={(v) =>
                          setRuntimeField('reranker_provider', v as RerankerProvider)
                        }
                      />
                    </SettingRow>

                    <SettingRow
                      label="Prompt Guard Provider"
                      htmlFor="runtime-prompt_guard_provider"
                      badge={renderOverrideBadge('prompt_guard_provider')}
                    >
                      <SelectInput
                        id="runtime-prompt_guard_provider"
                        value={runtimeForm.prompt_guard_provider}
                        options={SUB_LLM_OPTIONS}
                        onChange={(v) =>
                          setRuntimeField('prompt_guard_provider', v as SubLLMProvider)
                        }
                      />
                    </SettingRow>

                    <SettingRow
                      label="Query Rewriter Provider"
                      htmlFor="runtime-query_rewriter_provider"
                      badge={renderOverrideBadge('query_rewriter_provider')}
                    >
                      <SelectInput
                        id="runtime-query_rewriter_provider"
                        value={runtimeForm.query_rewriter_provider}
                        options={SUB_LLM_OPTIONS}
                        onChange={(v) =>
                          setRuntimeField('query_rewriter_provider', v as SubLLMProvider)
                        }
                      />
                    </SettingRow>

                    <SettingRow
                      label="Contextualizer Provider"
                      htmlFor="runtime-contextualizer_provider"
                      badge={renderOverrideBadge('contextualizer_provider')}
                    >
                      <SelectInput
                        id="runtime-contextualizer_provider"
                        value={runtimeForm.contextualizer_provider}
                        options={SUB_LLM_OPTIONS}
                        onChange={(v) =>
                          setRuntimeField('contextualizer_provider', v as SubLLMProvider)
                        }
                      />
                    </SettingRow>
                  </section>
                </>
              )}

              {section === 'retrieval' && (
                <>
                  <section className="aurora-glass-card rounded-[22px] overflow-hidden divide-y divide-white/[0.06]">
                    <div className="px-5 py-3.5">
                      <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                        เกณฑ์การค้นหาและบริบท (Retrieval &amp; Budget)
                      </h2>
                    </div>

                    <SettingRow
                      label="Min Vector Similarity"
                      description="ค่าความคล้ายขั้นต่ำของ Dense Vector (0–1)"
                      htmlFor="runtime-retrieval_min_vector_similarity"
                      badge={renderOverrideBadge('retrieval_min_vector_similarity')}
                    >
                      <NumberInput
                        id="runtime-retrieval_min_vector_similarity"
                        value={runtimeForm.retrieval_min_vector_similarity}
                        min={0}
                        max={1}
                        step={0.01}
                        onChange={(v) => setRuntimeField('retrieval_min_vector_similarity', v)}
                      />
                    </SettingRow>

                    <SettingRow
                      label="Exact Lexical Trigram Threshold"
                      description="เกณฑ์ความเหมือนคำสำหรับการค้นหาแบบ Trigram (0–1)"
                      htmlFor="runtime-retrieval_exact_lexical_trgm_threshold"
                      badge={renderOverrideBadge('retrieval_exact_lexical_trgm_threshold')}
                    >
                      <NumberInput
                        id="runtime-retrieval_exact_lexical_trgm_threshold"
                        value={runtimeForm.retrieval_exact_lexical_trgm_threshold}
                        min={0}
                        max={1}
                        step={0.01}
                        onChange={(v) =>
                          setRuntimeField('retrieval_exact_lexical_trgm_threshold', v)
                        }
                      />
                    </SettingRow>

                    <SettingRow
                      label="Min Reranker Score"
                      description="คะแนนขั้นต่ำหลังจัดอันดับด้วย Reranker (0–1)"
                      htmlFor="runtime-retrieval_min_reranker_score"
                      badge={renderOverrideBadge('retrieval_min_reranker_score')}
                    >
                      <NumberInput
                        id="runtime-retrieval_min_reranker_score"
                        value={runtimeForm.retrieval_min_reranker_score}
                        min={0}
                        max={1}
                        step={0.01}
                        onChange={(v) => setRuntimeField('retrieval_min_reranker_score', v)}
                      />
                    </SettingRow>

                    <SettingRow
                      label="Max Context Chars"
                      description="จำกัดความยาวบริบทรวมที่ส่งเข้า LLM (500–32000)"
                      htmlFor="runtime-llm_max_context_chars"
                      badge={renderOverrideBadge('llm_max_context_chars')}
                    >
                      <NumberInput
                        id="runtime-llm_max_context_chars"
                        value={runtimeForm.llm_max_context_chars}
                        min={500}
                        max={32000}
                        step={100}
                        onChange={(v) => setRuntimeField('llm_max_context_chars', v)}
                      />
                    </SettingRow>

                    <SettingRow
                      label="Max History Message Chars"
                      description="จำกัดความยาวข้อความประวัติแชทแต่ละรอบ (100–8000)"
                      htmlFor="runtime-llm_max_history_message_chars"
                      badge={renderOverrideBadge('llm_max_history_message_chars')}
                    >
                      <NumberInput
                        id="runtime-llm_max_history_message_chars"
                        value={runtimeForm.llm_max_history_message_chars}
                        min={100}
                        max={8000}
                        step={50}
                        onChange={(v) => setRuntimeField('llm_max_history_message_chars', v)}
                      />
                    </SettingRow>
                  </section>

                  <section className="aurora-glass-card rounded-[22px] overflow-hidden divide-y divide-white/[0.06]">
                    <div className="px-5 py-3.5">
                      <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                        External Integration API
                      </h2>
                    </div>

                    <SettingRow
                      label="Public Base URL"
                      description="URL สำหรับสร้างตัวอย่าง curl เมื่อออก API Token"
                      htmlFor="runtime-external_api_public_base_url"
                      badge={renderOverrideBadge('external_api_public_base_url')}
                    >
                      <TextInput
                        id="runtime-external_api_public_base_url"
                        value={runtimeForm.external_api_public_base_url}
                        placeholder="https://rag.example.com"
                        wide
                        onChange={(v) => setRuntimeField('external_api_public_base_url', v)}
                      />
                    </SettingRow>
                  </section>
                </>
              )}

              {section === 'advanced' && (
                <div className="space-y-4">
                  {/* OCR Client */}
                  <details open className="aurora-glass-card rounded-[22px] group overflow-hidden">
                    <summary className="px-5 py-3.5 flex items-center justify-between cursor-pointer list-none text-xs font-semibold uppercase tracking-wider text-slate-300 select-none">
                      <span>OCR Client (ARQ Worker)</span>
                      <ChevronDownIcon className="w-4 h-4 text-slate-400 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
                    </summary>
                    <div className="border-t border-white/[0.06] divide-y divide-white/[0.06]">
                      <SettingRow
                        label="Render DPI (72–400)"
                        htmlFor="runtime-ocr_render_dpi"
                        badge={renderOverrideBadge('ocr_render_dpi')}
                      >
                        <NumberInput
                          id="runtime-ocr_render_dpi"
                          value={runtimeForm.ocr_render_dpi}
                          min={72}
                          max={400}
                          onChange={(v) => setRuntimeField('ocr_render_dpi', v)}
                        />
                      </SettingRow>
                      <SettingRow
                        label="Timeout (วินาที)"
                        htmlFor="runtime-ocr_timeout_seconds"
                        badge={renderOverrideBadge('ocr_timeout_seconds')}
                      >
                        <NumberInput
                          id="runtime-ocr_timeout_seconds"
                          value={runtimeForm.ocr_timeout_seconds}
                          min={10}
                          step={1}
                          onChange={(v) => setRuntimeField('ocr_timeout_seconds', v)}
                        />
                      </SettingRow>
                    </div>
                  </details>

                  {/* LLM Rate-Limit & Reranker */}
                  <details className="aurora-glass-card rounded-[22px] group overflow-hidden">
                    <summary className="px-5 py-3.5 flex items-center justify-between cursor-pointer list-none text-xs font-semibold uppercase tracking-wider text-slate-300 select-none">
                      <span>LLM Rate-Limit &amp; Reranker Timeout</span>
                      <ChevronDownIcon className="w-4 h-4 text-slate-400 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
                    </summary>
                    <div className="border-t border-white/[0.06] divide-y divide-white/[0.06]">
                      <SettingRow
                        label="LLM Rate Limit Max Retries"
                        htmlFor="runtime-llm_rate_limit_max_retries"
                        badge={renderOverrideBadge('llm_rate_limit_max_retries')}
                      >
                        <NumberInput
                          id="runtime-llm_rate_limit_max_retries"
                          value={runtimeForm.llm_rate_limit_max_retries}
                          min={0}
                          max={5}
                          onChange={(v) => setRuntimeField('llm_rate_limit_max_retries', v)}
                        />
                      </SettingRow>
                      <SettingRow
                        label="LLM Max Wait (วินาที)"
                        htmlFor="runtime-llm_rate_limit_max_wait_seconds"
                        badge={renderOverrideBadge('llm_rate_limit_max_wait_seconds')}
                      >
                        <NumberInput
                          id="runtime-llm_rate_limit_max_wait_seconds"
                          value={runtimeForm.llm_rate_limit_max_wait_seconds}
                          min={0}
                          max={60}
                          step={0.5}
                          onChange={(v) =>
                            setRuntimeField('llm_rate_limit_max_wait_seconds', v)
                          }
                        />
                      </SettingRow>
                      <SettingRow
                        label="Reranker Timeout (วินาที)"
                        htmlFor="runtime-reranker_timeout_seconds"
                        badge={renderOverrideBadge('reranker_timeout_seconds')}
                      >
                        <NumberInput
                          id="runtime-reranker_timeout_seconds"
                          value={runtimeForm.reranker_timeout_seconds}
                          min={0.5}
                          max={60}
                          step={0.5}
                          onChange={(v) => setRuntimeField('reranker_timeout_seconds', v)}
                        />
                      </SettingRow>
                    </div>
                  </details>

                  {/* Query Rewriter Tuning */}
                  <details className="aurora-glass-card rounded-[22px] group overflow-hidden">
                    <summary className="px-5 py-3.5 flex items-center justify-between cursor-pointer list-none text-xs font-semibold uppercase tracking-wider text-slate-300 select-none">
                      <span>Query Rewriter Tuning</span>
                      <ChevronDownIcon className="w-4 h-4 text-slate-400 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
                    </summary>
                    <div className="border-t border-white/[0.06] divide-y divide-white/[0.06]">
                      <SettingRow
                        label="Model"
                        htmlFor="runtime-query_rewriter_model"
                        badge={renderOverrideBadge('query_rewriter_model')}
                      >
                        <TextInput
                          id="runtime-query_rewriter_model"
                          value={runtimeForm.query_rewriter_model}
                          placeholder="เว้นว่างเพื่อใช้ค่าเริ่มต้น"
                          onChange={(v) => setRuntimeField('query_rewriter_model', v)}
                        />
                      </SettingRow>
                      <SettingRow
                        label="Reasoning Effort"
                        htmlFor="runtime-query_rewriter_reasoning_effort"
                        badge={renderOverrideBadge('query_rewriter_reasoning_effort')}
                      >
                        <SelectInput
                          id="runtime-query_rewriter_reasoning_effort"
                          value={runtimeForm.query_rewriter_reasoning_effort}
                          options={REASONING_OPTIONS}
                          onChange={(v) =>
                            setRuntimeField(
                              'query_rewriter_reasoning_effort',
                              v as ReasoningEffort
                            )
                          }
                        />
                      </SettingRow>
                      <SettingRow
                        label="Temperature (0–1)"
                        htmlFor="runtime-query_rewriter_temperature"
                        badge={renderOverrideBadge('query_rewriter_temperature')}
                      >
                        <NumberInput
                          id="runtime-query_rewriter_temperature"
                          value={runtimeForm.query_rewriter_temperature}
                          min={0}
                          max={1}
                          step={0.05}
                          onChange={(v) => setRuntimeField('query_rewriter_temperature', v)}
                        />
                      </SettingRow>
                      <SettingRow
                        label="Max Tokens (32–1024)"
                        htmlFor="runtime-query_rewriter_max_tokens"
                        badge={renderOverrideBadge('query_rewriter_max_tokens')}
                      >
                        <NumberInput
                          id="runtime-query_rewriter_max_tokens"
                          value={runtimeForm.query_rewriter_max_tokens}
                          min={32}
                          max={1024}
                          onChange={(v) => setRuntimeField('query_rewriter_max_tokens', v)}
                        />
                      </SettingRow>
                      <SettingRow
                        label="Timeout (วินาที)"
                        htmlFor="runtime-query_rewriter_timeout_seconds"
                        badge={renderOverrideBadge('query_rewriter_timeout_seconds')}
                      >
                        <NumberInput
                          id="runtime-query_rewriter_timeout_seconds"
                          value={runtimeForm.query_rewriter_timeout_seconds}
                          min={0.5}
                          max={30}
                          step={0.5}
                          onChange={(v) => setRuntimeField('query_rewriter_timeout_seconds', v)}
                        />
                      </SettingRow>
                      <SettingRow
                        label="History Messages (0–20)"
                        htmlFor="runtime-query_rewriter_history_messages"
                        badge={renderOverrideBadge('query_rewriter_history_messages')}
                      >
                        <NumberInput
                          id="runtime-query_rewriter_history_messages"
                          value={runtimeForm.query_rewriter_history_messages}
                          min={0}
                          max={20}
                          onChange={(v) =>
                            setRuntimeField('query_rewriter_history_messages', v)
                          }
                        />
                      </SettingRow>
                      <SettingRow
                        label="Fail Open"
                        description="กลับไปใช้คำถามเดิมหาก Query Rewriter ล้มเหลว"
                        badge={renderOverrideBadge('query_rewriter_fail_open')}
                      >
                        <ToggleSwitch
                          variant="inline"
                          checked={runtimeForm.query_rewriter_fail_open}
                          onChange={(checked) =>
                            setRuntimeField('query_rewriter_fail_open', checked)
                          }
                          label="Query Rewriter Fail Open"
                        />
                      </SettingRow>
                    </div>
                  </details>

                  {/* Prompt Guard Tuning */}
                  <details className="aurora-glass-card rounded-[22px] group overflow-hidden">
                    <summary className="px-5 py-3.5 flex items-center justify-between cursor-pointer list-none text-xs font-semibold uppercase tracking-wider text-slate-300 select-none">
                      <span>Prompt Guard Tuning</span>
                      <ChevronDownIcon className="w-4 h-4 text-slate-400 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
                    </summary>
                    <div className="border-t border-white/[0.06] divide-y divide-white/[0.06]">
                      <SettingRow
                        label="Model"
                        htmlFor="runtime-prompt_guard_model"
                        badge={renderOverrideBadge('prompt_guard_model')}
                      >
                        <TextInput
                          id="runtime-prompt_guard_model"
                          value={runtimeForm.prompt_guard_model}
                          placeholder="sileader/qwen3guard:0.6b"
                          onChange={(v) => setRuntimeField('prompt_guard_model', v)}
                        />
                      </SettingRow>
                      <SettingRow
                        label="Timeout (วินาที)"
                        htmlFor="runtime-prompt_guard_timeout_seconds"
                        badge={renderOverrideBadge('prompt_guard_timeout_seconds')}
                      >
                        <NumberInput
                          id="runtime-prompt_guard_timeout_seconds"
                          value={runtimeForm.prompt_guard_timeout_seconds}
                          min={0.2}
                          max={30}
                          step={0.1}
                          onChange={(v) => setRuntimeField('prompt_guard_timeout_seconds', v)}
                        />
                      </SettingRow>
                      <SettingRow
                        label="Block Controversial"
                        badge={renderOverrideBadge('prompt_guard_block_controversial')}
                      >
                        <ToggleSwitch
                          variant="inline"
                          checked={runtimeForm.prompt_guard_block_controversial}
                          onChange={(checked) =>
                            setRuntimeField('prompt_guard_block_controversial', checked)
                          }
                          label="Block Controversial"
                        />
                      </SettingRow>
                      <SettingRow
                        label="Fail Open"
                        badge={renderOverrideBadge('prompt_guard_fail_open')}
                      >
                        <ToggleSwitch
                          variant="inline"
                          checked={runtimeForm.prompt_guard_fail_open}
                          onChange={(checked) =>
                            setRuntimeField('prompt_guard_fail_open', checked)
                          }
                          label="Prompt Guard Fail Open"
                        />
                      </SettingRow>
                    </div>
                  </details>

                  {/* Contextualizer Tuning */}
                  <details className="aurora-glass-card rounded-[22px] group overflow-hidden">
                    <summary className="px-5 py-3.5 flex items-center justify-between cursor-pointer list-none text-xs font-semibold uppercase tracking-wider text-slate-300 select-none">
                      <span>Contextualizer Tuning (ARQ Worker)</span>
                      <ChevronDownIcon className="w-4 h-4 text-slate-400 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
                    </summary>
                    <div className="border-t border-white/[0.06] divide-y divide-white/[0.06]">
                      <SettingRow
                        label="Model"
                        htmlFor="runtime-contextualizer_model"
                        badge={renderOverrideBadge('contextualizer_model')}
                      >
                        <TextInput
                          id="runtime-contextualizer_model"
                          value={runtimeForm.contextualizer_model}
                          placeholder="เว้นว่างเพื่อใช้ค่าเริ่มต้น"
                          onChange={(v) => setRuntimeField('contextualizer_model', v)}
                        />
                      </SettingRow>
                      <SettingRow
                        label="Reasoning Effort"
                        htmlFor="runtime-contextualizer_reasoning_effort"
                        badge={renderOverrideBadge('contextualizer_reasoning_effort')}
                      >
                        <SelectInput
                          id="runtime-contextualizer_reasoning_effort"
                          value={runtimeForm.contextualizer_reasoning_effort}
                          options={REASONING_OPTIONS}
                          onChange={(v) =>
                            setRuntimeField(
                              'contextualizer_reasoning_effort',
                              v as ReasoningEffort
                            )
                          }
                        />
                      </SettingRow>
                      <SettingRow
                        label="Temperature (0–1)"
                        htmlFor="runtime-contextualizer_temperature"
                        badge={renderOverrideBadge('contextualizer_temperature')}
                      >
                        <NumberInput
                          id="runtime-contextualizer_temperature"
                          value={runtimeForm.contextualizer_temperature}
                          min={0}
                          max={1}
                          step={0.05}
                          onChange={(v) => setRuntimeField('contextualizer_temperature', v)}
                        />
                      </SettingRow>
                      <SettingRow
                        label="Max Tokens (32–512)"
                        htmlFor="runtime-contextualizer_max_tokens"
                        badge={renderOverrideBadge('contextualizer_max_tokens')}
                      >
                        <NumberInput
                          id="runtime-contextualizer_max_tokens"
                          value={runtimeForm.contextualizer_max_tokens}
                          min={32}
                          max={512}
                          onChange={(v) => setRuntimeField('contextualizer_max_tokens', v)}
                        />
                      </SettingRow>
                      <SettingRow
                        label="Timeout (วินาที)"
                        htmlFor="runtime-contextualizer_timeout_seconds"
                        badge={renderOverrideBadge('contextualizer_timeout_seconds')}
                      >
                        <NumberInput
                          id="runtime-contextualizer_timeout_seconds"
                          value={runtimeForm.contextualizer_timeout_seconds}
                          min={1}
                          max={60}
                          step={1}
                          onChange={(v) =>
                            setRuntimeField('contextualizer_timeout_seconds', v)
                          }
                        />
                      </SettingRow>
                      <SettingRow
                        label="Concurrency (1–16)"
                        htmlFor="runtime-contextualizer_concurrency"
                        badge={renderOverrideBadge('contextualizer_concurrency')}
                      >
                        <NumberInput
                          id="runtime-contextualizer_concurrency"
                          value={runtimeForm.contextualizer_concurrency}
                          min={1}
                          max={16}
                          onChange={(v) => setRuntimeField('contextualizer_concurrency', v)}
                        />
                      </SettingRow>
                      <SettingRow
                        label="Rate Limit Max Retries (0–5)"
                        htmlFor="runtime-contextualizer_rate_limit_max_retries"
                        badge={renderOverrideBadge('contextualizer_rate_limit_max_retries')}
                      >
                        <NumberInput
                          id="runtime-contextualizer_rate_limit_max_retries"
                          value={runtimeForm.contextualizer_rate_limit_max_retries}
                          min={0}
                          max={5}
                          onChange={(v) =>
                            setRuntimeField('contextualizer_rate_limit_max_retries', v)
                          }
                        />
                      </SettingRow>
                      <SettingRow
                        label="Max Wait (วินาที)"
                        htmlFor="runtime-contextualizer_rate_limit_max_wait_seconds"
                        badge={renderOverrideBadge('contextualizer_rate_limit_max_wait_seconds')}
                      >
                        <NumberInput
                          id="runtime-contextualizer_rate_limit_max_wait_seconds"
                          value={runtimeForm.contextualizer_rate_limit_max_wait_seconds}
                          min={0}
                          max={60}
                          step={0.5}
                          onChange={(v) =>
                            setRuntimeField('contextualizer_rate_limit_max_wait_seconds', v)
                          }
                        />
                      </SettingRow>
                      <SettingRow
                        label="Fail Open"
                        badge={renderOverrideBadge('contextualizer_fail_open')}
                      >
                        <ToggleSwitch
                          variant="inline"
                          checked={runtimeForm.contextualizer_fail_open}
                          onChange={(checked) =>
                            setRuntimeField('contextualizer_fail_open', checked)
                          }
                          label="Contextualizer Fail Open"
                        />
                      </SettingRow>
                    </div>
                  </details>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Sticky Floating Save Bar (appears only when unsaved changes exist) */}
      <AnimatePresence>
        {activeDirtyCount > 0 && (
          <motion.div
            key="floating-save-bar"
            initial={{ opacity: 0, y: 18, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 18, scale: 0.98 }}
            transition={APPLE_SPRING_CONTROL}
            className="sticky bottom-4 z-30 mx-auto max-w-xl rounded-full bg-[#171a21]/92 backdrop-blur-xl border border-white/[0.14] px-4 py-2.5 shadow-[0_16px_40px_rgba(0,0,0,0.7),inset_0_1px_0_rgba(255,255,255,0.12)] flex items-center justify-between gap-4"
          >
            <span className="text-xs text-slate-200 pl-1.5 tabular-nums">
              มีการเปลี่ยนแปลง <strong className="text-emerald-300">{activeDirtyCount}</strong> รายการ
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={activeSaving}
                onClick={isRuntimeSection ? handleRevertRuntime : handleRevertCollection}
                className={cn(
                  'px-3.5 py-1.5 rounded-full text-xs text-slate-300 hover:text-white hover:bg-white/[0.08] cursor-pointer',
                  PRESS_FEEDBACK,
                  FOCUS_RING
                )}
              >
                ยกเลิก
              </button>
              <button
                type="button"
                disabled={activeSaving}
                onClick={() =>
                  void (isRuntimeSection ? handleSaveRuntime() : handleSaveCollection())
                }
                className={cn(
                  'px-4 py-1.5 rounded-full bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer',
                  PRESS_FEEDBACK,
                  FOCUS_RING
                )}
              >
                {activeSaving ? 'กำลังบันทึก…' : 'บันทึกการเปลี่ยนแปลง'}
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </AuroraPageShell>
  );
};
