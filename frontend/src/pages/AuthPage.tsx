import React, { useState } from 'react';
import { api } from '../api/client';
import logo from '../assets/logo.svg';
import { AlertBanner } from '../components/ui/AlertBanner';
import type { CurrentUser } from '../types';
import { FOCUS_RING, PRESS_FEEDBACK, cn } from '../utils/ui';

interface AuthPageProps {
  needsSetup: boolean;
  onAuthenticated: (user: CurrentUser) => void;
}

const MIN_PASSWORD_LENGTH = 8;

export const AuthPage: React.FC<AuthPageProps> = ({ needsSetup, onAuthenticated }) => {
  const [username, setUsername] = useState(needsSetup ? 'admin' : '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUsername = username.trim().toLowerCase();
    if (!cleanUsername || !password) {
      setError('กรุณากรอกชื่อผู้ใช้และรหัสผ่าน');
      return;
    }
    if (needsSetup) {
      if (password.length < MIN_PASSWORD_LENGTH) {
        setError(`รหัสผ่านต้องมีอย่างน้อย ${MIN_PASSWORD_LENGTH} ตัวอักษร`);
        return;
      }
      if (password !== confirmPassword) {
        setError('รหัสผ่านและการยืนยันรหัสผ่านไม่ตรงกัน');
        return;
      }
    }

    setSubmitting(true);
    setError(null);
    try {
      const user = needsSetup
        ? await api.setupAdmin({ username: cleanUsername, password })
        : await api.login({ username: cleanUsername, password });
      onAuthenticated(user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative h-screen w-screen flex items-center justify-center bg-[#0f0f0f] text-slate-100 p-6 overflow-hidden">
      <div aria-hidden="true" className="aurora-bg-subtle pointer-events-none absolute inset-0" />
      <div
        aria-hidden="true"
        className="aurora-ribbons-subtle pointer-events-none absolute inset-0"
      />
      <div aria-hidden="true" className="aurora-grid-subtle pointer-events-none absolute inset-0" />

      <form
        onSubmit={handleSubmit}
        className="relative z-10 w-full max-w-sm rounded-3xl bg-[#171a21]/95 border border-white/[0.10] p-6 space-y-5 shadow-2xl"
      >
        <div className="flex flex-col items-center text-center gap-2">
          <img
            src={logo}
            alt=""
            aria-hidden="true"
            width={48}
            height={38}
            className="h-9 w-12 object-contain brightness-0 invert"
          />
          <div>
            <h1 className="text-lg font-semibold text-balance">
              {needsSetup ? 'ตั้งค่าผู้ดูแลระบบคนแรก' : 'เข้าสู่ระบบผู้ดูแล'}
            </h1>
            <p className="text-xs text-slate-400 mt-1">
              {needsSetup
                ? 'สร้างบัญชี Super Admin ครั้งแรกสำหรับจัดการรายงานและตั้งค่าระบบ'
                : 'กรุณาเข้าสู่ระบบด้วยชื่อผู้ใช้และรหัสผ่านของคุณ'}
            </p>
          </div>
        </div>

        <div className="space-y-3.5">
          <div>
            <label htmlFor="auth-username" className="block text-xs font-medium text-slate-300 mb-1.5">
              ชื่อผู้ใช้ (Username)
            </label>
            <input
              id="auth-username"
              name="username"
              type="text"
              autoComplete="username"
              spellCheck={false}
              autoCapitalize="none"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="admin"
              className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs"
              required
            />
          </div>

          <div>
            <label htmlFor="auth-password" className="block text-xs font-medium text-slate-300 mb-1.5">
              รหัสผ่าน (Password)
            </label>
            <input
              id="auth-password"
              name="password"
              type="password"
              autoComplete={needsSetup ? 'new-password' : 'current-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={needsSetup ? `อย่างน้อย ${MIN_PASSWORD_LENGTH} ตัวอักษร` : 'กรอกรหัสผ่าน'}
              className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs"
              required
            />
          </div>

          {needsSetup && (
            <div>
              <label
                htmlFor="auth-confirm-password"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                ยืนยันรหัสผ่าน
              </label>
              <input
                id="auth-confirm-password"
                name="confirm_password"
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="กรอกรหัสผ่านอีกครั้ง"
                className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs"
                required
              />
            </div>
          )}
        </div>

        {error && <AlertBanner variant="error">{error}</AlertBanner>}

        <button
          type="submit"
          disabled={submitting}
          className={cn(
            'w-full py-2.5 rounded-full bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer',
            PRESS_FEEDBACK,
            FOCUS_RING
          )}
        >
          {submitting
            ? 'กำลังดำเนินการ...'
            : needsSetup
              ? 'สร้างบัญชีผู้ดูแลระบบ'
              : 'เข้าสู่ระบบ'}
        </button>
      </form>
    </div>
  );
};
