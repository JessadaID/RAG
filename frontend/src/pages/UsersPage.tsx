import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { api } from '../api/client';
import { AuroraPageShell } from '../components/AuroraPageShell';
import { CloseIcon, EditIcon, PlusIcon, TrashIcon } from '../components/Icons';
import { ToggleSwitch } from '../components/ToggleSwitch';
import { AlertBanner } from '../components/ui/AlertBanner';
import { useModal } from '../context/modalContext';
import type { CurrentUser, PermissionKey, UserItem } from '../types';
import {
  APPLE_SPRING_POPOVER,
  FOCUS_RING,
  PRESS_FEEDBACK,
  cn,
  formatDateTime,
} from '../utils/ui';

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
    description: 'ดูรายงานและ Export CSV',
  },
  {
    key: 'chat:use',
    label: 'แชททดสอบ',
    description: 'ทดสอบถาม-ตอบและดูไฟล์อ้างอิง',
  },
  {
    key: 'kb:manage',
    label: 'ฐานความรู้',
    description: 'อัปโหลด PDF, แก้ OCR และ Re-index',
  },
  {
    key: 'api_keys:manage',
    label: 'API Tokens',
    description: 'ออกและเพิกถอน Token ภายนอก',
  },
  {
    key: 'settings:manage',
    label: 'ตั้งค่าระบบ',
    description: 'แก้ค่าชุดข้อมูลและ Runtime',
  },
  {
    key: 'health:view',
    label: 'สถานะระบบ',
    description: 'ดูสถานะบริการทั้งหมด',
  },
  {
    key: 'users:manage',
    label: 'ผู้ใช้งาน',
    description: 'จัดการบัญชีและกำหนดสิทธิ์',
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

  const [modalOpen, setModalOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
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

  useEffect(() => {
    if (!modalOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setModalOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [modalOpen]);

  const openCreateModal = () => {
    setEditingUser(null);
    setUsername('');
    setPassword('');
    setIsActive(true);
    setSelectedPermissions(['dashboard:view', 'health:view']);
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (user: UserItem) => {
    setEditingUser(user);
    setUsername(user.username);
    setPassword('');
    setIsActive(user.is_active);
    setSelectedPermissions([...user.permissions]);
    setFormError(null);
    setModalOpen(true);
  };

  const togglePermission = (key: PermissionKey) => {
    setSelectedPermissions((prev) =>
      prev.includes(key) ? prev.filter((p) => p !== key) : [...prev, key]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setError(null);
    setSuccess(null);

    if (!editingUser) {
      const cleanUsername = username.trim().toLowerCase();
      if (!cleanUsername) {
        setFormError('กรุณากรอกชื่อผู้ใช้');
        return;
      }
      if (password.length < MIN_PASSWORD_LENGTH) {
        setFormError(`รหัสผ่านต้องมีอย่างน้อย ${MIN_PASSWORD_LENGTH} ตัวอักษร`);
        return;
      }
    } else if (password && password.length < MIN_PASSWORD_LENGTH) {
      setFormError(`รหัสผ่านใหม่ต้องมีอย่างน้อย ${MIN_PASSWORD_LENGTH} ตัวอักษร`);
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
      setModalOpen(false);
      await loadUsers();
    } catch (err) {
      setFormError((err as Error).message);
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
      setUsers((prev) => prev.filter((u) => u.id !== user.id));
      setSuccess(`ลบบัญชี "${user.username}" เรียบร้อยแล้ว`);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const isEditingSelf = Boolean(editingUser && currentUser?.id === editingUser.id);

  return (
    <>
      <AuroraPageShell maxWidthClass="max-w-5xl">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-100 drop-shadow-[0_2px_16px_rgba(16,185,129,0.14)]">
              ผู้ใช้งานและสิทธิ์
            </h1>
            <p className="text-xs text-slate-400 mt-1">
              กำหนดสิทธิ์การเข้าถึงแต่ละหน้าสำหรับผู้ดูแลระบบ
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
            <span>เพิ่มผู้ใช้งาน</span>
          </button>
        </header>

        {error && <AlertBanner variant="error">{error}</AlertBanner>}
        {success && <AlertBanner variant="success">{success}</AlertBanner>}

        {/* Users List First */}
        <section className="aurora-glass-card rounded-[22px] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-white/[0.08] flex items-center justify-between">
            <h2 className="text-xs font-semibold text-slate-300 uppercase tracking-wider">
              รายชื่อผู้ใช้งาน
            </h2>
            <span className="text-xs text-slate-400 tabular-nums">{users.length} บัญชี</span>
          </div>

          {loading ? (
            <div className="p-10 text-center text-xs text-slate-400">กำลังโหลดข้อมูล...</div>
          ) : users.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-400">
              ยังไม่มีผู้ใช้งาน — กด &ldquo;เพิ่มผู้ใช้งาน&rdquo; ด้านบนเพื่อเริ่มต้น
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="text-[11px] text-slate-400 border-b border-white/[0.06]">
                  <tr>
                    <th className="px-5 py-2.5 font-medium">ชื่อผู้ใช้</th>
                    <th className="px-4 py-2.5 font-medium">สิทธิ์การเข้าถึง</th>
                    <th className="px-4 py-2.5 font-medium whitespace-nowrap">เข้าสู่ระบบล่าสุด</th>
                    <th className="px-4 py-2.5 font-medium">สถานะ</th>
                    <th className="px-5 py-2.5 font-medium text-right">จัดการ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {users.map((user) => {
                    const isSelf = currentUser?.id === user.id;
                    const isSuperAdmin = user.permissions.length === PERMISSION_OPTIONS.length;
                    const allPermLabels = user.permissions
                      .map((p) => PERMISSION_LABELS[p] ?? p)
                      .join(', ');
                    const visiblePerms = user.permissions.slice(0, 3);
                    const overflowCount = Math.max(0, user.permissions.length - visiblePerms.length);

                    return (
                      <tr
                        key={user.id}
                        className="hover:bg-white/[0.03] transition-colors"
                      >
                        <td className="px-5 py-2.5 whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-slate-100">{user.username}</span>
                            {isSelf && (
                              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-blue-500/15 text-blue-300">
                                คุณ
                              </span>
                            )}
                            {!user.is_active && (
                              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-red-500/15 text-red-300">
                                ปิดใช้งาน
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="px-4 py-2.5" title={allPermLabels || undefined}>
                          {isSuperAdmin ? (
                            <span className="inline-flex px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/15 text-emerald-300 whitespace-nowrap">
                              Super Admin (ทุกสิทธิ์)
                            </span>
                          ) : user.permissions.length === 0 ? (
                            <span className="text-slate-500">ไม่มีสิทธิ์</span>
                          ) : (
                            <div className="flex items-center gap-1 whitespace-nowrap">
                              {visiblePerms.map((perm) => (
                                <span
                                  key={perm}
                                  className="px-2 py-0.5 rounded-full text-[11px] bg-white/[0.06] text-slate-300"
                                >
                                  {PERMISSION_LABELS[perm] ?? perm}
                                </span>
                              ))}
                              {overflowCount > 0 && (
                                <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-white/[0.08] text-slate-400 tabular-nums">
                                  +{overflowCount}
                                </span>
                              )}
                            </div>
                          )}
                        </td>

                        <td className="px-4 py-2.5 text-slate-400 tabular-nums whitespace-nowrap">
                          {user.last_login_at ? formatDateTime(user.last_login_at) : '-'}
                        </td>

                        <td className="px-4 py-2.5">
                          <ToggleSwitch
                            variant="inline"
                            checked={user.is_active}
                            disabled={isSelf}
                            onChange={(next) => void handleToggleActive(user, next)}
                            label={`เปิดใช้งาน ${user.username}`}
                          />
                        </td>

                        <td className="px-5 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => openEditModal(user)}
                              title={`แก้ไข ${user.username}`}
                              aria-label={`แก้ไข ${user.username}`}
                              className={cn(
                                'p-1.5 rounded-full text-slate-300 hover:text-white hover:bg-white/[0.08] cursor-pointer',
                                PRESS_FEEDBACK,
                                FOCUS_RING
                              )}
                            >
                              <EditIcon className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={isSelf}
                              onClick={() => void handleDelete(user)}
                              title={isSelf ? 'ไม่สามารถลบบัญชีตัวเองได้' : `ลบ ${user.username}`}
                              aria-label={`ลบ ${user.username}`}
                              className={cn(
                                'p-1.5 rounded-full text-slate-400 hover:text-red-400 hover:bg-red-500/10 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer',
                                PRESS_FEEDBACK,
                                FOCUS_RING
                              )}
                            >
                              <TrashIcon className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </AuroraPageShell>

      {/* Create / Edit Modal */}
      {createPortal(
        <AnimatePresence>
          {modalOpen && (
            <motion.div
              key="user-modal-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) setModalOpen(false);
              }}
              className="fixed inset-0 z-50 bg-black/65 backdrop-blur-[3px] flex items-center justify-center p-4 overflow-y-auto"
              role="dialog"
              aria-modal="true"
              aria-labelledby="user-modal-title"
            >
              <motion.form
                key="user-modal-dialog"
                onSubmit={handleSubmit}
                initial={{ opacity: 0, scale: 0.95, y: 10, filter: 'blur(4px)' }}
                animate={{ opacity: 1, scale: 1, y: 0, filter: 'blur(0px)' }}
                exit={{ opacity: 0, scale: 0.96, y: 8, filter: 'blur(4px)' }}
                transition={APPLE_SPRING_POPOVER}
                className="w-full max-w-xl rounded-[24px] bg-[#171a21]/92 backdrop-blur-xl border border-white/[0.12] p-6 space-y-5 shadow-[0_24px_64px_rgba(0,0,0,0.75),inset_0_1px_0_rgba(255,255,255,0.10)]"
              >
                <div className="flex items-center justify-between gap-3">
                  <h2 id="user-modal-title" className="text-base font-semibold text-slate-100">
                    {editingUser ? `แก้ไขผู้ใช้: ${editingUser.username}` : 'เพิ่มผู้ใช้งานใหม่'}
                  </h2>
                  <button
                    type="button"
                    onClick={() => setModalOpen(false)}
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
                    <label
                      htmlFor="user-username"
                      className="block text-xs font-medium text-slate-300 mb-1.5"
                    >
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
                      className="aurora-input w-full rounded-xl px-3.5 py-2 text-xs disabled:opacity-50"
                      required={!editingUser}
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="user-password"
                      className="block text-xs font-medium text-slate-300 mb-1.5"
                    >
                      {editingUser ? 'รีเซ็ตรหัสผ่าน (ไม่บังคับ)' : 'รหัสผ่าน'}
                    </label>
                    <input
                      id="user-password"
                      type="password"
                      autoComplete="new-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={`อย่างน้อย ${MIN_PASSWORD_LENGTH} ตัวอักษร`}
                      className="aurora-input w-full rounded-xl px-3.5 py-2 text-xs"
                      required={!editingUser}
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="text-[11px] font-medium text-slate-400">ชุดสิทธิ์ด่วน</div>
                  <div className="flex flex-wrap gap-1.5">
                    {PERMISSION_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => setSelectedPermissions([...preset.permissions])}
                        className={cn(
                          'px-3 py-1 rounded-full text-[11px] font-medium bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 cursor-pointer',
                          PRESS_FEEDBACK,
                          FOCUS_RING
                        )}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                <fieldset className="space-y-2">
                  <legend className="text-[11px] font-medium text-slate-400 mb-1">
                    สิทธิ์การเข้าถึง (Checkbox)
                  </legend>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {PERMISSION_OPTIONS.map((option) => {
                      const checked = selectedPermissions.includes(option.key);
                      const lockSelfManage = isEditingSelf && option.key === 'users:manage';
                      return (
                        <label
                          key={option.key}
                          className={cn(
                            'flex items-start gap-2.5 rounded-xl px-3 py-2.5 transition-colors',
                            checked
                              ? 'bg-blue-500/12 ring-1 ring-blue-500/40'
                              : 'bg-white/[0.03] hover:bg-white/[0.06]',
                            lockSelfManage ? 'opacity-65 cursor-not-allowed' : 'cursor-pointer'
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={lockSelfManage}
                            onChange={() => togglePermission(option.key)}
                            className="mt-0.5 h-3.5 w-3.5 rounded border-white/25 bg-[#0f0f0f] text-blue-500 focus:ring-blue-500/50"
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-slate-100">{option.label}</div>
                            <div className="text-[11px] text-slate-400 truncate">
                              {option.description}
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>

                <div className="border-t border-white/[0.08] pt-1">
                  <ToggleSwitch
                    variant="row"
                    checked={isActive}
                    disabled={isEditingSelf}
                    onChange={setIsActive}
                    label="เปิดใช้งานบัญชีนี้"
                  />
                </div>

                {formError && <AlertBanner variant="error">{formError}</AlertBanner>}

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setModalOpen(false)}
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
                    disabled={submitting}
                    className={cn(
                      'px-5 py-2 rounded-full bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer',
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
              </motion.form>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body
      )}
    </>
  );
};
