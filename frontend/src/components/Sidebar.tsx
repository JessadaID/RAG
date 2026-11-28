import React, { useMemo } from 'react';
import { useModal } from '../context/modalContext';
import type { ChatSession } from '../types';
import { groupSessionsByDate } from '../utils/sessionGrouping';
import {
  ActivityIcon,
  CreateIcon,
  FolderIcon,
  SettingsIcon,
  TrashIcon,
} from './Icons';

export type NavTab = 'chat' | 'kb' | 'settings' | 'health';

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  sessions: ChatSession[];
  activeSessionId: string;
  onSelectSession: (sessionId: string) => void;
  onDeleteSession: (sessionId: string) => void;
}

const NAV_ITEMS: ReadonlyArray<{
  id: NavTab;
  label: string;
  icon: React.FC<{ className?: string }>;
}> = [
    { id: 'chat', label: 'แชทใหม่', icon: CreateIcon },
    { id: 'kb', label: 'Knowledge Base', icon: FolderIcon },
    { id: 'settings', label: 'Settings', icon: SettingsIcon },
    { id: 'health', label: 'System Health', icon: ActivityIcon },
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
      role="button"
      tabIndex={0}
      onClick={() => onSelect(session.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(session.id);
        }
      }}
      className={`text-slate-50 group flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-full text-xs cursor-pointer transition-colors ${active ? 'bg-[#171717]' : 'border-transparent hover:bg-[#272727]'
        }`}
    >
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <span className="truncate">{session.title}</span>
      </div>
      <button
        type="button"
        onClick={handleDeleteClick}
        className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 text-slate-400 hover:text-red-400 transition-opacity shrink-0 cursor-pointer"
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
}) => {
  const groupedSessions = useMemo(
    () => groupSessionsByDate(sessions),
    [sessions]
  );

  return (
    <aside className="w-72 shrink-0 bg-[#1f1f1f] flex flex-col">
      {/* App Title */}
      <div className="h-14 px-4 flex items-center">
        <div className="text-sm font-semibold text-slate-50 leading-tight">MY RAG</div>
      </div>

      {/* Unified Primary Navigation */}
      <nav className="p-3 space-y-1.5 border-b border-[#1f2937]" aria-label="เมนูหลัก">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active =
            item.id === 'chat'
              ? activeTab === 'chat' && !activeSessionId
              : activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className={`w-full flex items-center justify-start gap-1.5 px-3 py-2 rounded-full text-xs font-medium text-slate-50 transition-colors ${active ? 'bg-[#171717]' : 'hover:bg-[#272727]'
                }`}
            >
              <Icon className="w-4.5 h-4.5 shrink-0" />
              <span className="text-slate-50">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Date-Grouped Chat History */}
      <div className="flex-1 overflow-y-auto px-2.5 py-2.5 space-y-4">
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
                    onSelect={onSelectSession}
                    onDelete={onDeleteSession}
                  />
                ))}
              </div>
            </section>
          ))
        )}
      </div>
    </aside>
  );
};
