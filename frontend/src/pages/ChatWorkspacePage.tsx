import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api, streamChatMessage } from '../api/client';
import { ChatComposer } from '../components/ChatComposer';
import { CitationDrawer } from '../components/CitationDrawer';
import { MarkdownRenderer } from '../components/MarkdownRenderer';
import { ToolCallTrace } from '../components/ToolCallTrace';
import type {
  ChatMessage,
  ChatSession,
  ChatSessionDetail,
  CitationItem,
  Collection,
  ToolCallTraceItem,
} from '../types';

interface ChatWorkspacePageProps {
  collections: Collection[];
  activeCollectionId: string;
  onSelectCollection: (id: string) => void;
  onManageCollections?: () => void;
  sessions: ChatSession[];
  activeSessionId: string;
  newChatNonce: number;
  onSessionCreated: (session: ChatSession) => void;
  onSessionLoaded?: (detail: ChatSessionDetail) => void;
  onSessionNotFound?: (sessionId: string) => void;
  onRefreshSessions: () => Promise<void>;
}

export const ChatWorkspacePage: React.FC<ChatWorkspacePageProps> = ({
  collections,
  activeCollectionId,
  onSelectCollection,
  onManageCollections,
  sessions,
  activeSessionId,
  newChatNonce,
  onSessionCreated,
  onSessionLoaded,
  onSessionNotFound,
  onRefreshSessions,
}) => {
  const [messageState, setMessageState] = useState<{
    sessionId: string;
    title: string;
    items: ChatMessage[];
    loadError: string | null;
  }>({ sessionId: '', title: '', items: [], loadError: null });
  const [drawerState, setDrawerState] = useState<{
    sessionId: string;
    active: CitationItem | null;
    all: CitationItem[];
  }>({ sessionId: '', active: null, all: [] });

  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const streamSessionIdRef = useRef<string | null>(null);
  const skipNextFetchSessionIdRef = useRef<string | null>(null);

  const activeSession = sessions.find((s) => s.id === activeSessionId);

  const messages = useMemo(
    () =>
      activeSessionId && messageState.sessionId === activeSessionId
        ? messageState.items
        : [],
    [activeSessionId, messageState]
  );
  const drawerCitation =
    activeSessionId && drawerState.sessionId === activeSessionId
      ? drawerState.active
      : null;
  const drawerAllCitations =
    activeSessionId && drawerState.sessionId === activeSessionId
      ? drawerState.all
      : [];

  useEffect(() => {
    if (streamSessionIdRef.current && streamSessionIdRef.current !== activeSessionId) {
      abortRef.current?.abort();
    }

    if (!activeSessionId) return;
    if (skipNextFetchSessionIdRef.current === activeSessionId) {
      skipNextFetchSessionIdRef.current = null;
      return;
    }

    let cancelled = false;
    api
      .getSessionDetail(activeSessionId)
      .then((detail) => {
        if (!cancelled) {
          setError(null);
          setMessageState({
            sessionId: activeSessionId,
            title: detail.title,
            items: detail.messages,
            loadError: null,
          });
          onSessionLoaded?.(detail);
        }
      })
      .catch((err: Error) => {
        if (cancelled) return;
        if (err instanceof ApiError && (err.status === 404 || err.status === 422)) {
          onSessionNotFound?.(activeSessionId);
          return;
        }
        setMessageState({
          sessionId: activeSessionId,
          title: '',
          items: [],
          loadError: err.message,
        });
        setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSessionId, onSessionLoaded, onSessionNotFound, retryNonce]);

  useEffect(() => {
    if (newChatNonce === 0) return;
    abortRef.current?.abort();
    inputRef.current?.focus();
  }, [newChatNonce]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streaming]);

  const openCitationFromMessage = (msgCitations: CitationItem[], index: number) => {
    const match = msgCitations.find((c) => c.index === index) ?? msgCitations[0] ?? null;
    setDrawerState({
      sessionId: activeSessionId,
      active: match,
      all: msgCitations,
    });
  };

  const handleStop = () => {
    abortRef.current?.abort();
  };

  const submitQuestion = async () => {
    const question = input.trim();
    if (!question || streaming || !activeCollectionId) return;

    setError(null);
    setInput('');

    let targetSessionId = activeSessionId;
    let createdTitle = '';
    if (!targetSessionId) {
      try {
        const created = await api.createSession(activeCollectionId, {
          title: question.slice(0, 60),
        });
        targetSessionId = created.id;
        createdTitle = created.title;
        skipNextFetchSessionIdRef.current = created.id;
        streamSessionIdRef.current = created.id;
        onSessionCreated(created);
      } catch (err) {
        setError((err as Error).message);
        return;
      }
    }

    const userMsg: ChatMessage = {
      id: `temp-user-${Date.now()}`,
      session_id: targetSessionId,
      role: 'user',
      content: question,
      rewritten_query: null,
      citations: [],
      tool_calls: [],
      latency_ms: null,
      token_usage: null,
      created_at: new Date().toISOString(),
    };

    const assistantTempId = `temp-assistant-${Date.now()}`;
    const assistantPlaceholder: ChatMessage = {
      id: assistantTempId,
      session_id: targetSessionId,
      role: 'assistant',
      content: '',
      rewritten_query: null,
      citations: [],
      tool_calls: [],
      latency_ms: null,
      token_usage: null,
      created_at: new Date().toISOString(),
    };

    setMessageState((prev) => ({
      sessionId: targetSessionId,
      title: createdTitle || (prev.sessionId === targetSessionId ? prev.title : ''),
      items:
        prev.sessionId === targetSessionId
          ? [...prev.items, userMsg, assistantPlaceholder]
          : [userMsg, assistantPlaceholder],
      loadError: null,
    }));
    setStreaming(true);

    const controller = new AbortController();
    abortRef.current = controller;
    streamSessionIdRef.current = targetSessionId;

    try {
      await streamChatMessage(
        targetSessionId,
        { question },
        {
          onMeta: (meta) => {
            setMessageState((prev) =>
              prev.sessionId !== targetSessionId
                ? prev
                : {
                  ...prev,
                  items: prev.items.map((m) =>
                    m.id === assistantTempId
                      ? {
                        ...m,
                        rewritten_query: meta.rewritten_query,
                      }
                      : m
                  ),
                }
            );
          },
          onCitations: (data) => {
            const cits = (data.citations ?? []) as CitationItem[];
            setMessageState((prev) =>
              prev.sessionId !== targetSessionId
                ? prev
                : {
                  ...prev,
                  items: prev.items.map((m) =>
                    m.id === assistantTempId ? { ...m, citations: cits } : m
                  ),
                }
            );
          },
          onToolCall: (tc: ToolCallTraceItem) => {
            const normalized: ToolCallTraceItem = {
              ...tc,
              status: 'running',
              output: tc.output ?? '',
              error: tc.error ?? null,
              duration_ms: tc.duration_ms ?? null,
            };
            setMessageState((prev) =>
              prev.sessionId !== targetSessionId
                ? prev
                : {
                  ...prev,
                  items: prev.items.map((m) => {
                    if (m.id !== assistantTempId) return m;
                    const existing = m.tool_calls ?? [];
                    const idx = existing.findIndex(
                      (item) => item.tool_call_id === normalized.tool_call_id
                    );
                    const nextCalls =
                      idx >= 0
                        ? existing.map((item, i) => (i === idx ? normalized : item))
                        : [...existing, normalized];
                    return { ...m, tool_calls: nextCalls };
                  }),
                }
            );
          },
          onToolResult: (res: ToolCallTraceItem) => {
            setMessageState((prev) =>
              prev.sessionId !== targetSessionId
                ? prev
                : {
                  ...prev,
                  items: prev.items.map((m) => {
                    if (m.id !== assistantTempId) return m;
                    const existing = m.tool_calls ?? [];
                    const idx = existing.findIndex(
                      (item) => item.tool_call_id === res.tool_call_id
                    );
                    const nextCalls =
                      idx >= 0
                        ? existing.map((item, i) => (i === idx ? res : item))
                        : [...existing, res];
                    return { ...m, tool_calls: nextCalls };
                  }),
                }
            );
          },
          onToken: (data) => {
            setMessageState((prev) =>
              prev.sessionId !== targetSessionId
                ? prev
                : {
                  ...prev,
                  items: prev.items.map((m) =>
                    m.id === assistantTempId
                      ? { ...m, content: m.content + data.delta }
                      : m
                  ),
                }
            );
          },
          onDone: (done) => {
            setMessageState((prev) =>
              prev.sessionId !== targetSessionId
                ? prev
                : {
                  ...prev,
                  items: prev.items.map((m) =>
                    m.id === assistantTempId
                      ? {
                        ...m,
                        id: done.message_id || assistantTempId,
                        latency_ms: done.latency_ms,
                        token_usage: done.token_usage,
                      }
                      : m
                  ),
                }
            );
            void onRefreshSessions();
          },
          onError: (errPayload) => {
            setError(errPayload.detail);
          },
        },
        controller.signal
      );
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setError((err as Error).message);
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        streamSessionIdRef.current = null;
        setStreaming(false);
      }
    }
  };

  const isNewChat = !activeSessionId && messages.length === 0;
  const isHydratingSession =
    Boolean(activeSessionId) && messageState.sessionId !== activeSessionId;
  const headerTitle =
    activeSession?.title ??
    (messageState.sessionId === activeSessionId && messageState.title
      ? messageState.title
      : 'แชทใหม่');

  return (
    <div className="flex h-full min-h-0">
      <div className="flex-1 min-w-0 flex flex-col bg-[#0f0f0f]">
        {isNewChat ? (
          <div className="relative flex-1 flex flex-col items-center justify-center px-6 pb-16 overflow-hidden">
            <div
              aria-hidden="true"
              className="chat-aurora-bg pointer-events-none absolute inset-0"
            />
            <div
              aria-hidden="true"
              className="chat-aurora-ribbons pointer-events-none absolute inset-0"
            />
            <div
              aria-hidden="true"
              className="chat-aurora-grid pointer-events-none absolute inset-0"
            />
            <div className="relative z-10 w-full flex flex-col items-center">
              <h1 className="text-4xl tracking-wider font-semibold text-slate-100 mb-13 text-center drop-shadow-[0_2px_16px_rgba(16,185,129,0.15)]">
                เราจะเริ่มจากตรงไหนก่อนดี
              </h1>
              <ChatComposer
                value={input}
                onChange={setInput}
                onSubmit={() => void submitQuestion()}
                onStop={handleStop}
                streaming={streaming}
                collections={collections}
                activeCollectionId={activeCollectionId}
                onSelectCollection={onSelectCollection}
                onManageCollections={onManageCollections}
                textareaRef={inputRef}
                variant="aurora"
                className="w-full max-w-2xl"
              />
              {error && (
                <div className="w-full max-w-2xl mt-3 px-3 py-2 rounded bg-red-950 border border-red-800 text-xs text-red-200">
                  {error}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex-1 min-h-0 relative flex flex-col">
            <header className="absolute inset-x-0 top-0 z-10 h-16 px-5 pb-2 flex items-center pointer-events-none">
              <div
                aria-hidden="true"
                className="composer-top-blur absolute inset-0 pointer-events-none"
              />
              <div className="relative z-10 text-sm font-semibold text-slate-100 truncate">
                {headerTitle}
              </div>
            </header>

            <div className="flex-1 overflow-y-auto px-6 pt-20 pb-32">
              <div className="max-w-3xl mx-auto space-y-5">
                {isHydratingSession ? (
                  <div className="py-20 text-center text-sm text-slate-400">
                    กำลังโหลดประวัติแชท...
                  </div>
                ) : messageState.loadError && messages.length === 0 ? (
                  <div className="py-16 flex flex-col items-center gap-3 text-center">
                    <p className="text-sm text-red-300">
                      ไม่สามารถโหลดประวัติแชทได้ ({messageState.loadError})
                    </p>
                    <button
                      type="button"
                      onClick={() => setRetryNonce((n) => n + 1)}
                      className="px-3.5 py-1.5 rounded-full bg-[#1f1f1f] hover:bg-[#2a2a2a] border border-[#2e2e2e] text-xs text-slate-100 transition-colors cursor-pointer"
                    >
                      ลองใหม่
                    </button>
                  </div>
                ) : (
                  messages.map((msg, msgIdx) => {
                    const prevUserContent =
                      msg.role === 'assistant' &&
                      msgIdx > 0 &&
                      messages[msgIdx - 1]?.role === 'user'
                        ? messages[msgIdx - 1].content.trim()
                        : '';
                    const trimmedRewrite = msg.rewritten_query?.trim() ?? '';
                    const showRewrittenBadge =
                      msg.role === 'assistant' &&
                      trimmedRewrite.length > 0 &&
                      prevUserContent.length > 0 &&
                      trimmedRewrite.toLowerCase() !== prevUserContent.toLowerCase();

                    return (
                    <div
                      key={msg.id}
                      className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                    >
                      <div
                        className={`px-4 py-3 ${msg.role === 'user'
                          ? 'bg-[#1f1f1f] text-slate-50 rounded-3xl max-w-[75%]'
                          : 'text-slate-200 w-full max-w-3xl'
                          }`}
                      >
                        {msg.role === 'assistant' && (showRewrittenBadge || msg.latency_ms !== null) && (
                          <div className="mb-1.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                            {showRewrittenBadge && (
                              <span
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/[0.05] border border-white/[0.08] text-slate-300 max-w-full truncate"
                                title={trimmedRewrite}
                              >
                                คำค้นที่ใช้: {trimmedRewrite}
                              </span>
                            )}
                            {msg.latency_ms !== null && (
                              <span className="shrink-0">{msg.latency_ms} ms</span>
                            )}
                          </div>
                        )}

                        {msg.role === 'user' ? (
                          <div className="text-sm whitespace-pre-wrap break-words">
                            {msg.content}
                          </div>
                        ) : (
                          <>
                            {msg.tool_calls && msg.tool_calls.length > 0 && (
                              <ToolCallTrace toolCalls={msg.tool_calls} />
                            )}
                            <MarkdownRenderer
                              content={
                                msg.content ||
                                (streaming
                                  ? msg.tool_calls?.some((t) => t.status === 'running')
                                    ? 'กำลังตรวจสอบข้อมูล...'
                                    : 'Thinking...'
                                  : '')
                              }
                              onCitationClick={(idx) =>
                                openCitationFromMessage(msg.citations, idx)
                              }
                            />
                          </>
                        )}

                        {msg.role === 'assistant' && msg.citations.length > 0 && (
                          <div className="mt-3 pt-2.5 border-t border-[#1f2937] flex flex-wrap gap-1.5">
                            {msg.citations.map((cit) => (
                              <button
                                key={`${msg.id}-cit-${cit.index}`}
                                type="button"
                                onClick={() =>
                                  openCitationFromMessage(msg.citations, cit.index)
                                }
                                className="px-2 py-0.5 text-[11px] text-slate-300 hover:border-blue-500 hover:text-white cursor-pointer"
                              >
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                    );
                  })
                )}
                <div ref={bottomRef} />
              </div>
            </div>

            <div className="absolute inset-x-0 bottom-0 z-20 px-6 pb-5 pt-10 pointer-events-none">
              <div
                aria-hidden="true"
                className="composer-bottom-blur absolute inset-0 pointer-events-none"
              />
              <div className="relative z-10">
                {error && (
                  <div className="max-w-3xl w-full mx-auto mb-2 pointer-events-auto">
                    <div className="px-3 py-2 rounded bg-red-950 border border-red-800 text-xs text-red-200">
                      {error}
                    </div>
                  </div>
                )}

                <ChatComposer
                  value={input}
                  onChange={setInput}
                  onSubmit={() => void submitQuestion()}
                  onStop={handleStop}
                  streaming={streaming}
                  collections={collections}
                  activeCollectionId={activeCollectionId}
                  onSelectCollection={onSelectCollection}
                  onManageCollections={onManageCollections}
                  textareaRef={inputRef}
                  className="w-full max-w-3xl mx-auto pointer-events-auto"
                />
              </div>
            </div>
          </div>
        )}
      </div>

      <CitationDrawer
        citation={drawerCitation}
        allCitations={drawerAllCitations}
        onSelectCitation={(cit) =>
          setDrawerState((prev) => ({ ...prev, active: cit }))
        }
        onClose={() =>
          setDrawerState((prev) => ({ ...prev, active: null }))
        }
      />
    </div >
  );
};
