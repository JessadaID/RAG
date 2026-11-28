import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, streamChatMessage } from '../api/client';
import { ChatComposer } from '../components/ChatComposer';
import { CitationDrawer } from '../components/CitationDrawer';
import { MarkdownRenderer } from '../components/MarkdownRenderer';
import type {
  ChatMessage,
  ChatSession,
  CitationItem,
  Collection,
} from '../types';

interface ChatWorkspacePageProps {
  collections: Collection[];
  activeCollectionId: string;
  onSelectCollection: (id: string) => void;
  sessions: ChatSession[];
  activeSessionId: string;
  newChatNonce: number;
  onSessionCreated: (session: ChatSession) => void;
  onRefreshSessions: () => Promise<void>;
}

export const ChatWorkspacePage: React.FC<ChatWorkspacePageProps> = ({
  collections,
  activeCollectionId,
  onSelectCollection,
  sessions,
  activeSessionId,
  newChatNonce,
  onSessionCreated,
  onRefreshSessions,
}) => {
  const [messageState, setMessageState] = useState<{
    sessionId: string;
    items: ChatMessage[];
  }>({ sessionId: '', items: [] });
  const [drawerState, setDrawerState] = useState<{
    sessionId: string;
    active: CitationItem | null;
    all: CitationItem[];
  }>({ sessionId: '', active: null, all: [] });

  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
          setMessageState({ sessionId: activeSessionId, items: detail.messages });
        }
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSessionId]);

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
    if (!targetSessionId) {
      try {
        const created = await api.createSession(activeCollectionId, {
          title: question.slice(0, 60),
        });
        targetSessionId = created.id;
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
      latency_ms: null,
      cache_hit: false,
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
      latency_ms: null,
      cache_hit: false,
      token_usage: null,
      created_at: new Date().toISOString(),
    };

    setMessageState((prev) => ({
      sessionId: targetSessionId,
      items:
        prev.sessionId === targetSessionId
          ? [...prev.items, userMsg, assistantPlaceholder]
          : [userMsg, assistantPlaceholder],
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
                        cache_hit: meta.cache_hit,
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
                        cache_hit: done.cache_hit,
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

  const isNewChat = messages.length === 0;

  return (
    <div className="flex h-full min-h-0">
      <div className="flex-1 min-w-0 flex flex-col bg-[#0f0f0f]">
        {isNewChat ? (
          <div className="flex-1 flex flex-col items-center justify-center px-6 pb-16">
            <h1 className="text-3xl tracking-wider font-semibold text-slate-100 mb-7 text-center">
              เราจะเริ่มจากตรงไหนดี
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
              textareaRef={inputRef}
              className="w-full max-w-2xl"
            />
            {error && (
              <div className="w-full max-w-2xl mt-3 px-3 py-2 rounded bg-red-950 border border-red-800 text-xs text-red-200">
                {error}
              </div>
            )}
          </div>
        ) : (
          <>
            <header className="h-14 px-5 bg-transparent flex items-center shrink-0">
              <div className="text-sm font-semibold text-slate-100 truncate">
                {activeSession?.title ?? 'แชทใหม่'}
              </div>
            </header>

            <div className="flex-1 min-h-0 relative flex flex-col">
              <div className="flex-1 overflow-y-auto px-6 pt-4 pb-32">
              <div className="max-w-3xl mx-auto space-y-5">
                {messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`max-w-3xl rounded-lg px-4 py-3 border ${msg.role === 'user'
                        ? 'bg-[#1e3a8a] border-[#1d4ed8] text-slate-100'
                        : 'bg-[#111827] border-[#1f2937] text-slate-200 w-full'
                        }`}
                    >
                      {msg.role === 'assistant' && msg.rewritten_query && (
                        <div className="mb-2 pb-1.5 border-b border-[#1f2937] flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                          <span className="truncate">
                            Search query:{' '}
                            <code className="text-slate-300">{msg.rewritten_query}</code>
                          </span>
                          <div className="flex items-center gap-2 shrink-0">
                            {msg.cache_hit && (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-950 border border-emerald-700 text-emerald-300">
                                Cache Hit
                              </span>
                            )}
                            {msg.latency_ms !== null && <span>{msg.latency_ms} ms</span>}
                          </div>
                        </div>
                      )}

                      {msg.role === 'user' ? (
                        <div className="text-sm whitespace-pre-wrap">{msg.content}</div>
                      ) : (
                        <MarkdownRenderer
                          content={msg.content || (streaming ? 'Thinking...' : '')}
                          onCitationClick={(idx) =>
                            openCitationFromMessage(msg.citations, idx)
                          }
                        />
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
                              className="px-2 py-0.5 text-[11px] rounded bg-[#0f172a] border border-[#334155] text-slate-300 hover:border-blue-500 hover:text-white"
                            >
                              [{cit.index}] {cit.filename} (p.{cit.page_number})
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
                <div ref={bottomRef} />
              </div>
            </div>

              <div className="absolute inset-x-0 bottom-0 z-10 px-6 pb-5 pt-10 pointer-events-none">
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
                    textareaRef={inputRef}
                    className="w-full max-w-3xl mx-auto pointer-events-auto"
                  />
                </div>
              </div>
            </div>
          </>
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
    </div>
  );
};
