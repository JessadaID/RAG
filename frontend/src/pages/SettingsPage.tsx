import React, { useState } from 'react';
import { api } from '../api/client';
import { AuroraPageShell } from '../components/AuroraPageShell';
import { CollectionSelector } from '../components/CollectionSelector';
import { ChevronDownIcon, WrenchIcon } from '../components/Icons';
import { ToggleSwitch } from '../components/ToggleSwitch';
import type { Collection, CollectionSettings, ModelSettings } from '../types';

const MAX_PERCENT = 100;
const DEFAULT_WEIGHT_PERCENT = 50;

interface SettingsPageProps {
  collections: Collection[];
  activeCollectionId: string;
  onSelectCollection: (id: string) => void;
  modelSettings: ModelSettings | null;
  onRefreshCollections: () => Promise<void>;
}

const EnvSummaryStrip: React.FC<{ modelSettings: ModelSettings }> = ({
  modelSettings,
}) => (
  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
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

    <div className="aurora-glass-card rounded-[20px] p-4 space-y-1.5">
      <div className="text-[11px] text-slate-400">Tool Calling</div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span
          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-medium ${modelSettings.tools_enabled
            ? 'bg-emerald-500/12 border-emerald-400/30 text-emerald-300'
            : 'bg-white/[0.06] border-white/[0.10] text-slate-300'
            }`}
        >
          {modelSettings.tools_enabled ? 'เปิดใช้งาน (.env)' : 'ปิดใช้งาน (.env)'}
        </span>
        <span className="text-[11px] text-slate-400 tabular-nums">
          {modelSettings.available_tools.length} tool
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

      {/* Real-time visual proportion bar */}
      <div className="h-2 rounded-full bg-white/[0.08] overflow-hidden flex">
        <div
          className="h-full bg-blue-500 transition-all duration-150"
          style={{ width: `${densePct}%` }}
        />
        <div
          className="h-full bg-emerald-400 transition-all duration-150"
          style={{ width: `${lexicalPct}%` }}
        />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-xs font-medium text-slate-300">
              น้ำหนัก Dense Vector
            </label>
            <span className="px-2 py-0.5 rounded-full bg-white/[0.08] text-[11px] text-slate-200 tabular-nums">
              {denseWeight.toFixed(2)}
            </span>
          </div>
          <input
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
            <label className="text-xs font-medium text-slate-300">
              น้ำหนัก Lexical FTS + Trigram
            </label>
            <span className="px-2 py-0.5 rounded-full bg-white/[0.08] text-[11px] text-slate-200 tabular-nums">
              {lexicalWeight.toFixed(2)}
            </span>
          </div>
          <input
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

export const SettingsPage: React.FC<SettingsPageProps> = ({
  collections,
  activeCollectionId,
  onSelectCollection,
  modelSettings,
  onRefreshCollections,
}) => {
  const activeCollection = collections.find((c) => c.id === activeCollectionId);
  const [drafts, setDrafts] = useState<Record<string, CollectionSettings>>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!activeCollection) {
    return (
      <AuroraPageShell maxWidthClass="max-w-4xl">
        <div className="aurora-glass-card rounded-[24px] p-10 text-center text-sm text-slate-300">
          กรุณาเลือกหรือสร้างชุดข้อมูลก่อนเพื่อปรับแต่งการตั้งค่า
        </div>
      </AuroraPageShell>
    );
  }

  const form: CollectionSettings = drafts[activeCollection.id] ?? {
    ...activeCollection.settings,
    groq_model:
      activeCollection.settings.groq_model || modelSettings?.groq_default_model || '',
    use_tools: activeCollection.settings.use_tools ?? false,
    enabled_tools: activeCollection.settings.enabled_tools ?? null,
  };

  const setForm = (next: CollectionSettings) => {
    setDrafts((prev) => ({ ...prev, [activeCollection.id]: next }));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      await api.updateCollection(activeCollection.id, { settings: form });
      await onRefreshCollections();
      setMessage('บันทึกการตั้งค่า RAG ของชุดข้อมูลเรียบร้อยแล้ว');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const tempProgress = `${Math.min(MAX_PERCENT, Math.max(0, form.temperature * MAX_PERCENT))}%`;

  return (
    <AuroraPageShell maxWidthClass="max-w-4xl">
      <div className="flex flex-wrap items-center justify-between gap-4 relative z-20">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-100 drop-shadow-[0_2px_16px_rgba(16,185,129,0.14)]">
            ตั้งค่า RAG และโมเดล
          </h1>

        </div>
        <CollectionSelector
          collections={collections}
          activeCollectionId={activeCollectionId}
          onSelectCollection={onSelectCollection}
          variant="glass"
          placement="bottom"
          align="right"
        />
      </div>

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
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                โมเดล Groq หลัก
              </label>
              <div className="relative">
                <select
                  value={form.groq_model ?? ''}
                  onChange={(e) => setForm({ ...form, groq_model: e.target.value })}
                  className="aurora-input w-full appearance-none rounded-2xl pl-3.5 pr-9 py-2.5 text-xs cursor-pointer"
                >
                  {(modelSettings?.groq_available_models ?? []).map((m) => (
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
                <label className="text-xs font-medium text-slate-300">
                  จำนวน Parent Sections (Top-K)
                </label>
                <span className="px-2 py-0.5 rounded-full bg-white/[0.08] text-[11px] text-slate-200 tabular-nums">
                  {form.top_k} ส่วน
                </span>
              </div>
              <input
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
                <label className="text-xs font-medium text-slate-300">Temperature</label>
                <span className="px-2 py-0.5 rounded-full bg-white/[0.08] text-[11px] text-slate-200 tabular-nums">
                  {form.temperature.toFixed(2)}
                </span>
              </div>
              <input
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
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                ความยาวคำตอบสูงสุด (Max Tokens)
              </label>
              <input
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
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                ขนาด Parent Chunk (ตัวอักษร)
              </label>
              <input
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
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                ขนาด Child Chunk (ตัวอักษร)
              </label>
              <input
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
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                ระยะซ้อนทับ Child Overlap (ตัวอักษร)
              </label>
              <input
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

        {/* Section 3: Reranker */}
        <section className="aurora-glass-card rounded-[24px] p-6 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              ตัวจัดอันดับผลลัพธ์ (Reranker)
            </h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              ควบคุมการคัดกรองและจัดอันดับบริบทเพิ่มเติมสำหรับชุดข้อมูลนี้
            </p>
          </div>

          <ToggleSwitch
            checked={form.use_reranker}
            onChange={(checked) => setForm({ ...form, use_reranker: checked })}
            label="เปิดใช้งาน Reranker"
            description="จัดอันดับความเกี่ยวข้องของเนื้อหาใหม่ (ต้องตั้งค่า RERANKER_PROVIDER != disabled ใน .env)"
          />
        </section>

        {/* Section 4: Tool Calling */}
        <section className="aurora-glass-card rounded-[24px] p-6 space-y-4">
          <div className="flex items-center gap-2">
            <WrenchIcon className="w-4 h-4 text-emerald-300 shrink-0" />
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Tool Calling (เครื่องมือตรวจสอบข้อมูล)
              </h2>
              <p className="text-[11px] text-slate-400 mt-0.5">
                อนุญาตให้โมเดลเรียก Python Read-only Tools เพื่อเช็คข้อมูลสดเพิ่มเติมจากเอกสารในชุดข้อมูลนี้
              </p>
            </div>
          </div>

          {modelSettings && !modelSettings.tools_enabled && (
            <div className="px-3.5 py-2.5 rounded-2xl bg-amber-500/10 border border-amber-400/25 text-xs text-amber-200">
              ระบบ Tool Calling ถูกปิดอยู่ใน .env (TOOLS_ENABLED=false) การตั้งค่านี้จะมีผลเมื่อเปิดใช้งานใน .env
            </div>
          )}

          <ToggleSwitch
            checked={form.use_tools}
            onChange={(checked) => setForm({ ...form, use_tools: checked })}
            label="เปิดใช้งาน Tool Calling สำหรับชุดข้อมูลนี้"
            description="อนุญาตให้โมเดลเรียกใช้ Tool ที่เปิดสิทธิ์ไว้ด้านล่างระหว่างสร้างคำตอบ"
          />

          {form.use_tools && (
            <div className="space-y-3 pt-1">
              <ToggleSwitch
                checked={form.enabled_tools === null}
                onChange={(allowAll) =>
                  setForm({
                    ...form,
                    enabled_tools: allowAll
                      ? null
                      : (modelSettings?.available_tools ?? []).map((t) => t.name),
                  })
                }
                label="อนุญาตทุก Tool ที่ลงทะเบียนอัตโนมัติ"
                description="เปิดสิทธิ์ให้ใช้ทุก Tool ในระบบ หรือปิดเพื่อเลือกอนุญาตเฉพาะบาง Tool ด้านล่าง"
              />

              <div className="aurora-glass-panel rounded-2xl p-4 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-200">
                    รายการ Tool ที่ลงทะเบียนใน Backend
                  </span>
                  <span className="text-[11px] text-slate-400 tabular-nums">
                    {(modelSettings?.available_tools ?? []).length} รายการ
                  </span>
                </div>

                {(modelSettings?.available_tools ?? []).length === 0 ? (
                  <p className="text-xs text-slate-400">
                    ยังไม่มี Tool ที่ลงทะเบียนใน ToolRegistry
                  </p>
                ) : (
                  <div className="space-y-2">
                    {(modelSettings?.available_tools ?? []).map((tool) => {
                      const allowAll = form.enabled_tools === null;
                      const isChecked =
                        allowAll || (form.enabled_tools ?? []).includes(tool.name);

                      const handleToggleTool = () => {
                        if (allowAll) return;
                        const current = form.enabled_tools ?? [];
                        const next = current.includes(tool.name)
                          ? current.filter((n) => n !== tool.name)
                          : [...current, tool.name];
                        setForm({ ...form, enabled_tools: next });
                      };

                      return (
                        <label
                          key={tool.name}
                          className={`flex items-start gap-3 rounded-xl border p-3 transition-colors ${isChecked
                            ? 'border-emerald-400/25 bg-emerald-500/[0.06]'
                            : 'border-white/[0.06] bg-white/[0.02]'
                            } ${allowAll ? 'cursor-default' : 'cursor-pointer hover:bg-white/[0.04]'}`}
                        >
                          <input
                            type="checkbox"
                            checked={isChecked}
                            disabled={allowAll}
                            onChange={handleToggleTool}
                            className="mt-0.5 h-4 w-4 rounded border-white/20 bg-black/40 text-emerald-500 focus:ring-emerald-400/40 disabled:opacity-60"
                          />
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-xs font-medium text-slate-100">
                                {tool.name}
                              </span>
                              {allowAll && (
                                <span className="px-2 py-0.5 rounded-full bg-emerald-500/12 border border-emerald-400/25 text-[10px] text-emerald-300">
                                  อัตโนมัติ
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-slate-400 leading-relaxed">
                              {tool.description}
                            </p>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>

        {message && (
          <div className="px-4 py-3 rounded-2xl bg-emerald-500/12 border border-emerald-400/30 text-xs text-emerald-200">
            {message}
          </div>
        )}
        {error && (
          <div className="px-4 py-3 rounded-2xl bg-red-500/10 border border-red-500/30 text-xs text-red-200">
            {error}
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="px-6 py-2.5 rounded-full bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-medium transition-colors cursor-pointer"
          >
            {saving ? 'กำลังบันทึก...' : 'บันทึกการตั้งค่า'}
          </button>
        </div>
      </form>
    </AuroraPageShell>
  );
};
