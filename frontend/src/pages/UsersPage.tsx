import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import { AuroraPageShell } from '../components/AuroraPageShell';
import { EditIcon, TrashIcon, UsersIcon } from '../components/Icons';
import { ToggleSwitch } from '../components/ToggleSwitch';
import { AlertBanner } from '../components/ui/AlertBanner';
import { useModal } from '../context/modalContext';
import type { CurrentUser, PermissionKey, UserItem } from '../types';
import { FOCUS_RING, PRESS_FEEDBACK, cn, formatDateTime } from '../utils/ui';

interface UsersPageProps {
  currentUser: CurrentUser | null;
}

const MIN_PASSWORD_LENGTH = 8;

const PERMISSION_OPTIONS: ReadonlyArray<{
  key: PermissionKey;
  label: string;
  description: string;
}> = [
    {
      key: 'dashboard:view',
      label: 'แดชบอร์ด',
      description: 'ดูรายงานการใช้งานจาก External API และ Export CSV',
    },
    {
      key: 'chat:use',
      label: 'แชททดสอบ',
      description: 'ใช้หน้าแชททดสอบ RAG และดู/ดาวน์โหลดไฟล์ที่อ้างอิง',
    },
    {
      key: 'kb:manage',
      label: 'ฐานความรู้',
      description: 'จัดการ Collection, อัปโหลด PDF, แก้ OCR และ Re-index',
    },
    {
      key: 'api_keys:manage',
      label: 'API Tokens',
      description: 'สร้าง แก้ไข เปิด-ปิด และเพิกถอน External API Tokens',
    },
    {
      key: 'settings:manage',
      label: 'ตั้งค่าระบบ',
      description: 'แก้ไข Collection Settings และ Runtime Settings',
    },
    {
      key: 'health:view',
      label: 'สถานะระบบ',
      description: 'เข้าดูหน้าสถานะการทำงานของระบบและ AI Services',
    },
    {
      key: 'users:manage',
      label: 'ผู้ใช้งาน',
      description: 'สร้าง แก้ไข ปิดใช้งาน ลบผู้ใช้ และกำหนดสิทธิ์ Checkbox',
    },
  ];

const PERMISSION_LABELS: Record<PermissionKey, string> = {
  'dashboard:view': 'แดชบอร์ด',
  'chat:use': 'แชท',
  'kb:manage': 'ฐานความรู้',
  'api_keys:manage': 'API Tokens',
  'settings:manage': 'ตั้งค่า',
  'health:view': 'สถานะระบบ',
  'users:manage': 'ผู้ใช้งาน',
};

const PERMISSION_PRESETS: ReadonlyArray<{
  label: string;
  permissions: PermissionKey[];
}> = [
    { label: 'Report Viewer', permissions: ['dashboard:view', 'health:view'] },
    { label: 'QA / Tester', permissions: ['dashboard:view', 'chat:use'] },
    { label: 'KB Manager', permissions: ['dashboard:view', 'chat:use', 'kb:manage'] },
    {
      label: 'Super Admin',
      permissions: [
        'dashboard:view',
        'chat:use',
        'kb:manage',
        'api_keys:manage',
        'settings:manage',
        'health:view',
        'users:manage',
      ],
    },
  ];

export const UsersPage: React.FC<UsersPageProps> = ({ currentUser }) => {
  const modal = useModal();
  const [users, setUsers] = useState<UserItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [editingUser, setEditingUser] = useState<UserItem | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [selectedPermissions, setSelectedPermissions] = useState<PermissionKey[]>([
    'dashboard:view',
    'health:view',
  ]);

  const loadUsers = useCallback(async () => {
    try {
      const data = await api.listUsers();
      setUsers(data);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .listUsers()
      .then((data) => {
        if (!cancelled) setUsers(data);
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

  const resetForm = () => {
    setEditingUser(null);
    setUsername('');
    setPassword('');
    setIsActive(true);
    setSelectedPermissions(['dashboard:view', 'health:view']);
  };

  const handleStartEdit = (user: UserItem) => {
    setEditingUser(user);
    setUsername(user.username);
    setPassword('');
    setIsActive(user.is_active);
    setSelectedPermissions([...user.permissions]);
    setError(null);
    setSuccess(null);
  };

  const togglePermission = (key: PermissionKey) => {
    setSelectedPermissions((prev) =>
      prev.includes(key) ? prev.filter((p) => p !== key) : [...prev, key]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (!editingUser) {
      const cleanUsername = username.trim().toLowerCase();
      if (!cleanUsername) {
        setError('กรุณากรอกชื่อผู้ใช้');
        return;
      }
      if (password.length < MIN_PASSWORD_LENGTH) {
        setError(`รหัสผ่านต้องมีอย่างน้อย ${MIN_PASSWORD_LENGTH} ตัวอักษร`);
        return;
      }
    } else if (password && password.length < MIN_PASSWORD_LENGTH) {
      setError(`รหัสผ่านใหม่ต้องมีอย่างน้อย ${MIN_PASSWORD_LENGTH} ตัวอักษร`);
      return;
    }

    setSubmitting(true);
    try {
      if (editingUser) {
        await api.updateUser(editingUser.id, {
          ...(password ? { password } : {}),
          permissions: selectedPermissions,
          is_active: isActive,
        });
        setSuccess(`อัปเดตสิทธิ์ของ "${editingUser.username}" เรียบร้อยแล้ว`);
      } else {
        const created = await api.createUser({
          username: username.trim().toLowerCase(),
          password,
          permissions: selectedPermissions,
          is_active: isActive,
        });
        setSuccess(`สร้างบัญชี "${created.username}" เรียบร้อยแล้ว`);
      }
      resetForm();
      await loadUsers();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleActive = async (user: UserItem, nextActive: boolean) => {
    setError(null);
    setSuccess(null);
    try {
      const updated = await api.updateUser(user.id, { is_active: nextActive });
      setUsers((prev) => prev.map((u) => (u.id === user.id ? updated : u)));
      if (editingUser?.id === user.id) setIsActive(updated.is_active);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleDelete = async (user: UserItem) => {
    const confirmed = await modal.delete({
      title: 'ลบผู้ใช้งาน',
      description: `ต้องการลบบัญชี "${user.username}" ใช่หรือไม่?\nการดำเนินการนี้ไม่สามารถย้อนกลับได้`,
      confirmLabel: 'ลบผู้ใช้',
      cancelLabel: 'ยกเลิก',
    });
    if (!confirmed) return;

    setError(null);
    setSuccess(null);
    try {
      await api.deleteUser(user.id);
      if (editingUser?.id === user.id) resetForm();
      setUsers((prev) => prev.filter((u) => u.id !== user.id));
      setSuccess(`ลบบัญชี "${user.username}" เรียบร้อยแล้ว`);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const isEditingSelf = Boolean(editingUser && currentUser?.id === editingUser.id);

  return (
    <AuroraPageShell maxWidthClass="max-w-5xl">
      <header className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-2xl bg-white/[0.06] border border-white/[0.08] text-slate-100">
            <UsersIcon className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl font-semibold text-slate-50">จัดการผู้ใช้งานและสิทธิ์</h1>
            <p className="text-xs text-slate-400 mt-0.5">
              สร้างบัญชีสำหรับผู้ดูแลและติ๊กเลือก Checkbox เพื่อแยกสิทธิ์การเข้าถึงแต่ละหน้า
            </p>
          </div>
        </div>
      </header>

      {error && <AlertBanner variant="error">{error}</AlertBanner>}
      {success && <AlertBanner variant="success">{success}</AlertBanner>}

      {/* Create / Edit Form */}
      <form
        onSubmit={handleSubmit}
        className="rounded-3xl bg-[#171a21]/90 border border-white/[0.08] p-5 sm:p-6 space-y-5"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-slate-100">
            {editingUser ? `แก้ไขผู้ใช้: ${editingUser.username}` : 'เพิ่มผู้ใช้งานใหม่'}
          </h2>
          {editingUser && (
            <button
              type="button"
              onClick={resetForm}
              className={cn(
                'px-3 py-1.5 rounded-full text-xs text-slate-300 bg-white/[0.06] hover:bg-white/[0.10] transition-colors cursor-pointer',
                FOCUS_RING
              )}
            >
              ยกเลิกการแก้ไข
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="user-username" className="block text-xs font-medium text-slate-300 mb-1.5">
              ชื่อผู้ใช้ (Username)
            </label>
            <input
              id="user-username"
              type="text"
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="none"
              disabled={Boolean(editingUser)}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="เช่น report_viewer"
              className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs disabled:opacity-50"
              required={!editingUser}
            />
          </div>

          <div>
            <label htmlFor="user-password" className="block text-xs font-medium text-slate-300 mb-1.5">
              {editingUser ? 'รีเซ็ตรหัสผ่าน (เว้นว่างหากไม่เปลี่ยน)' : 'รหัสผ่าน'}
            </label>
            <input
              id="user-password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={`อย่างน้อย ${MIN_PASSWORD_LENGTH} ตัวอักษร`}
              className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs"
              required={!editingUser}
            />
          </div>
        </div>

        {/* Presets */}
        <div className="space-y-2">
          <div className="text-xs font-medium text-slate-300">ชุดสิทธิ์ด่วน (Quick Presets)</div>
          <div className="flex flex-wrap gap-2">
            {PERMISSION_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => setSelectedPermissions([...preset.permissions])}
                className={cn(
                  'px-3 py-1.5 rounded-full text-xs font-medium border border-white/[0.10] bg-white/[0.04] hover:bg-white/[0.10] text-slate-200 cursor-pointer',
                  PRESS_FEEDBACK,
                  FOCUS_RING
                )}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        {/* Checkbox Permissions */}
        <fieldset className="space-y-2.5">
          <legend className="text-xs font-medium text-slate-300 mb-1">
            สิทธิ์การเข้าถึง (Checkbox Permissions)
          </legend>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {PERMISSION_OPTIONS.map((option) => {
              const checked = selectedPermissions.includes(option.key);
              const lockSelfManage = isEditingSelf && option.key === 'users:manage';
              return (
                <label
                  key={option.key}
                  className={cn(
                    'flex items-start gap-2.5 rounded-2xl border p-3 transition-colors',
                    checked
                      ? 'border-blue-500/50 bg-blue-500/10'
                      : 'border-white/[0.08] bg-white/[0.02] hover:bg-white/[0.05]',
                    lockSelfManage ? 'opacity-70 cursor-not-allowed' : 'cursor-pointer'
                  )}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={lockSelfManage}
                    onChange={() => togglePermission(option.key)}
                    className="mt-0.5 h-4 w-4 rounded border-white/20 bg-[#0f0f0f] text-blue-500 focus:ring-blue-500/50"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-100">{option.label}</div>
                    <div className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                      {option.description}
                    </div>
                  </div>
                </label>
              );
            })}
          </div>
        </fieldset>

        <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
          <div className="flex items-center gap-2.5">
            <ToggleSwitch
              checked={isActive}
              disabled={isEditingSelf}
              onChange={setIsActive}
              label="เปิดใช้งานบัญชีนี้"
            />
            <span className="text-xs text-slate-300">เปิดใช้งานบัญชี</span>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className={cn(
              'px-5 py-2.5 rounded-full bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer',
              PRESS_FEEDBACK,
              FOCUS_RING
            )}
          >
            {submitting
              ? 'กำลังบันทึก...'
              : editingUser
                ? 'บันทึกการเปลี่ยนแปลง'
                : 'สร้างผู้ใช้งาน'}
          </button>
        </div>
      </form>

      {/* Users List */}
      <section className="rounded-3xl bg-[#171a21]/90 border border-white/[0.08] overflow-hidden">
        <div className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-100">
            รายชื่อผู้ใช้งาน ({users.length})
          </h2>
        </div>

        {loading ? (
          <div className="p-8 text-center text-xs text-slate-400">กำลังโหลดข้อมูล...</div>
        ) : users.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-400">ยังไม่มีผู้ใช้งาน</div>
        ) : (
          <div className="divide-y divide-white/[0.06]">
            {users.map((user) => {
              const isSelf = currentUser?.id === user.id;
              return (
                <div
                  key={user.id}
                  className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                >
                  <div className="min-w-0 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-slate-100 break-all">
                        {user.username}
                      </span>
                      {isSelf && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-blue-500/20 text-blue-300 border border-blue-500/30">
                          คุณ
                        </span>
                      )}
                      {!user.is_active && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-red-500/15 text-red-300 border border-red-500/30">
                          ปิดใช้งาน
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {user.permissions.length === 0 ? (
                        <span className="text-[11px] text-slate-500">ยังไม่ได้กำหนดสิทธิ์</span>
                      ) : (
                        user.permissions.map((perm) => (
                          <span
                            key={perm}
                            className="px-2 py-0.5 rounded-full text-[11px] bg-white/[0.06] text-slate-200 border border-white/[0.08]"
                          >
                            {PERMISSION_LABELS[perm] ?? perm}
                          </span>
                        ))
                      )}
                    </div>

                    <div className="text-[11px] text-slate-500">
                      เข้าสู่ระบบล่าสุด:{' '}
                      {user.last_login_at ? formatDateTime(user.last_login_at) : 'ยังไม่เคยเข้าสู่ระบบ'}
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5 shrink-0">
                    <ToggleSwitch
                      checked={user.is_active}
                      disabled={isSelf}
                      onChange={(next) => void handleToggleActive(user, next)}
                      label={`เปิดใช้งาน ${user.username}`}
                    />
                    <button
                      type="button"
                      onClick={() => handleStartEdit(user)}
                      title={`แก้ไข ${user.username}`}
                      aria-label={`แก้ไข ${user.username}`}
                      className={cn(
                        'p-2 rounded-full text-slate-300 hover:text-white hover:bg-white/[0.08] cursor-pointer',
                        PRESS_FEEDBACK,
                        FOCUS_RING
                      )}
                    >
                      <EditIcon className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      disabled={isSelf}
                      onClick={() => void handleDelete(user)}
                      title={isSelf ? 'ไม่สามารถลบบัญชีตัวเองได้' : `ลบ ${user.username}`}
                      aria-label={`ลบ ${user.username}`}
                      className={cn(
                        'p-2 rounded-full text-slate-400 hover:text-red-400 hover:bg-red-500/10 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer',
                        PRESS_FEEDBACK,
                        FOCUS_RING
                      )}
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
    </AuroraPageShell>
  );
};
