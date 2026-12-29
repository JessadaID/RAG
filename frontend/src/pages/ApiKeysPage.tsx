import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { api } from '../api/client';
import { AuroraPageShell } from '../components/AuroraPageShell';
import {
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  CopyIcon,
  PlusIcon,
  TrashIcon,
} from '../components/Icons';
import { ToggleSwitch } from '../components/ToggleSwitch';
import { AlertBanner } from '../components/ui/AlertBanner';
import { useModal } from '../context/modalContext';
import type {
  ApiKeyCreatedResponse,
  ApiKeyItem,
  Collection,
} from '../types';
import {
  APPLE_SPRING_POPOVER,
  FOCUS_RING,
  PRESS_FEEDBACK,
  cn,
  formatDateTime,
  formatNumber,
} from '../utils/ui';

interface ApiKeysPageProps {
  collections: Collection[];
}

export const ApiKeysPage: React.FC<ApiKeysPageProps> = ({ collections }) => {
  const modal = useModal();
  const [keys, setKeys] = useState<ApiKeyItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [createdKey, setCreatedKey] = useState<ApiKeyCreatedResponse | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [createModalOpen, setCreateModalOpen] = useState(false);

  const [name, setName] = useState('');
  const [systemName, setSystemName] = useState('');
  const [description, setDescription] = useState('');
  const [allowAllCollections, setAllowAllCollections] = useState(true);
  const [selectedCollections, setSelectedCollections] = useState<string[]>([]);
  const [expiresDate, setExpiresDate] = useState('');

  const loadKeys = useCallback(async () => {
    try {
      const data = await api.listApiKeys();
      setKeys(data);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .listApiKeys()
      .then((data) => {
        if (!cancelled) setKeys(data);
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
  }, []);

  useEffect(() => {
    if (!createModalOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setCreateModalOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [createModalOpen]);

  const openCreateModal = () => {
    setName('');
    setSystemName('');
    setDescription('');
    setExpiresDate('');
    setAllowAllCollections(true);
    setSelectedCollections([]);
    setFormError(null);
    setCreateModalOpen(true);
  };

  const handleCopy = async (field: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField((prev) => (prev === field ? null : prev)), 2000);
    } catch {
      setError('ไม่สามารถคัดลอกลงคลิปบอร์ดได้');
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!name.trim() || !systemName.trim()) {
      setFormError('กรุณากรอกชื่อ Token และชื่อระบบ');
      return;
    }
    if (!allowAllCollections && selectedCollections.length === 0) {
      setFormError('กรุณาเลือกชุดข้อมูลอย่างน้อย 1 ชุด หรือเปิดอนุญาตทุกชุดข้อมูล');
      return;
    }

    setCreating(true);
    setError(null);
    try {
      const expiresAt = expiresDate ? `${expiresDate}T23:59:59Z` : null;
      const res = await api.createApiKey({
        name: name.trim(),
        system_name: systemName.trim(),
        description: description.trim() || null,
        allowed_collection_ids: allowAllCollections ? null : selectedCollections,
        expires_at: expiresAt,
      });
      setCreatedKey(res);
      setCreateModalOpen(false);
      await loadKeys();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setCreating(false);
    }
  };

  const handleToggleActive = async (item: ApiKeyItem, nextActive: boolean) => {
    setError(null);
    try {
      const updated = await api.updateApiKey(item.id, { is_active: nextActive });
      setKeys((prev) =>
        prev.map((k) => (k.id === item.id ? { ...k, ...updated } : k))
      );
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleDelete = async (item: ApiKeyItem) => {
    const confirmed = await modal.delete({
      title: 'เพิกถอน API Token',
      description: `ต้องการลบ Token "${item.name}" (${item.system_name}) ใช่หรือไม่?\nระบบภายนอกที่ใช้ Token นี้จะเชื่อมต่อไม่ได้ทันที แต่ประวัติรายงานย้อนหลังยังคงอยู่`,
      confirmLabel: 'ลบ Token',
      cancelLabel: 'ยกเลิก',
    });
    if (!confirmed) return;

    setError(null);
    try {
      await api.deleteApiKey(item.id);
      setKeys((prev) => prev.filter((k) => k.id !== item.id));
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const collectionMap = new Map(collections.map((c) => [c.id, c.name]));

  return (
    <>
      <AuroraPageShell maxWidthClass="max-w-5xl">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-100 drop-shadow-[0_2px_16px_rgba(16,185,129,0.14)]">
              API Tokens
            </h1>
            <p className="text-xs text-slate-400 mt-1">
              ออก Token ให้ระบบภายนอกเรียกใช้ RAG API พร้อมบังคับส่งรหัสพนักงานและสาขาทุกครั้ง
            </p>
          </div>

          <button
            type="button"
            onClick={openCreateModal}
            className={cn(
              'px-4 py-2 rounded-full bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer',
              PRESS_FEEDBACK,
              FOCUS_RING
            )}
          >
            <PlusIcon className="w-3.5 h-3.5" />
            <span>สร้าง API Token</span>
          </button>
        </div>

        {error && <AlertBanner variant="error">{error}</AlertBanner>}

        <span className="sr-only" aria-live="polite">
          {copiedField ? 'คัดลอกลงคลิปบอร์ดแล้ว' : ''}
        </span>

        {/* One-time token reveal banner */}
        {createdKey && (
          <section className="aurora-glass-card rounded-[22px] p-5 border border-emerald-400/35 bg-emerald-500/[0.06] space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-emerald-200">
                  สร้าง Token เรียบร้อยแล้ว — คัดลอกเก็บไว้ทันที
                </h2>
                <p className="text-[11px] text-emerald-100/80 mt-0.5">
                  ระบบแสดง Token ฉบับเต็มเพียงครั้งเดียวเท่านั้น
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCreatedKey(null)}
                className={cn(
                  'px-3 py-1 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-xs text-slate-200 cursor-pointer',
                  PRESS_FEEDBACK,
                  FOCUS_RING
                )}
              >
                ปิด
              </button>
            </div>

            <div className="space-y-2.5 text-xs">
              <div className="rounded-xl bg-black/30 p-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-slate-400">API Token</span>
                  <button
                    type="button"
                    onClick={() => void handleCopy('token', createdKey.token)}
                    className={cn(
                      'inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 text-[11px] cursor-pointer',
                      PRESS_FEEDBACK,
                      FOCUS_RING
                    )}
                  >
                    {copiedField === 'token' ? <CheckIcon className="w-3 h-3" /> : <CopyIcon className="w-3 h-3" />}
                    <span>{copiedField === 'token' ? 'คัดลอกแล้ว' : 'คัดลอก'}</span>
                  </button>
                </div>
                <code className="block font-mono text-[11px] text-slate-100 break-all">
                  {createdKey.token}
                </code>
              </div>

              <div className="rounded-xl bg-black/30 p-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-slate-400">ตัวอย่างไฟล์ .env</span>
                  <button
                    type="button"
                    onClick={() => void handleCopy('env', createdKey.env_snippet)}
                    className={cn(
                      'inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-slate-200 text-[11px] cursor-pointer',
                      PRESS_FEEDBACK,
                      FOCUS_RING
                    )}
                  >
                    {copiedField === 'env' ? <CheckIcon className="w-3 h-3" /> : <CopyIcon className="w-3 h-3" />}
                    <span>{copiedField === 'env' ? 'คัดลอกแล้ว' : 'คัดลอก .env'}</span>
                  </button>
                </div>
                <pre className="font-mono text-[11px] text-slate-200 whitespace-pre-wrap break-all">
                  {createdKey.env_snippet}
                </pre>
              </div>

              <div className="rounded-xl bg-black/30 p-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-slate-400">ตัวอย่าง curl</span>
                  <button
                    type="button"
                    onClick={() => void handleCopy('curl', createdKey.curl_snippet)}
                    className={cn(
                      'inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-slate-200 text-[11px] cursor-pointer',
                      PRESS_FEEDBACK,
                      FOCUS_RING
                    )}
                  >
                    {copiedField === 'curl' ? <CheckIcon className="w-3 h-3" /> : <CopyIcon className="w-3 h-3" />}
                    <span>{copiedField === 'curl' ? 'คัดลอกแล้ว' : 'คัดลอก curl'}</span>
                  </button>
                </div>
                <pre className="font-mono text-[11px] text-slate-200 whitespace-pre-wrap break-all">
                  {createdKey.curl_snippet}
                </pre>
              </div>
            </div>
          </section>
        )}

        {/* Token List First */}
        <section className="aurora-glass-card rounded-[22px] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-white/[0.08] flex items-center justify-between">
            <h2 className="text-xs font-semibold text-slate-300 uppercase tracking-wider">
              รายการ Token ทั้งหมด
            </h2>
            <span className="text-xs text-slate-400 tabular-nums">{keys.length} รายการ</span>
          </div>

          {loading ? (
            <div role="status" aria-live="polite" className="p-10 text-center text-xs text-slate-400">
              กำลังโหลด…
            </div>
          ) : keys.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-400">
              ยังไม่มี API Token — กด &ldquo;สร้าง API Token&rdquo; ด้านบนเพื่อให้ระบบภายนอกเชื่อมต่อ
            </div>
          ) : (
            <div className="divide-y divide-white/[0.06]">
              {keys.map((item) => {
                const scopeLabel =
                  item.allowed_collection_ids === null
                    ? 'ทุกชุดข้อมูล'
                    : item.allowed_collection_ids
                        .map((id) => collectionMap.get(id) ?? id.slice(0, 8))
                        .join(', ') || 'ไม่มีชุดข้อมูล';
                return (
                  <div
                    key={item.id}
                    className="px-5 py-4 flex flex-wrap items-center justify-between gap-4 hover:bg-white/[0.02] transition-colors"
                  >
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-slate-100">{item.name}</span>
                        <span className="px-2 py-0.5 rounded-full bg-blue-500/15 text-[11px] text-blue-200">
                          {item.system_name}
                        </span>
                        <code className="px-2 py-0.5 rounded bg-white/[0.06] font-mono text-[11px] text-slate-300">
                          {item.token_prefix}…
                        </code>
                        {!item.is_active && (
                          <span className="px-2 py-0.5 rounded-full bg-red-500/15 text-[10px] text-red-300">
                            ปิดใช้งาน
                          </span>
                        )}
                      </div>
                      {item.description && (
                        <p className="text-[11px] text-slate-400">{item.description}</p>
                      )}
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500 tabular-nums">
                        <span>สิทธิ์: {scopeLabel}</span>
                        <span>เรียกใช้: {formatNumber(item.request_count)} ครั้ง</span>
                        <span>Token รวม: {formatNumber(item.total_tokens)}</span>
                        <span>ล่าสุด: {formatDateTime(item.last_used_at)}</span>
                        {item.expires_at && <span>หมดอายุ: {formatDateTime(item.expires_at)}</span>}
                      </div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <ToggleSwitch
                        variant="inline"
                        checked={item.is_active}
                        onChange={(checked) => void handleToggleActive(item, checked)}
                        label={`เปิดใช้งาน ${item.name}`}
                      />
                      <button
                        type="button"
                        onClick={() => void handleDelete(item)}
                        className={cn(
                          'p-2 rounded-full text-slate-400 hover:text-red-400 hover:bg-red-500/10 cursor-pointer',
                          PRESS_FEEDBACK,
                          FOCUS_RING
                        )}
                        title="ลบ Token"
                        aria-label={`ลบ Token ${item.name}`}
                      >
                        <TrashIcon className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Collapsible Endpoint Reference */}
        <details className="aurora-glass-card rounded-[20px] group overflow-hidden">
          <summary className="px-5 py-3.5 flex items-center justify-between cursor-pointer list-none text-xs font-medium text-slate-300 hover:text-slate-100 select-none">
            <span>สรุป Endpoints สำหรับระบบภายนอก</span>
            <ChevronDownIcon className="w-4 h-4 text-slate-400 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
          </summary>
          <div className="px-5 pb-5 pt-1 space-y-3 border-t border-white/[0.06] text-xs">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-3">
              <div className="rounded-xl bg-white/[0.03] p-3.5 space-y-1">
                <div className="font-mono text-[11px] text-emerald-300">POST /api/v1/external/query</div>
                <div className="text-[11px] text-slate-400">ส่งคำถามและรับคำตอบแบบ JSON พร้อม citations</div>
              </div>
              <div className="rounded-xl bg-white/[0.03] p-3.5 space-y-1">
                <div className="font-mono text-[11px] text-emerald-300">POST /api/v1/external/query/stream</div>
                <div className="text-[11px] text-slate-400">รับคำตอบแบบ SSE streaming</div>
              </div>
              <div className="rounded-xl bg-white/[0.03] p-3.5 space-y-1">
                <div className="font-mono text-[11px] text-emerald-300">GET /api/v1/external/collections</div>
                <div className="text-[11px] text-slate-400">ดูรายการชุดข้อมูลที่ Token เข้าถึงได้</div>
              </div>
            </div>
            <p className="text-[11px] text-slate-400">
              บังคับส่ง <code className="text-slate-200">Authorization: Bearer &lt;token&gt;</code> และ{' '}
              <code className="text-slate-200">employee_id</code> / <code className="text-slate-200">branch</code>{' '}
              ใน JSON body หรือ Header <code className="text-slate-200">X-Employee-Id</code> / <code className="text-slate-200">X-Branch</code>
            </p>
          </div>
        </details>
      </AuroraPageShell>

      {/* Create Token Modal */}
      {createPortal(
        <AnimatePresence>
          {createModalOpen && (
            <motion.div
              key="apikey-modal-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) setCreateModalOpen(false);
              }}
              className="fixed inset-0 z-50 bg-black/65 backdrop-blur-[3px] flex items-center justify-center p-4 overflow-y-auto"
              role="dialog"
              aria-modal="true"
              aria-labelledby="apikey-modal-title"
            >
              <motion.form
                key="apikey-modal-dialog"
                onSubmit={handleCreate}
                initial={{ opacity: 0, scale: 0.95, y: 10, filter: 'blur(4px)' }}
                animate={{ opacity: 1, scale: 1, y: 0, filter: 'blur(0px)' }}
                exit={{ opacity: 0, scale: 0.96, y: 8, filter: 'blur(4px)' }}
                transition={APPLE_SPRING_POPOVER}
                className="w-full max-w-lg rounded-[24px] bg-[#171a21]/92 backdrop-blur-xl border border-white/[0.12] p-6 space-y-4 shadow-[0_24px_64px_rgba(0,0,0,0.75),inset_0_1px_0_rgba(255,255,255,0.10)]"
              >
                <div className="flex items-center justify-between gap-3">
                  <h2 id="apikey-modal-title" className="text-base font-semibold text-slate-100">
                    สร้าง API Token ใหม่
                  </h2>
                  <button
                    type="button"
                    onClick={() => setCreateModalOpen(false)}
                    aria-label="ปิดหน้าต่าง"
                    className={cn(
                      'p-1.5 rounded-full text-slate-400 hover:text-white hover:bg-white/[0.08] cursor-pointer',
                      PRESS_FEEDBACK,
                      FOCUS_RING
                    )}
                  >
                    <CloseIcon className="w-4 h-4" />
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label htmlFor="api-key-name" className="block text-xs font-medium text-slate-300 mb-1.5">
                      ชื่อ Token *
                    </label>
                    <input
                      id="api-key-name"
                      type="text"
                      autoComplete="off"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="เช่น CRM Production Key"
                      className="aurora-input w-full rounded-xl px-3.5 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label htmlFor="api-key-system" className="block text-xs font-medium text-slate-300 mb-1.5">
                      ชื่อระบบที่เชื่อมต่อ *
                    </label>
                    <input
                      id="api-key-system"
                      type="text"
                      autoComplete="off"
                      value={systemName}
                      onChange={(e) => setSystemName(e.target.value)}
                      placeholder="เช่น CRM, LINE OA"
                      className="aurora-input w-full rounded-xl px-3.5 py-2 text-xs"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label htmlFor="api-key-expires" className="block text-xs font-medium text-slate-300 mb-1.5">
                      วันหมดอายุ (ไม่บังคับ)
                    </label>
                    <input
                      id="api-key-expires"
                      type="date"
                      value={expiresDate}
                      onChange={(e) => setExpiresDate(e.target.value)}
                      className="aurora-input w-full rounded-xl px-3.5 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label htmlFor="api-key-description" className="block text-xs font-medium text-slate-300 mb-1.5">
                      คำอธิบาย (ไม่บังคับ)
                    </label>
                    <input
                      id="api-key-description"
                      type="text"
                      autoComplete="off"
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="ผู้ดูแลระบบหรือหมายเหตุ"
                      className="aurora-input w-full rounded-xl px-3.5 py-2 text-xs"
                    />
                  </div>
                </div>

                <div className="border-t border-white/[0.08] pt-1">
                  <ToggleSwitch
                    variant="row"
                    checked={allowAllCollections}
                    onChange={setAllowAllCollections}
                    label="อนุญาตเข้าถึงทุกชุดข้อมูล"
                    description="ปิดเพื่อจำกัดสิทธิ์เฉพาะบางชุดข้อมูล"
                  />
                </div>

                {!allowAllCollections && (
                  <div className="flex flex-wrap gap-2">
                    {collections.map((col) => {
                      const checked = selectedCollections.includes(col.id);
                      return (
                        <label
                          key={col.id}
                          className={cn(
                            'inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs cursor-pointer transition-colors',
                            checked
                              ? 'bg-emerald-500/18 text-emerald-200 ring-1 ring-emerald-400/40'
                              : 'bg-white/[0.05] text-slate-300 hover:bg-white/[0.09]'
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setSelectedCollections((prev) =>
                                checked ? prev.filter((id) => id !== col.id) : [...prev, col.id]
                              )
                            }
                            className="rounded border-white/25 bg-black/40 text-emerald-500"
                          />
                          <span>{col.name}</span>
                        </label>
                      );
                    })}
                  </div>
                )}

                {formError && <AlertBanner variant="error">{formError}</AlertBanner>}

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setCreateModalOpen(false)}
                    className={cn(
                      'px-4 py-2 rounded-full bg-white/[0.06] hover:bg-white/[0.10] text-slate-200 text-xs font-medium cursor-pointer',
                      PRESS_FEEDBACK,
                      FOCUS_RING
                    )}
                  >
                    ยกเลิก
                  </button>
                  <button
                    type="submit"
                    disabled={creating}
                    className={cn(
                      'px-5 py-2 rounded-full bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer',
                      PRESS_FEEDBACK,
                      FOCUS_RING
                    )}
                  >
                    {creating ? 'กำลังสร้าง…' : 'สร้าง API Token'}
                  </button>
                </div>
              </motion.form>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body
      )}
    </>
  );
};
