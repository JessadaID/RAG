import { useCallback, useEffect, useState } from 'react';
import { api } from './api/client';
import { Sidebar, type NavTab } from './components/Sidebar';
import { ChatWorkspacePage } from './pages/ChatWorkspacePage';
import { KnowledgeBasePage } from './pages/KnowledgeBasePage';
import { SettingsPage } from './pages/SettingsPage';
import { SystemHealthPage } from './pages/SystemHealthPage';
import type { Collection, ModelSettings } from './types';

export function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('chat');
  const [collections, setCollections] = useState<Collection[]>([]);
  const [activeCollectionId, setActiveCollectionId] = useState<string>('');
  const [modelSettings, setModelSettings] = useState<ModelSettings | null>(null);

  const refreshCollections = useCallback(async () => {
    const list = await api.listCollections();
    setCollections(list);
    setActiveCollectionId((prev) => {
      if (prev && list.some((c) => c.id === prev)) return prev;
      return list[0]?.id ?? '';
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .listCollections()
      .then((list) => {
        if (cancelled) return;
        setCollections(list);
        setActiveCollectionId((prev) => {
          if (prev && list.some((c) => c.id === prev)) return prev;
          return list[0]?.id ?? '';
        });
      })
      .catch(() => {});
    api
      .getModelSettings()
      .then((s) => {
        if (!cancelled) setModelSettings(s);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="h-screen w-screen flex bg-[#0b0f19] text-slate-100 overflow-hidden">
      <Sidebar activeTab={activeTab} onSelectTab={setActiveTab} />

      <main className="flex-1 min-w-0 h-full overflow-hidden">
        {activeTab === 'chat' && (
          <ChatWorkspacePage
            collections={collections}
            activeCollectionId={activeCollectionId}
            onSelectCollection={setActiveCollectionId}
            modelSettings={modelSettings}
          />
        )}
        {activeTab === 'kb' && (
          <KnowledgeBasePage
            collections={collections}
            activeCollectionId={activeCollectionId}
            onSelectCollection={setActiveCollectionId}
            onRefreshCollections={refreshCollections}
          />
        )}
        {activeTab === 'settings' && (
          <SettingsPage
            collections={collections}
            activeCollectionId={activeCollectionId}
            onSelectCollection={setActiveCollectionId}
            modelSettings={modelSettings}
            onRefreshCollections={refreshCollections}
          />
        )}
        {activeTab === 'health' && <SystemHealthPage />}
      </main>
    </div>
  );
}

export default App;
