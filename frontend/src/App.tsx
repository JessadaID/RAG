import { useCallback, useEffect, useState } from 'react';
import { api } from './api/client';
import { Sidebar, type NavTab } from './components/Sidebar';
import { useModal } from './context/modalContext';
import { ChatWorkspacePage } from './pages/ChatWorkspacePage';
import { KnowledgeBasePage } from './pages/KnowledgeBasePage';
import { SettingsPage } from './pages/SettingsPage';
import { SystemHealthPage } from './pages/SystemHealthPage';
import type { ChatSession, Collection, ModelSettings } from './types';

export function App() {
  const modal = useModal();
  const [activeTab, setActiveTab] = useState<NavTab>('chat');
  const [collections, setCollections] = useState<Collection[]>([]);
  const [activeCollectionId, setActiveCollectionId] = useState<string>('');
  const [modelSettings, setModelSettings] = useState<ModelSettings | null>(null);
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  const [newChatNonce, setNewChatNonce] = useState(0);

  const refreshCollections = useCallback(async () => {
    const list = await api.listCollections();
    setCollections(list);
    setActiveCollectionId((prev) => {
      if (prev && list.some((c) => c.id === prev)) return prev;
      return list[0]?.id ?? '';
    });
  }, []);

  const refreshSessions = useCallback(async () => {
    if (!activeCollectionId) return;
    try {
      const list = await api.listSessions(activeCollectionId);
      setSessions(list);
    } catch {
      // ignore transient refresh failure
    }
  }, [activeCollectionId]);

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
      .catch(() => { });
    api
      .getModelSettings()
      .then((s) => {
        if (!cancelled) setModelSettings(s);
      })
      .catch(() => { });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!activeCollectionId) return;
    let cancelled = false;
    api
      .listSessions(activeCollectionId)
      .then((list) => {
        if (cancelled) return;
        setSessions(list);
        setActiveSessionId((prev) =>
          prev && list.some((s) => s.id === prev) ? prev : ''
        );
      })
      .catch(() => {
        if (!cancelled) setSessions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeCollectionId]);

  const handleSelectCollection = useCallback((id: string) => {
    setActiveCollectionId(id);
    setActiveSessionId('');
  }, []);

  const handleSelectTab = useCallback((tab: NavTab) => {
    setActiveTab(tab);
    if (tab === 'chat') {
      setActiveSessionId('');
      setNewChatNonce((n) => n + 1);
    }
  }, []);

  const handleSelectSession = useCallback((sessionId: string) => {
    setActiveSessionId(sessionId);
    setActiveTab('chat');
  }, []);

  const handleSessionCreated = useCallback((created: ChatSession) => {
    setSessions((prev) => [created, ...prev.filter((s) => s.id !== created.id)]);
    setActiveSessionId(created.id);
  }, []);

  const handleDeleteSession = useCallback(async (sessionId: string) => {
    try {
      await api.deleteSession(sessionId);
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      setActiveSessionId((prev) => (prev === sessionId ? '' : prev));
    } catch (err) {
      void modal.info({
        title: 'ไม่สามารถลบแชทได้',
        description:
          (err as Error).message || 'เกิดข้อผิดพลาดระหว่างลบประวัติแชท',
        confirmLabel: 'ตกลง',
      });
    }
  }, [modal]);

  const displayedSessions = activeCollectionId ? sessions : [];

  return (
    <div className="h-screen w-screen flex bg-[#0b0f19] text-slate-100 overflow-hidden">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        sessions={displayedSessions}
        activeSessionId={activeSessionId}
        onSelectSession={handleSelectSession}
        onDeleteSession={handleDeleteSession}
      />

      <main className="flex-1 min-w-0 h-full overflow-hidden">
        {activeTab === 'chat' && (
          <ChatWorkspacePage
            collections={collections}
            activeCollectionId={activeCollectionId}
            onSelectCollection={handleSelectCollection}
            onManageCollections={() => handleSelectTab('kb')}
            sessions={displayedSessions}
            activeSessionId={activeSessionId}
            newChatNonce={newChatNonce}
            onSessionCreated={handleSessionCreated}
            onRefreshSessions={refreshSessions}
          />
        )}
        {activeTab === 'kb' && (
          <KnowledgeBasePage
            collections={collections}
            activeCollectionId={activeCollectionId}
            onSelectCollection={handleSelectCollection}
            onRefreshCollections={refreshCollections}
          />
        )}
        {activeTab === 'settings' && (
          <SettingsPage
            collections={collections}
            activeCollectionId={activeCollectionId}
            onSelectCollection={handleSelectCollection}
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
