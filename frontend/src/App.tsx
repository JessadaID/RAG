import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api/client';
import { Sidebar, type NavTab } from './components/Sidebar';
import { useModal } from './context/modalContext';
import { ChatWorkspacePage } from './pages/ChatWorkspacePage';
import { KnowledgeBasePage } from './pages/KnowledgeBasePage';
import { SettingsPage } from './pages/SettingsPage';
import { SystemHealthPage } from './pages/SystemHealthPage';
import type {
  ChatSession,
  ChatSessionDetail,
  Collection,
  ModelSettings,
} from './types';
import { buildTabRoute, useAppRoute } from './utils/appRoute';

export function App() {
  const modal = useModal();
  const { route, invalidChatToken, navigate, replace } = useAppRoute();
  const activeTab = route.tab;
  const activeSessionId = route.sessionId;

  const [collections, setCollections] = useState<Collection[]>([]);
  const [activeCollectionId, setActiveCollectionId] = useState<string>('');
  const [modelSettings, setModelSettings] = useState<ModelSettings | null>(null);
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [newChatNonce, setNewChatNonce] = useState(0);

  const activeSessionIdRef = useRef<string>(activeSessionId);
  const collectionsRef = useRef<Collection[]>([]);
  const handledInvalidTokenRef = useRef<string | null>(null);

  useEffect(() => {
    activeSessionIdRef.current = activeSessionId;
  }, [activeSessionId]);

  useEffect(() => {
    if (!invalidChatToken || handledInvalidTokenRef.current === invalidChatToken) return;
    handledInvalidTokenRef.current = invalidChatToken;
    window.history.replaceState(null, '', '/');
    void modal.info({
      title: 'ไม่พบห้องแชทนี้',
      description: 'ลิงก์ห้องแชทไม่ถูกต้อง ระบบได้พากลับมายังหน้าแชทใหม่แล้ว',
      confirmLabel: 'ตกลง',
    });
  }, [invalidChatToken, modal]);

  const refreshCollections = useCallback(async () => {
    const list = await api.listCollections();
    collectionsRef.current = list;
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
        collectionsRef.current = list;
        setCollections(list);
        if (!activeSessionIdRef.current) {
          setActiveCollectionId((prev) => {
            if (prev && list.some((c) => c.id === prev)) return prev;
            return list[0]?.id ?? '';
          });
        }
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
      })
      .catch(() => {
        if (!cancelled) setSessions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeCollectionId]);

  const handleSelectCollection = useCallback(
    (id: string) => {
      setActiveCollectionId(id);
      if (activeSessionIdRef.current) {
        activeSessionIdRef.current = '';
        navigate({ tab: 'chat', sessionId: '' });
      }
    },
    [navigate]
  );

  const handleSelectTab = useCallback(
    (tab: NavTab) => {
      if (tab === 'chat') {
        activeSessionIdRef.current = '';
        setNewChatNonce((n) => n + 1);
      }
      navigate(buildTabRoute(tab));
    },
    [navigate]
  );

  const handleSelectSession = useCallback(
    (sessionId: string) => {
      activeSessionIdRef.current = sessionId;
      navigate({ tab: 'chat', sessionId });
    },
    [navigate]
  );

  const handleSessionCreated = useCallback(
    (created: ChatSession) => {
      activeSessionIdRef.current = created.id;
      setSessions((prev) => [created, ...prev.filter((s) => s.id !== created.id)]);
      navigate({ tab: 'chat', sessionId: created.id });
    },
    [navigate]
  );

  const handleSessionLoaded = useCallback((detail: ChatSessionDetail) => {
    setActiveCollectionId((prev) =>
      prev === detail.collection_id ? prev : detail.collection_id
    );
  }, []);

  const handleSessionNotFound = useCallback(
    (missingSessionId: string) => {
      if (activeSessionIdRef.current !== missingSessionId) return;
      activeSessionIdRef.current = '';
      replace({ tab: 'chat', sessionId: '' });
      setActiveCollectionId((prev) => prev || collectionsRef.current[0]?.id || '');
      void modal.info({
        title: 'ไม่พบห้องแชทนี้',
        description:
          'ห้องแชทตามลิงก์นี้อาจถูกลบไปแล้ว ระบบได้พากลับมายังหน้าแชทใหม่แล้ว',
        confirmLabel: 'ตกลง',
      });
    },
    [modal, replace]
  );

  const handleDeleteSession = useCallback(
    async (sessionId: string) => {
      try {
        await api.deleteSession(sessionId);
        setSessions((prev) => prev.filter((s) => s.id !== sessionId));
        if (activeSessionIdRef.current === sessionId) {
          activeSessionIdRef.current = '';
          replace({ tab: 'chat', sessionId: '' });
        }
      } catch (err) {
        void modal.info({
          title: 'ไม่สามารถลบแชทได้',
          description:
            (err as Error).message || 'เกิดข้อผิดพลาดระหว่างลบประวัติแชท',
          confirmLabel: 'ตกลง',
        });
      }
    },
    [modal, replace]
  );

  const displayedSessions = activeCollectionId ? sessions : [];

  return (
    <div className="h-screen w-screen flex bg-[#0f0f0f] text-slate-100 overflow-hidden">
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
            onSessionLoaded={handleSessionLoaded}
            onSessionNotFound={handleSessionNotFound}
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
