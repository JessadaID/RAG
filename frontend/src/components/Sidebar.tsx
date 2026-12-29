import React, { useEffect, useMemo } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { useModal } from '../context/modalContext';
import type { ChatSession } from '../types';
import { buildPath, buildTabRoute } from '../utils/appRoute';
import { groupSessionsByDate } from '../utils/sessionGrouping';
import { FOCUS_RING, PRESS_FEEDBACK, cn } from '../utils/ui';
import {
  ActivityIcon,
  ChartBarIcon,
  CloseIcon,
  CreateIcon,
  FolderIcon,
  KeyIcon,
  LockIcon,
  LogoutIcon,
  SettingsIcon,
  TrashIcon,
  UsersIcon,
} from './Icons';
import logo from '../assets/logo.svg';

const isModifiedClick = (e: React.MouseEvent): boolean =>
  e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0;

export type NavTab =
  | 'chat'
  | 'kb'
  | 'dashboard'
  | 'api-keys'
  | 'settings'
  | 'health'
  | 'users';

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  sessions: ChatSession[];
  activeSessionId: string;
  onSelectSession: (sessionId: string) => void;
  onDeleteSession: (sessionId: string) => void;
  allowedTabs?: NavTab[];
  currentUsername?: string | null;
  canChangePassword?: boolean;
  onOpenChangePassword?: () => void;
  onLogout?: () => void;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
}

const NAV_ITEMS: ReadonlyArray<{
  id: NavTab;
  label: string;
  icon: React.FC<{ className?: string }>;
}> = [
    { id: 'chat', label: 'แชทใหม่', icon: CreateIcon },
    { id: 'kb', label: 'ฐานความรู้', icon: FolderIcon },
    { id: 'dashboard', label: 'แดชบอร์ด', icon: ChartBarIcon },
    { id: 'api-keys', label: 'API Tokens', icon: KeyIcon },
    { id: 'settings', label: 'ตั้งค่า', icon: SettingsIcon },
    { id: 'health', label: 'สถานะระบบ', icon: ActivityIcon },
    { id: 'users', label: 'ผู้ใช้งาน', icon: UsersIcon },
  ];

interface SessionRowProps {
  session: ChatSession;
  active: boolean;
  onSelect: (sessionId: string) => void;
  onDelete: (sessionId: string) => void;
}

const SessionRow: React.FC<SessionRowProps> = ({
  session,
  active,
  onSelect,
  onDelete,
}) => {
  const modal = useModal();

  const handleDeleteClick = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const confirmed = await modal.delete({
      title: 'ลบประวัติแชท',
      description: `ต้องการลบแชท "${session.title}" ใช่หรือไม่?\nการดำเนินการนี้ไม่สามารถย้อนกลับได้`,
      confirmLabel: 'ลบแชท',
      cancelLabel: 'ยกเลิก',
    });
    if (!confirmed) return;
    onDelete(session.id);
  };

  return (
    <div
      className={cn(
        'session-row-cv text-slate-50 group flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-full text-xs transition-colors',
        active ? 'bg-[#171717]' : 'border-transparent hover:bg-[#272727]'
      )}
    >
      <a
        href={buildPath({ tab: 'chat', sessionId: session.id })}
        onClick={(e) => {
          if (isModifiedClick(e)) return;
          e.preventDefault();
          onSelect(session.id);
        }}
        aria-current={active ? 'page' : undefined}
        className={cn(
          'flex items-center gap-2 min-w-0 flex-1 text-inherit no-underline cursor-pointer rounded-full',
          FOCUS_RING
        )}
      >
        <span className="truncate">{session.title}</span>
      </a>
      <button
        type="button"
        onClick={handleDeleteClick}
        className={cn(
          'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 p-1 rounded-full text-slate-400 hover:text-red-400 transition-opacity shrink-0 cursor-pointer',
          FOCUS_RING
        )}
        title="ลบแชท"
        aria-label={`ลบแชท ${session.title}`}
      >
        <TrashIcon className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  onSelectTab,
  sessions,
  activeSessionId,
  onSelectSession,
  onDeleteSession,
  allowedTabs,
  currentUsername,
  canChangePassword = false,
  onOpenChangePassword,
  onLogout,
  mobileOpen = false,
  onCloseMobile,
}) => {
  const visibleNavItems = useMemo(
    () =>
      allowedTabs
        ? NAV_ITEMS.filter((item) => allowedTabs.includes(item.id))
        : NAV_ITEMS.filter((item) => item.id !== 'users'),
    [allowedTabs]
  );
  const showChatHistory = !allowedTabs || allowedTabs.includes('chat');
  const groupedSessions = useMemo(
    () => groupSessionsByDate(sessions),
    [sessions]
  );

  useEffect(() => {
    if (!mobileOpen || !onCloseMobile) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseMobile();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mobileOpen, onCloseMobile]);

  return (
    <>
      <AnimatePresence>
        {mobileOpen && (
          <motion.div
            key="sidebar-scrim"
            aria-hidden="true"
            onClick={onCloseMobile}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="fixed inset-0 z-30 bg-black/60 backdrop-blur-[2px] lg:hidden"
          />
        )}
      </AnimatePresence>
      <aside
        aria-label="แถบนำทางด้านข้าง"
        className={cn(
          'w-72 shrink-0 bg-[#1f1f1f] flex flex-col h-full overscroll-contain transition-transform duration-200 motion-reduce:transition-none',
          'fixed inset-y-0 left-0 z-40 lg:static lg:z-auto lg:translate-x-0',
          mobileOpen ? 'translate-x-0 shadow-2xl' : '-translate-x-full pointer-events-none lg:pointer-events-auto'
        )}
      >
        {/* App Title */}
        <div className="h-14 px-4 flex items-center justify-between gap-2 shrink-0">
          <img
            src={logo}
            alt=""
            aria-hidden="true"
            width={40}
            height={32}
            className="h-8 w-10 shrink-0 object-contain brightness-0 invert"
          />
          {onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="ปิดเมนูนำทาง"
              className={cn(
                'lg:hidden p-1.5 rounded-full text-slate-400 hover:text-slate-100 hover:bg-white/[0.08] transition-colors cursor-pointer',
                FOCUS_RING
              )}
            >
              <CloseIcon className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Unified Primary Navigation */}
        <nav className="p-3 space-y-1.5 border-b border-white/[0.08]" aria-label="เมนูหลัก">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            const active =
              item.id === 'chat'
                ? activeTab === 'chat' && !activeSessionId
                : activeTab === item.id;
            return (
              <a
                key={item.id}
                href={buildPath(buildTabRoute(item.id))}
                onClick={(e) => {
                  if (isModifiedClick(e)) return;
                  e.preventDefault();
                  onSelectTab(item.id);
                  onCloseMobile?.();
                }}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'w-full flex items-center justify-start gap-1.5 px-3 py-2 rounded-full text-xs font-medium text-slate-50 no-underline',
                  active ? 'bg-[#171717]' : 'hover:bg-[#272727]',
                  PRESS_FEEDBACK,
                  FOCUS_RING
                )}
              >
                <Icon className="w-4.5 h-4.5 shrink-0" />
                <span className="text-slate-50">{item.label}</span>
              </a>
            );
          })}
        </nav>

        {/* Date-Grouped Chat History */}
        {showChatHistory ? (
          <div className="flex-1 overflow-y-auto overscroll-contain px-2.5 py-2.5 space-y-4">
            {sessions.length === 0 ? (
              <div className="text-xs text-slate-500 px-2 py-6 text-center">
                ยังไม่มีประวัติแชท
              </div>
            ) : (
              groupedSessions.map((group) => (
                <section key={group.key} aria-label={group.label}>
                  <div className="px-2 mb-1 text-[11px] font-medium text-slate-50">
                    {group.label}
                  </div>
                  <div className="space-y-0.5">
                    {group.sessions.map((session) => (
                      <SessionRow
                        key={session.id}
                        session={session}
                        active={activeTab === 'chat' && session.id === activeSessionId}
                        onSelect={(id) => {
                          onSelectSession(id);
                          onCloseMobile?.();
                        }}
                        onDelete={onDeleteSession}
                      />
                    ))}
                  </div>
                </section>
              ))
            )}
          </div>
        ) : (
          <div className="flex-1" />
        )}

        {currentUsername && (
          <div className="shrink-0 px-3 py-2.5 border-t border-white/[0.08] flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-200 truncate" title={currentUsername}>
              {currentUsername}
            </span>
            <div className="flex items-center gap-1 shrink-0">
              {canChangePassword && onOpenChangePassword && (
                <button
                  type="button"
                  onClick={() => {
                    onCloseMobile?.();
                    onOpenChangePassword();
                  }}
                  title="เปลี่ยนรหัสผ่าน"
                  aria-label="เปลี่ยนรหัสผ่าน"
                  className={cn(
                    'p-1.5 rounded-full text-slate-400 hover:text-slate-100 hover:bg-white/[0.08] cursor-pointer',
                    PRESS_FEEDBACK,
                    FOCUS_RING
                  )}
                >
                  <LockIcon className="w-4 h-4" />
                </button>
              )}
              {onLogout && (
                <button
                  type="button"
                  onClick={onLogout}
                  title="ออกจากระบบ"
                  aria-label="ออกจากระบบ"
                  className={cn(
                    'p-1.5 rounded-full text-slate-400 hover:text-red-400 hover:bg-red-500/10 cursor-pointer',
                    PRESS_FEEDBACK,
                    FOCUS_RING
                  )}
                >
                  <LogoutIcon className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        )}
      </aside>
    </>
  );
};
