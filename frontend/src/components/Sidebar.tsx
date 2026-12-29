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

interface NavItemDef {
  id: NavTab;
  label: string;
  icon: React.FC<{ className?: string }>;
}

const WORKSPACE_ITEMS: ReadonlyArray<NavItemDef> = [
  { id: 'chat', label: 'แชทใหม่', icon: CreateIcon },
  { id: 'kb', label: 'ฐานความรู้', icon: FolderIcon },
  { id: 'dashboard', label: 'แดชบอร์ด', icon: ChartBarIcon },
];

const SYSTEM_ITEMS: ReadonlyArray<NavItemDef> = [
  { id: 'api-keys', label: 'API Tokens', icon: KeyIcon },
  { id: 'settings', label: 'ตั้งค่า', icon: SettingsIcon },
  { id: 'users', label: 'ผู้ใช้งาน', icon: UsersIcon },
  { id: 'health', label: 'สถานะระบบ', icon: ActivityIcon },
];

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
  const isAllowed = (id: NavTab) =>
    allowedTabs ? allowedTabs.includes(id) : id !== 'users';

  const visibleWorkspace = WORKSPACE_ITEMS.filter((item) => isAllowed(item.id));
  const visibleSystem = SYSTEM_ITEMS.filter((item) => isAllowed(item.id));

  // Keep config/dashboard screens calm by showing chat history only inside Chat.
  const showChatHistory =
    activeTab === 'chat' && (!allowedTabs || allowedTabs.includes('chat'));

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

  const renderNavGroup = (label: string, items: ReadonlyArray<NavItemDef>) => {
    if (items.length === 0) return null;
    return (
      <div className="space-y-1">
        <div className="px-3 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
          {label}
        </div>
        {items.map((item) => {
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
                'w-full flex items-center justify-start gap-2 px-3 py-2 rounded-full text-xs font-medium no-underline',
                active
                  ? 'bg-[#171717] text-slate-50 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]'
                  : 'text-slate-300 hover:bg-[#272727] hover:text-slate-50',
                PRESS_FEEDBACK,
                FOCUS_RING
              )}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span>{item.label}</span>
            </a>
          );
        })}
      </div>
    );
  };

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
          'w-64 shrink-0 bg-[#1f1f1f] flex flex-col h-full overscroll-contain transition-transform duration-200 motion-reduce:transition-none',
          'fixed inset-y-0 left-0 z-40 lg:static lg:z-auto lg:translate-x-0',
          mobileOpen
            ? 'translate-x-0 shadow-2xl'
            : '-translate-x-full pointer-events-none lg:pointer-events-auto'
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
                'lg:hidden p-1.5 rounded-full text-slate-400 hover:text-slate-100 hover:bg-white/[0.08] cursor-pointer',
                PRESS_FEEDBACK,
                FOCUS_RING
              )}
            >
              <CloseIcon className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Grouped Primary Navigation */}
        <nav className="px-2.5 pb-3 space-y-3" aria-label="เมนูหลัก">
          {renderNavGroup('Workspace', visibleWorkspace)}
          {renderNavGroup('System', visibleSystem)}
        </nav>

        {/* Date-Grouped Chat History (shown only in Chat workspace) */}
        {showChatHistory ? (
          <div className="flex-1 overflow-y-auto overscroll-contain px-2.5 py-2.5 space-y-4 border-t border-white/[0.08]">
            {sessions.length === 0 ? (
              <div className="text-xs text-slate-500 px-2 py-6 text-center">
                ยังไม่มีประวัติแชท
              </div>
            ) : (
              groupedSessions.map((group) => (
                <section key={group.key} aria-label={group.label}>
                  <div className="px-2 mb-1 text-[11px] font-medium text-slate-400">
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
