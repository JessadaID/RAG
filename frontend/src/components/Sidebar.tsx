import React from 'react';
import { ActivityIcon, ChatIcon, DatabaseIcon, SettingsIcon } from './Icons';

export type NavTab = 'chat' | 'kb' | 'settings' | 'health';

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
}

const NAV_ITEMS: { id: NavTab; label: string; icon: React.FC<{ className?: string }> }[] = [
  { id: 'chat', label: 'Chat Workspace', icon: ChatIcon },
  { id: 'kb', label: 'Knowledge Base', icon: DatabaseIcon },
  { id: 'settings', label: 'Settings', icon: SettingsIcon },
  { id: 'health', label: 'System Health', icon: ActivityIcon },
];

export const Sidebar: React.FC<SidebarProps> = ({ activeTab, onSelectTab }) => {
  return (
    <aside className="w-60 shrink-0 bg-[#111827] border-r border-[#1f2937] flex flex-col">
      <div className="h-14 px-4 flex items-center gap-2.5 border-b border-[#1f2937]">
        <div className="w-7 h-7 rounded bg-[#2563eb] flex items-center justify-center text-white text-xs font-bold">
          RG
        </div>
        <div>
          <div className="text-sm font-semibold text-slate-100 leading-tight">Thai RAG v2</div>
          <div className="text-[11px] text-slate-400">OpenThai 2.1 + pgvector</div>
        </div>
      </div>

      <nav className="p-2.5 space-y-1 flex-1">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded text-sm font-medium transition-colors ${
                active
                  ? 'bg-[#1e293b] text-white border border-[#334155]'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-[#161f30] border border-transparent'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="p-3 border-t border-[#1f2937] text-[11px] text-slate-500">
        <div>BGE-M3 (1024d) + Groq</div>
        <div>Hybrid RRF + Redis Cache</div>
      </div>
    </aside>
  );
};
