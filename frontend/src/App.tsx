import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, setAdminApiKey } from './api/client';
import { MenuIcon } from './components/Icons';
import { Sidebar, type NavTab } from './components/Sidebar';
import { AlertBanner } from './components/ui/AlertBanner';
import { useModal } from './context/modalContext';
import { FOCUS_RING, cn } from './utils/ui';
import { ApiKeysPage } from './pages/ApiKeysPage';
import { ChatWorkspacePage } from './pages/ChatWorkspacePage';
import { DashboardPage } from './pages/DashboardPage';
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
  const [adminAuthRequired, setAdminAuthRequired] = useState(false);
  const [adminKeyInput, setAdminKeyInput] = useState('');
  const [adminAuthError, setAdminAuthError] = useState<string | null>(null);
  const [bootstrapNonce, setBootstrapNonce] = useState(0);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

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

  const refreshModelSettings = useCallback(async () => {
    try {
      const s = await api.getModelSettings();
      setModelSettings(s);
    } catch {
      // ignore transient refresh failure
    }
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
        setAdminAuthRequired(false);
        setAdminAuthError(null);
        collectionsRef.current = list;
        setCollections(list);
        if (!activeSessionIdRef.current) {
          setActiveCollectionId((prev) => {
            if (prev && list.some((c) => c.id === prev)) return prev;
            return list[0]?.id ?? '';
          });
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          setAdminAuthRequired(true);
          setAdminAuthError(bootstrapNonce > 0 ? 'Admin API Key ไม่ถูกต้อง' : null);
        }
      });
    api
      .getModelSettings()
      .then((s) => {
        if (!cancelled) setModelSettings(s);
      })
      .catch(() => { });
    return () => {
      cancelled = true;
    };
  }, [bootstrapNonce]);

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

  if (adminAuthRequired) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-[#0f0f0f] text-slate-100 p-6">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setAdminApiKey(adminKeyInput);
            setBootstrapNonce((n) => n + 1);
          }}
          className="w-full max-w-sm rounded-3xl bg-[#171a21] border border-white/[0.10] p-6 space-y-4"
        >
          <div>
            <h1 className="text-lg font-semibold text-balance">ยืนยันสิทธิ์ผู้ดูแลระบบ</h1>
            <p className="text-xs text-slate-400 mt-1">
              กรุณากรอก ADMIN_API_KEY เพื่อเข้าใช้งานหน้าจัดการระบบ
            </p>
          </div>
          <div>
            <label htmlFor="admin-api-key" className="block text-xs font-medium text-slate-300 mb-1.5">
              Admin API Key
            </label>
            <input
              id="admin-api-key"
              name="admin_api_key"
              type="password"
              autoComplete="current-password"
              spellCheck={false}
              value={adminKeyInput}
              onChange={(e) => setAdminKeyInput(e.target.value)}
              placeholder="ADMIN_API_KEY"
              className="aurora-input w-full rounded-2xl px-3.5 py-2.5 text-xs"
            />
          </div>
          {adminAuthError && (
            <AlertBanner variant="error">{adminAuthError}</AlertBanner>
          )}
          <button
            type="submit"
            className={cn(
              'w-full py-2.5 rounded-full bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium transition-colors cursor-pointer',
              FOCUS_RING
            )}
          >
            เข้าสู่ระบบ
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="h-screen w-screen flex bg-[#0f0f0f] text-slate-100 overflow-hidden">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:px-4 focus:py-2 focus:rounded-full focus:bg-emerald-600 focus:text-white focus:text-xs focus:font-medium focus:shadow-lg"
      >
        ข้ามไปยังเนื้อหาหลัก
      </a>

      <Sidebar
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        sessions={displayedSessions}
        activeSessionId={activeSessionId}
        onSelectSession={handleSelectSession}
        onDeleteSession={handleDeleteSession}
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
      />

      <div className="flex-1 min-w-0 h-full flex flex-col overflow-hidden">
        <div className="lg:hidden h-12 shrink-0 px-3 bg-[#171717] border-b border-white/[0.08] flex items-center gap-2">
          <button
            type="button"
            onClick={() => setMobileSidebarOpen(true)}
            aria-label="เปิดเมนูนำทาง"
            aria-expanded={mobileSidebarOpen}
            className={cn(
              'p-2 rounded-full text-slate-200 hover:bg-white/[0.08] transition-colors cursor-pointer',
              FOCUS_RING
            )}
          >
            <MenuIcon className="w-5 h-5" />
          </button>
          <span className="text-xs font-semibold text-slate-100 truncate">
            Thai RAG Workspace
          </span>
        </div>

        <main id="main-content" tabIndex={-1} className="flex-1 min-w-0 min-h-0 overflow-hidden focus:outline-none">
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
          {activeTab === 'dashboard' && <DashboardPage />}
          {activeTab === 'api-keys' && <ApiKeysPage collections={collections} />}
          {activeTab === 'settings' && (
            <SettingsPage
              collections={collections}
              activeCollectionId={activeCollectionId}
              onSelectCollection={handleSelectCollection}
              modelSettings={modelSettings}
              onRefreshCollections={refreshCollections}
              onRefreshModelSettings={refreshModelSettings}
            />
          )}
          {activeTab === 'health' && <SystemHealthPage />}
        </main>
      </div>
    </div>
  );
}

export default App;
