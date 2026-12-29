import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ApiError, api, setAdminApiKey } from './api/client';
import { CloseIcon, MenuIcon } from './components/Icons';
import { Sidebar, type NavTab } from './components/Sidebar';
import { AlertBanner } from './components/ui/AlertBanner';
import { useModal } from './context/modalContext';
import { APPLE_SPRING_POPOVER, FOCUS_RING, PRESS_FEEDBACK, cn } from './utils/ui';
import { ApiKeysPage } from './pages/ApiKeysPage';
import { AuthPage } from './pages/AuthPage';
import { ChatWorkspacePage } from './pages/ChatWorkspacePage';
import { DashboardPage } from './pages/DashboardPage';
import { KnowledgeBasePage } from './pages/KnowledgeBasePage';
import { SettingsPage } from './pages/SettingsPage';
import { SystemHealthPage } from './pages/SystemHealthPage';
import { UsersPage } from './pages/UsersPage';
import type {
  ChatSession,
  ChatSessionDetail,
  Collection,
  CurrentUser,
  ModelSettings,
  PermissionKey,
} from './types';
import { buildTabRoute, useAppRoute } from './utils/appRoute';

const TAB_PERMISSION_MAP: ReadonlyArray<{ tab: NavTab; permission: PermissionKey }> = [
  { tab: 'dashboard', permission: 'dashboard:view' },
  { tab: 'chat', permission: 'chat:use' },
  { tab: 'kb', permission: 'kb:manage' },
  { tab: 'api-keys', permission: 'api_keys:manage' },
  { tab: 'settings', permission: 'settings:manage' },
  { tab: 'health', permission: 'health:view' },
  { tab: 'users', permission: 'users:manage' },
];

const LEGACY_TABS: NavTab[] = ['chat', 'kb', 'dashboard', 'api-keys', 'settings', 'health'];
const MIN_PASSWORD_LENGTH = 8;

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

  const [authLoading, setAuthLoading] = useState(true);
  const [authEnabled, setAuthEnabled] = useState(false);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [currentUser, setCurrentUser] = useState<CurrentUser | null>(null);

  const [adminAuthRequired, setAdminAuthRequired] = useState(false);
  const [adminKeyInput, setAdminKeyInput] = useState('');
  const [adminAuthError, setAdminAuthError] = useState<string | null>(null);
  const [bootstrapNonce, setBootstrapNonce] = useState(0);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  const [passwordModalOpen, setPasswordModalOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSuccess, setPasswordSuccess] = useState<string | null>(null);

  const activeSessionIdRef = useRef<string>(activeSessionId);
  const collectionsRef = useRef<Collection[]>([]);
  const handledInvalidTokenRef = useRef<string | null>(null);

  const allowedTabs = useMemo<NavTab[]>(() => {
    if (!authEnabled) return LEGACY_TABS;
    if (!currentUser) return [];
    const permSet = new Set(currentUser.permissions);
    return TAB_PERMISSION_MAP.filter((entry) => permSet.has(entry.permission)).map(
      (entry) => entry.tab
    );
  }, [authEnabled, currentUser]);

  const canUseChat = allowedTabs.includes('chat');
  const isReadyForData = !authLoading && (!authEnabled || Boolean(currentUser));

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

  useEffect(() => {
    if (authLoading || !authEnabled || !currentUser || allowedTabs.length === 0) return;
    if (!allowedTabs.includes(activeTab)) {
      replace(buildTabRoute(allowedTabs[0]));
    }
  }, [authLoading, authEnabled, currentUser, allowedTabs, activeTab, replace]);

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
    if (!activeCollectionId || !canUseChat) return;
    try {
      const list = await api.listSessions(activeCollectionId);
      setSessions(list);
    } catch {
      // ignore transient refresh failure
    }
  }, [activeCollectionId, canUseChat]);

  useEffect(() => {
    let cancelled = false;
    api
      .getAuthStatus()
      .then((status) => {
        if (cancelled) return;
        setAuthEnabled(status.auth_enabled);
        setNeedsSetup(status.needs_setup);
        setCurrentUser(status.auth_enabled && status.authenticated ? status.user : null);
        if (!status.auth_enabled && !status.authenticated) {
          setAdminAuthRequired(true);
          setAdminAuthError(bootstrapNonce > 0 ? 'Admin API Key ไม่ถูกต้อง' : null);
        } else {
          setAdminAuthRequired(false);
          setAdminAuthError(null);
        }
      })
      .catch(() => {
        if (cancelled) return;
        setAuthEnabled(false);
        setCurrentUser(null);
      })
      .finally(() => {
        if (!cancelled) setAuthLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bootstrapNonce]);

  useEffect(() => {
    if (!isReadyForData || adminAuthRequired) return;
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
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          if (authEnabled) {
            setCurrentUser(null);
          } else {
            setAdminAuthRequired(true);
            setAdminAuthError(bootstrapNonce > 0 ? 'Admin API Key ไม่ถูกต้อง' : null);
          }
        }
      });
    api
      .getModelSettings()
      .then((s) => {
        if (!cancelled) setModelSettings(s);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isReadyForData, adminAuthRequired, authEnabled, bootstrapNonce]);

  useEffect(() => {
    if (!isReadyForData || !activeCollectionId || !canUseChat) return;
    let cancelled = false;
    api
      .listSessions(activeCollectionId)
      .then((list) => {
        if (!cancelled) setSessions(list);
      })
      .catch(() => {
        if (!cancelled) setSessions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [isReadyForData, activeCollectionId, canUseChat]);

  const handleAuthenticated = useCallback((user: CurrentUser) => {
    setNeedsSetup(false);
    setCurrentUser(user);
    setAdminAuthRequired(false);
    setAdminAuthError(null);
  }, []);

  const handleLogout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // ignore network error while clearing client state
    }
    setCurrentUser(null);
    setCollections([]);
    collectionsRef.current = [];
    setActiveCollectionId('');
    setSessions([]);
    activeSessionIdRef.current = '';
    setPasswordModalOpen(false);
  }, []);

  const handleOpenChangePassword = useCallback(() => {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmNewPassword('');
    setPasswordError(null);
    setPasswordSuccess(null);
    setPasswordModalOpen(true);
  }, []);

  const handleChangePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError(null);
    setPasswordSuccess(null);
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setPasswordError(`รหัสผ่านใหม่ต้องมีอย่างน้อย ${MIN_PASSWORD_LENGTH} ตัวอักษร`);
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setPasswordError('รหัสผ่านใหม่และการยืนยันไม่ตรงกัน');
      return;
    }
    setPasswordSaving(true);
    try {
      await api.changePassword({
        current_password: currentPassword,
        new_password: newPassword,
      });
      setPasswordSuccess('เปลี่ยนรหัสผ่านเรียบร้อยแล้ว');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
    } catch (err) {
      setPasswordError((err as Error).message);
    } finally {
      setPasswordSaving(false);
    }
  };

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

  const displayedSessions = activeCollectionId && canUseChat ? sessions : [];

  if (authLoading) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-[#0f0f0f] text-slate-400 text-xs">
        กำลังตรวจสอบสิทธิ์การใช้งาน...
      </div>
    );
  }

  if (authEnabled && !currentUser) {
    return <AuthPage needsSetup={needsSetup} onAuthenticated={handleAuthenticated} />;
  }

  if (!authEnabled && adminAuthRequired) {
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
          {adminAuthError && <AlertBanner variant="error">{adminAuthError}</AlertBanner>}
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

  if (authEnabled && currentUser && allowedTabs.length === 0) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-[#0f0f0f] text-slate-100 p-6">
        <div className="w-full max-w-sm rounded-3xl bg-[#171a21] border border-white/[0.10] p-6 space-y-4 text-center">
          <h1 className="text-base font-semibold">บัญชีนี้ยังไม่มีสิทธิ์เข้าใช้งานหน้าใด</h1>
          <p className="text-xs text-slate-400">
            ผู้ใช้: <span className="text-slate-200 font-medium">{currentUser.username}</span>
            <br />
            กรุณาติดต่อผู้ดูแลระบบเพื่อเปิดสิทธิ์ Checkbox ที่ต้องการ
          </p>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className={cn(
              'w-full py-2.5 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-white text-xs font-medium transition-colors cursor-pointer',
              FOCUS_RING
            )}
          >
            ออกจากระบบ
          </button>
        </div>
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
        allowedTabs={allowedTabs}
        currentUsername={authEnabled ? currentUser?.username : null}
        canChangePassword={Boolean(authEnabled && currentUser?.id && !currentUser.is_virtual_admin)}
        onOpenChangePassword={handleOpenChangePassword}
        onLogout={authEnabled ? () => void handleLogout() : undefined}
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
          {activeTab === 'chat' && allowedTabs.includes('chat') && (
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
          {activeTab === 'kb' && allowedTabs.includes('kb') && (
            <KnowledgeBasePage
              collections={collections}
              activeCollectionId={activeCollectionId}
              onSelectCollection={handleSelectCollection}
              onRefreshCollections={refreshCollections}
            />
          )}
          {activeTab === 'dashboard' && allowedTabs.includes('dashboard') && <DashboardPage />}
          {activeTab === 'api-keys' && allowedTabs.includes('api-keys') && (
            <ApiKeysPage collections={collections} />
          )}
          {activeTab === 'settings' && allowedTabs.includes('settings') && (
            <SettingsPage
              collections={collections}
              activeCollectionId={activeCollectionId}
              onSelectCollection={handleSelectCollection}
              modelSettings={modelSettings}
              onRefreshCollections={refreshCollections}
              onRefreshModelSettings={refreshModelSettings}
            />
          )}
          {activeTab === 'health' && allowedTabs.includes('health') && <SystemHealthPage />}
          {activeTab === 'users' && allowedTabs.includes('users') && (
            <UsersPage currentUser={currentUser} />
          )}
        </main>
      </div>

      <AnimatePresence>
        {passwordModalOpen && (
          <motion.div
            key="cp-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setPasswordModalOpen(false);
            }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-[3px] p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="change-password-title"
          >
            <motion.form
              key="cp-dialog"
              onSubmit={handleChangePasswordSubmit}
              initial={{ opacity: 0, scale: 0.95, y: 8, filter: 'blur(4px)' }}
              animate={{ opacity: 1, scale: 1, y: 0, filter: 'blur(0px)' }}
              exit={{ opacity: 0, scale: 0.96, y: 6, filter: 'blur(4px)' }}
              transition={APPLE_SPRING_POPOVER}
              className="w-full max-w-sm rounded-3xl bg-[#171a21]/90 backdrop-blur-xl border border-white/[0.12] p-6 space-y-4 shadow-[0_24px_64px_rgba(0,0,0,0.75),inset_0_1px_0_rgba(255,255,255,0.10)]"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 id="change-password-title" className="text-sm font-semibold text-slate-100">
                  เปลี่ยนรหัสผ่าน
                </h2>
                <button
                  type="button"
                  onClick={() => setPasswordModalOpen(false)}
                  aria-label="ปิดหน้าต่างเปลี่ยนรหัสผ่าน"
                  className={cn(
                    'p-1.5 rounded-full text-slate-400 hover:text-white hover:bg-white/[0.08] cursor-pointer',
                    PRESS_FEEDBACK,
                    FOCUS_RING
                  )}
                >
                  <CloseIcon className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-3">
                <div>
                  <label htmlFor="cp-current" className="block text-xs font-medium text-slate-300 mb-1">
                    รหัสผ่านปัจจุบัน
                  </label>
                  <input
                    id="cp-current"
                    type="password"
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    className="aurora-input w-full rounded-2xl px-3.5 py-2 text-xs"
                    required
                  />
                </div>
                <div>
                  <label htmlFor="cp-new" className="block text-xs font-medium text-slate-300 mb-1">
                    รหัสผ่านใหม่
                  </label>
                  <input
                    id="cp-new"
                    type="password"
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder={`อย่างน้อย ${MIN_PASSWORD_LENGTH} ตัวอักษร`}
                    className="aurora-input w-full rounded-2xl px-3.5 py-2 text-xs"
                    required
                  />
                </div>
                <div>
                  <label htmlFor="cp-confirm" className="block text-xs font-medium text-slate-300 mb-1">
                    ยืนยันรหัสผ่านใหม่
                  </label>
                  <input
                    id="cp-confirm"
                    type="password"
                    autoComplete="new-password"
                    value={confirmNewPassword}
                    onChange={(e) => setConfirmNewPassword(e.target.value)}
                    className="aurora-input w-full rounded-2xl px-3.5 py-2 text-xs"
                    required
                  />
                </div>
              </div>

              {passwordError && <AlertBanner variant="error">{passwordError}</AlertBanner>}
              {passwordSuccess && <AlertBanner variant="success">{passwordSuccess}</AlertBanner>}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setPasswordModalOpen(false)}
                  className={cn(
                    'px-4 py-2 rounded-full bg-white/[0.06] hover:bg-white/[0.10] text-slate-200 text-xs font-medium cursor-pointer',
                    PRESS_FEEDBACK,
                    FOCUS_RING
                  )}
                >
                  ปิด
                </button>
                <button
                  type="submit"
                  disabled={passwordSaving}
                  className={cn(
                    'px-4 py-2 rounded-full bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer',
                    PRESS_FEEDBACK,
                    FOCUS_RING
                  )}
                >
                  {passwordSaving ? 'กำลังบันทึก...' : 'บันทึกรหัสผ่าน'}
                </button>
              </div>
            </motion.form>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default App;
