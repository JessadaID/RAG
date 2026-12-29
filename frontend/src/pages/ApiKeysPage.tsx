import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import { AuroraPageShell } from '../components/AuroraPageShell';
import { CheckIcon, CopyIcon, KeyIcon, TrashIcon } from '../components/Icons';
import { ToggleSwitch } from '../components/ToggleSwitch';
import { AlertBanner } from '../components/ui/AlertBanner';
import { useModal } from '../context/modalContext';
import type {
  ApiKeyCreatedResponse,
  ApiKeyItem,
  Collection,
} from '../types';
import { FOCUS_RING, cn, formatDateTime, formatNumber } from '../utils/ui';

interface ApiKeysPageProps {
  collections: Collection[];
}

export const ApiKeysPage: React.FC<ApiKeysPageProps> = ({ collections }) => {
  const modal = useModal();
  const [keys, setKeys] = useState<ApiKeyItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdKey, setCreatedKey] = useState<ApiKeyCreatedResponse | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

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
    if (!name.trim() || !systemName.trim()) {
      setError('กรุณากรอกชื่อ Token และชื่อระบบ');
      return;
    }
    if (!allowAllCollections && selectedCollections.length === 0) {
      setError('กรุณาเลือกชุดข้อมูลอย่างน้อย 1 ชุด หรือเปิดอนุญาตทุกชุดข้อมูล');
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
      setName('');
      setSystemName('');
      setDescription('');
      setExpiresDate('');
      setAllowAllCollections(true);
      setSelectedCollections([]);
      await loadKeys();
    } catch (err) {
      setError((err as Error).message);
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
    <AuroraPageShell maxWidthClass="max-w-5xl">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-100 drop-shadow-[0_2px_16px_rgba(16,185,129,0.14)]">
            API Tokens สำหรับเชื่อมต่อระบบภายนอก
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            สร้าง Token เพื่ออนุญาตให้ระบบอื่นเรียกใช้งาน RAG API พร้อมบังคับส่งรหัสพนักงานและสาขาทุกครั้ง
          </p>
        </div>
      </div>

      {error && <AlertBanner variant="error">{error}</AlertBanner>}

      <span className="sr-only" aria-live="polite">
        {copiedField ? 'คัดลอกลงคลิปบอร์ดแล้ว' : ''}
      </span>

      {/* One-time token reveal banner */}
      {createdKey && (
        <section className="aurora-glass-card rounded-[24px] p-6 border border-emerald-400/35 bg-emerald-500/[0.06] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-emerald-200">
                สร้าง Token เรียบร้อยแล้ว — คัดลอกเก็บไว้ทันที
              </h2>
              <p className="text-[11px] text-emerald-100/80 mt-0.5">
                ระบบเก็บเฉพาะ SHA-256 hash เพื่อความปลอดภัย จึงจะแสดง Token ฉบับเต็มเพียงครั้งเดียวเท่านั้น
              </p>
            </div>
            <button
              type="button"
              onClick={() => setCreatedKey(null)}
              className={cn(
                'px-3 py-1 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-xs text-slate-200 transition-colors cursor-pointer',
                FOCUS_RING
              )}
            >
              ปิด
            </button>
          </div>

          <div className="space-y-3 text-xs">
            <div className="aurora-glass-panel rounded-2xl p-3 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-slate-400">API Token</span>
                <button
                  type="button"
                  onClick={() => void handleCopy('token', createdKey.token)}
                  className={cn(
                    'inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 text-[11px] transition-colors cursor-pointer',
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

            <div className="aurora-glass-panel rounded-2xl p-3 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-slate-400">ตัวอย่างไฟล์ .env</span>
                <button
                  type="button"
                  onClick={() => void handleCopy('env', createdKey.env_snippet)}
                  className={cn(
                    'inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-slate-200 text-[11px] transition-colors cursor-pointer',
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

            <div className="aurora-glass-panel rounded-2xl p-3 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-slate-400">ตัวอย่าง curl</span>
                <button
                  type="button"
                  onClick={() => void handleCopy('curl', createdKey.curl_snippet)}
                  className={cn(
                    'inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-slate-200 text-[11px] transition-colors cursor-pointer',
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

      {/* Create form */}
      <form onSubmit={handleCreate} className="aurora-glass-card rounded-[24px] p-6 space-y-4">
        <div className="flex items-center gap-2">
          <KeyIcon className="w-4 h-4 text-emerald-300" />
          <h2 className="text-sm font-semibold text-slate-100">สร้าง API Token ใหม่</h2>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label htmlFor="api-key-name" className="block text-xs font-medium text-slate-300 mb-1.5">
              ชื่อ Token *
            </label>
            <input
              id="api-key-name"
              name="token_name"
              type="text"
              autoComplete="off"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="เช่น CRM Production Key…"
              className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs"
            />
          </div>
          <div>
            <label htmlFor="api-key-system" className="block text-xs font-medium text-slate-300 mb-1.5">
              ชื่อระบบที่เชื่อมต่อ *
            </label>
            <input
              id="api-key-system"
              name="system_name"
              type="text"
              autoComplete="off"
              value={systemName}
              onChange={(e) => setSystemName(e.target.value)}
              placeholder="เช่น CRM, LINE OA, HR Portal…"
              className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs"
            />
          </div>
          <div>
            <label htmlFor="api-key-expires" className="block text-xs font-medium text-slate-300 mb-1.5">
              วันหมดอายุ (ไม่บังคับ)
            </label>
            <input
              id="api-key-expires"
              name="expires_date"
              type="date"
              value={expiresDate}
              onChange={(e) => setExpiresDate(e.target.value)}
              className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs"
            />
          </div>
        </div>

        <div>
          <label htmlFor="api-key-description" className="block text-xs font-medium text-slate-300 mb-1.5">
            คำอธิบาย (ไม่บังคับ)
          </label>
          <input
            id="api-key-description"
            name="description"
            type="text"
            autoComplete="off"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="ระบุรายละเอียดหรือผู้ดูแลระบบ…"
            className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs"
          />
        </div>

        <ToggleSwitch
          checked={allowAllCollections}
          onChange={setAllowAllCollections}
          label="อนุญาตเข้าถึงทุกชุดข้อมูล"
          description="ปิดสวิตช์นี้หากต้องการจำกัดสิทธิ์เฉพาะบางชุดข้อมูล"
        />

        {!allowAllCollections && (
          <div className="aurora-glass-panel rounded-2xl p-4 flex flex-wrap gap-2">
            {collections.map((col) => {
              const checked = selectedCollections.includes(col.id);
              return (
                <label
                  key={col.id}
                  className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full border text-xs cursor-pointer transition-colors ${checked
                    ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-200'
                    : 'bg-white/[0.03] border-white/[0.08] text-slate-300 hover:bg-white/[0.06]'
                    }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() =>
                      setSelectedCollections((prev) =>
                        checked ? prev.filter((id) => id !== col.id) : [...prev, col.id]
                      )
                    }
                    className="rounded border-white/20 bg-black/40 text-emerald-500"
                  />
                  <span>{col.name}</span>
                </label>
              );
            })}
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={creating}
            className={cn(
              'px-5 py-2.5 rounded-full bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium transition-colors cursor-pointer',
              FOCUS_RING
            )}
          >
            {creating ? 'กำลังสร้าง…' : 'สร้าง API Token'}
          </button>
        </div>
      </form>

      {/* Token list */}
      <section className="aurora-glass-card rounded-[24px] p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-100">รายการ Token ทั้งหมด</h2>
          <span className="text-[11px] text-slate-400 tabular-nums">{keys.length} รายการ</span>
        </div>

        {loading ? (
          <div role="status" aria-live="polite" className="py-8 text-center text-xs text-slate-400">
            กำลังโหลด…
          </div>
        ) : keys.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400">
            ยังไม่มี API Token — สร้าง Token ด้านบนเพื่อให้ระบบอื่นเชื่อมต่อเข้ามาได้
          </div>
        ) : (
          <div className="space-y-3">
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
                  className="aurora-glass-panel rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4"
                >
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-slate-100">{item.name}</span>
                      <span className="px-2 py-0.5 rounded-full bg-blue-500/15 border border-blue-400/25 text-[11px] text-blue-200">
                        {item.system_name}
                      </span>
                      <code className="px-2 py-0.5 rounded bg-white/[0.06] font-mono text-[11px] text-slate-300">
                        {item.token_prefix}…
                      </code>
                    </div>
                    {item.description && (
                      <p className="text-[11px] text-slate-400">{item.description}</p>
                    )}
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-400 tabular-nums">
                      <span>สิทธิ์: {scopeLabel}</span>
                      <span>เรียกใช้: {formatNumber(item.request_count)} ครั้ง</span>
                      <span>Token รวม: {formatNumber(item.total_tokens)}</span>
                      <span>ล่าสุด: {formatDateTime(item.last_used_at)}</span>
                      {item.expires_at && <span>หมดอายุ: {formatDateTime(item.expires_at)}</span>}
                    </div>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <ToggleSwitch
                      checked={item.is_active}
                      onChange={(checked) => void handleToggleActive(item, checked)}
                      label={item.is_active ? 'เปิดใช้งาน' : 'ปิดใช้งาน'}
                      description=""
                    />
                    <button
                      type="button"
                      onClick={() => void handleDelete(item)}
                      className={cn(
                        'p-2 rounded-full bg-white/[0.05] hover:bg-red-500/20 border border-white/[0.08] hover:border-red-500/35 text-slate-300 hover:text-red-200 transition-colors cursor-pointer',
                        FOCUS_RING
                      )}
                      title="ลบ Token"
                      aria-label={`ลบ Token ${item.name}`}
                    >
                      <TrashIcon className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Quick reference */}
      <section className="aurora-glass-card rounded-[24px] p-6 space-y-3 text-xs">
        <h2 className="text-sm font-semibold text-slate-100">สรุป Endpoints สำหรับระบบภายนอก</h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="aurora-glass-panel rounded-2xl p-3.5 space-y-1">
            <div className="font-mono text-[11px] text-emerald-300">POST /api/v1/external/query</div>
            <div className="text-[11px] text-slate-400">ส่งคำถามและรับคำตอบแบบ JSON พร้อม citations และ token usage</div>
          </div>
          <div className="aurora-glass-panel rounded-2xl p-3.5 space-y-1">
            <div className="font-mono text-[11px] text-emerald-300">POST /api/v1/external/query/stream</div>
            <div className="text-[11px] text-slate-400">รับคำตอบแบบ SSE streaming (meta, citations, token, done)</div>
          </div>
          <div className="aurora-glass-panel rounded-2xl p-3.5 space-y-1">
            <div className="font-mono text-[11px] text-emerald-300">GET /api/v1/external/collections</div>
            <div className="text-[11px] text-slate-400">ตรวจสอบรายการชุดข้อมูลที่ Token นี้เข้าถึงได้</div>
          </div>
        </div>
        <p className="text-[11px] text-slate-400">
          ทุกคำขอถาม-ตอบต้องส่ง Header <code className="text-slate-200">Authorization: Bearer &lt;token&gt;</code> และบังคับส่ง{' '}
          <code className="text-slate-200">employee_id</code> กับ <code className="text-slate-200">branch</code>{' '}
          ใน JSON body หรือ Header <code className="text-slate-200">X-Employee-Id</code> / <code className="text-slate-200">X-Branch</code>
        </p>
      </section>
    </AuroraPageShell>
  );
};
