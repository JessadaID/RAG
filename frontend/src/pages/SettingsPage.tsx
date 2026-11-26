import React, { useState } from 'react';
import { api } from '../api/client';
import type { Collection, CollectionSettings, ModelSettings } from '../types';

interface SettingsPageProps {
  collections: Collection[];
  activeCollectionId: string;
  onSelectCollection: (id: string) => void;
  modelSettings: ModelSettings | null;
  onRefreshCollections: () => Promise<void>;
}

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
      <div className="p-6 text-sm text-slate-400">Select or create a collection first.</div>
    );
  }

  const form: CollectionSettings = drafts[activeCollection.id] ?? {
    ...activeCollection.settings,
    groq_model:
      activeCollection.settings.groq_model || modelSettings?.groq_default_model || '',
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
      setMessage('Saved collection RAG settings.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto p-6 bg-[#0b0f19]">
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-lg font-semibold text-slate-100">RAG & Model Settings</h1>
            <p className="text-xs text-slate-400">
              Models and global cache toggle are loaded from .env; tune per-collection retrieval
              and chunking parameters below.
            </p>
          </div>
          <select
            value={activeCollectionId}
            onChange={(e) => onSelectCollection(e.target.value)}
            className="bg-[#111827] border border-[#334155] rounded px-3 py-1.5 text-sm text-slate-100"
          >
            {collections.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        {/* Read-only Env Summary */}
        {modelSettings && (
          <div className="bg-[#111827] border border-[#1f2937] rounded-lg p-4 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div>
              <div className="text-slate-400">OCR Engine</div>
              <div className="text-slate-100 font-medium truncate">{modelSettings.ocr_model}</div>
            </div>
            <div>
              <div className="text-slate-400">Embedding</div>
              <div className="text-slate-100 font-medium">
                {modelSettings.embedding_model} ({modelSettings.embedding_dimension}d)
              </div>
            </div>
            <div>
              <div className="text-slate-400">Global Redis Cache</div>
              <div className="text-slate-100 font-medium">
                {modelSettings.cache_enabled ? 'Enabled (.env)' : 'Disabled (.env)'}
              </div>
            </div>
            <div>
              <div className="text-slate-400">Reranker Provider</div>
              <div className="text-slate-100 font-medium">{modelSettings.reranker_provider}</div>
            </div>
          </div>
        )}

        <form
          onSubmit={handleSave}
          className="bg-[#111827] border border-[#1f2937] rounded-lg p-5 space-y-5"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Default Groq Model
              </label>
              <select
                value={form.groq_model ?? ''}
                onChange={(e) => setForm({ ...form, groq_model: e.target.value })}
                className="w-full bg-[#0b0f19] border border-[#334155] rounded px-3 py-2 text-xs text-slate-100"
              >
                {(modelSettings?.groq_available_models ?? []).map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Top-K Parent Sections ({form.top_k})
              </label>
              <input
                type="number"
                min={1}
                max={20}
                value={form.top_k}
                onChange={(e) => setForm({ ...form, top_k: Number(e.target.value) })}
                className="w-full bg-[#0b0f19] border border-[#334155] rounded px-3 py-2 text-xs text-slate-100"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Temperature ({form.temperature})
              </label>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={form.temperature}
                onChange={(e) => setForm({ ...form, temperature: Number(e.target.value) })}
                className="w-full"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">Max Tokens</label>
              <input
                type="number"
                min={128}
                max={8192}
                step={128}
                value={form.max_tokens}
                onChange={(e) => setForm({ ...form, max_tokens: Number(e.target.value) })}
                className="w-full bg-[#0b0f19] border border-[#334155] rounded px-3 py-2 text-xs text-slate-100"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Dense Vector Weight ({form.dense_weight})
              </label>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={form.dense_weight}
                onChange={(e) => {
                  const dense = Number(e.target.value);
                  setForm({
                    ...form,
                    dense_weight: dense,
                    lexical_weight: Number((1 - dense).toFixed(2)),
                  });
                }}
                className="w-full"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Lexical FTS + Trigram Weight ({form.lexical_weight})
              </label>
              <input
                type="number"
                min={0}
                max={1}
                step={0.05}
                value={form.lexical_weight}
                onChange={(e) => setForm({ ...form, lexical_weight: Number(e.target.value) })}
                className="w-full bg-[#0b0f19] border border-[#334155] rounded px-3 py-2 text-xs text-slate-100"
              />
            </div>
          </div>

          <div className="pt-3 border-t border-[#1f2937] grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Parent Chunk Size (chars)
              </label>
              <input
                type="number"
                min={400}
                max={6000}
                value={form.parent_chunk_size}
                onChange={(e) => setForm({ ...form, parent_chunk_size: Number(e.target.value) })}
                className="w-full bg-[#0b0f19] border border-[#334155] rounded px-3 py-2 text-xs text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Child Chunk Size (chars)
              </label>
              <input
                type="number"
                min={150}
                max={2000}
                value={form.child_chunk_size}
                onChange={(e) => setForm({ ...form, child_chunk_size: Number(e.target.value) })}
                className="w-full bg-[#0b0f19] border border-[#334155] rounded px-3 py-2 text-xs text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Child Overlap (chars)
              </label>
              <input
                type="number"
                min={0}
                max={400}
                value={form.child_overlap}
                onChange={(e) => setForm({ ...form, child_overlap: Number(e.target.value) })}
                className="w-full bg-[#0b0f19] border border-[#334155] rounded px-3 py-2 text-xs text-slate-100"
              />
            </div>
          </div>

          <div className="pt-3 border-t border-[#1f2937] flex flex-wrap gap-6 text-xs text-slate-200">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={form.use_cache}
                onChange={(e) => setForm({ ...form, use_cache: e.target.checked })}
              />
              <span>Enable Answer Cache for this Collection</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={form.use_reranker}
                onChange={(e) => setForm({ ...form, use_reranker: e.target.checked })}
              />
              <span>Enable Reranker (requires RERANKER_PROVIDER != disabled)</span>
            </label>
          </div>

          {message && (
            <div className="px-3 py-2 rounded bg-emerald-950 border border-emerald-700 text-xs text-emerald-200">
              {message}
            </div>
          )}
          {error && (
            <div className="px-3 py-2 rounded bg-red-950 border border-red-800 text-xs text-red-200">
              {error}
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded bg-[#2563eb] hover:bg-[#1d4ed8] disabled:opacity-50 text-white text-xs font-medium"
            >
              {saving ? 'Saving...' : 'Save Settings'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
