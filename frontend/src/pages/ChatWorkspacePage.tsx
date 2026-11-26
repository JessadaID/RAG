import React, { useEffect, useRef, useState } from 'react';
import { api, streamChatMessage } from '../api/client';
import { CitationDrawer } from '../components/CitationDrawer';
import { PlusIcon, SendIcon, TrashIcon } from '../components/Icons';
import { MarkdownRenderer } from '../components/MarkdownRenderer';
import type {
  ChatMessage,
  ChatSession,
  CitationItem,
  Collection,
  ModelSettings,
} from '../types';

interface ChatWorkspacePageProps {
  collections: Collection[];
  activeCollectionId: string;
  onSelectCollection: (id: string) => void;
  modelSettings: ModelSettings | null;
}

export const ChatWorkspacePage: React.FC<ChatWorkspacePageProps> = ({
  collections,
  activeCollectionId,
  onSelectCollection,
  modelSettings,
}) => {
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [selectedModel, setSelectedModel] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [drawerCitation, setDrawerCitation] = useState<CitationItem | null>(null);
  const [drawerAllCitations, setDrawerAllCitations] = useState<CitationItem[]>([]);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const effectiveModel = selectedModel || modelSettings?.groq_default_model || '';

  useEffect(() => {
    if (!activeCollectionId) return;
    let cancelled = false;
    api
      .listSessions(activeCollectionId)
      .then((list) => {
        if (cancelled) return;
        setDrawerCitation(null);
        setDrawerAllCitations([]);
        setSessions(list);
        if (list.length > 0) {
          setActiveSessionId(list[0].id);
        } else {
          setActiveSessionId('');
          setMessages([]);
        }
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [activeCollectionId]);

  useEffect(() => {
    if (!activeSessionId) return;
    let cancelled = false;
    api
      .getSessionDetail(activeSessionId)
      .then((detail) => {
        if (!cancelled) setMessages(detail.messages);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSessionId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streaming]);

  const handleNewSession = async () => {
    if (!activeCollectionId) return;
    try {
      const created = await api.createSession(activeCollectionId, {
        title: 'New Chat',
        model: effectiveModel || undefined,
      });
      setSessions((prev) => [created, ...prev]);
      setActiveSessionId(created.id);
      setMessages([]);
      setDrawerCitation(null);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    try {
      await api.deleteSession(sessionId);
      const remaining = sessions.filter((s) => s.id !== sessionId);
      setSessions(remaining);
      if (activeSessionId === sessionId) {
        setActiveSessionId(remaining[0]?.id ?? '');
      }
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const openCitationFromMessage = (msgCitations: CitationItem[], index: number) => {
    const match = msgCitations.find((c) => c.index === index) ?? msgCitations[0] ?? null;
    setDrawerAllCitations(msgCitations);
    setDrawerCitation(match);
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const question = input.trim();
    if (!question || streaming || !activeCollectionId) return;

    setError(null);
    setInput('');

    let targetSessionId = activeSessionId;
    if (!targetSessionId) {
      try {
        const created = await api.createSession(activeCollectionId, {
          title: question.slice(0, 60),
          model: effectiveModel || undefined,
        });
        setSessions((prev) => [created, ...prev]);
        targetSessionId = created.id;
        setActiveSessionId(created.id);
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

    setMessages((prev) => [...prev, userMsg, assistantPlaceholder]);
    setStreaming(true);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await streamChatMessage(
        targetSessionId,
        {
          question,
          model: effectiveModel || undefined,
        },
        {
          onMeta: (meta) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantTempId
                  ? {
                      ...m,
                      rewritten_query: meta.rewritten_query,
                      cache_hit: meta.cache_hit,
                    }
                  : m
              )
            );
          },
          onCitations: (data) => {
            const cits = (data.citations ?? []) as CitationItem[];
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantTempId ? { ...m, citations: cits } : m))
            );
          },
          onToken: (data) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantTempId ? { ...m, content: m.content + data.delta } : m
              )
            );
          },
          onDone: (done) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantTempId
                  ? {
                      ...m,
                      id: done.message_id || assistantTempId,
                      latency_ms: done.latency_ms,
                      cache_hit: done.cache_hit,
                      token_usage: done.token_usage,
                    }
                  : m
              )
            );
            api
              .listSessions(activeCollectionId)
              .then(setSessions)
              .catch(() => {});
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
      setStreaming(false);
      abortRef.current = null;
    }
  };

  const models = modelSettings?.groq_available_models ?? [];

  return (
    <div className="flex h-full min-h-0">
      {/* Sessions Panel */}
      <div className="w-64 shrink-0 bg-[#0f172a] border-r border-[#1f2937] flex flex-col">
        <div className="p-3 border-b border-[#1f2937] space-y-2.5">
          <div>
            <label className="block text-[11px] font-medium text-slate-400 mb-1">
              Knowledge Collection
            </label>
            <select
              value={activeCollectionId}
              onChange={(e) => onSelectCollection(e.target.value)}
              className="w-full bg-[#111827] border border-[#334155] rounded px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
            >
              {collections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.document_count})
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            onClick={handleNewSession}
            className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded bg-[#2563eb] hover:bg-[#1d4ed8] text-white text-xs font-medium"
          >
            <PlusIcon className="w-3.5 h-3.5" />
            <span>New Chat</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {sessions.length === 0 ? (
            <div className="text-xs text-slate-500 px-2 py-4 text-center">
              No sessions yet. Start typing below.
            </div>
          ) : (
            sessions.map((s) => (
              <div
                key={s.id}
                className={`group flex items-center justify-between gap-1 px-2.5 py-2 rounded text-xs cursor-pointer border ${
                  s.id === activeSessionId
                    ? 'bg-[#1e293b] border-[#334155] text-white'
                    : 'border-transparent text-slate-400 hover:bg-[#161f30] hover:text-slate-200'
                }`}
                onClick={() => setActiveSessionId(s.id)}
              >
                <span className="truncate">{s.title}</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDeleteSession(s.id);
                  }}
                  className="opacity-0 group-hover:opacity-100 p-1 text-slate-400 hover:text-red-400"
                  title="Delete session"
                >
                  <TrashIcon className="w-3.5 h-3.5" />
                </button>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Main Conversation Stream */}
      <div className="flex-1 min-w-0 flex flex-col bg-[#0b0f19]">
        <header className="h-14 px-5 border-b border-[#1f2937] bg-[#111827] flex items-center justify-between gap-4">
          <div className="text-sm font-semibold text-slate-100 truncate">
            {sessions.find((s) => s.id === activeSessionId)?.title ?? 'Chat Workspace'}
          </div>
          <div className="flex items-center gap-2">
            <label className="text-xs text-slate-400">Groq Model:</label>
            <select
              value={effectiveModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              className="bg-[#0f172a] border border-[#334155] rounded px-2.5 py-1 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
            >
              {models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>
        </header>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {messages.length === 0 && (
            <div className="max-w-xl mx-auto mt-16 bg-[#111827] border border-[#1f2937] rounded-lg p-6 text-center space-y-2">
              <div className="text-base font-semibold text-slate-100">
                Ask anything about your documents
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Powered by OpenThai 2.1 OCR Markdown, BAAI/bge-m3 Hybrid Search (PostgreSQL
                pgvector + Thai FTS + pg_trgm RRF), and Groq streaming with inline citations.
              </p>
            </div>
          )}

          {messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-3xl rounded-lg px-4 py-3 border ${
                  msg.role === 'user'
                    ? 'bg-[#1e3a8a] border-[#1d4ed8] text-slate-100'
                    : 'bg-[#111827] border-[#1f2937] text-slate-200 w-full'
                }`}
              >
                {msg.role === 'assistant' && msg.rewritten_query && (
                  <div className="mb-2 pb-1.5 border-b border-[#1f2937] flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                    <span className="truncate">
                      Search query: <code className="text-slate-300">{msg.rewritten_query}</code>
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
                    onCitationClick={(idx) => openCitationFromMessage(msg.citations, idx)}
                  />
                )}

                {msg.role === 'assistant' && msg.citations.length > 0 && (
                  <div className="mt-3 pt-2.5 border-t border-[#1f2937] flex flex-wrap gap-1.5">
                    {msg.citations.map((cit) => (
                      <button
                        key={`${msg.id}-cit-${cit.index}`}
                        type="button"
                        onClick={() => openCitationFromMessage(msg.citations, cit.index)}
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

        {error && (
          <div className="mx-6 mb-2 px-3 py-2 rounded bg-red-950 border border-red-800 text-xs text-red-200">
            {error}
          </div>
        )}

        <form onSubmit={handleSend} className="p-4 border-t border-[#1f2937] bg-[#111827]">
          <div className="max-w-4xl mx-auto flex gap-2">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="พิมพ์คำถามเกี่ยวกับเอกสารใน Collection นี้..."
              disabled={streaming}
              className="flex-1 bg-[#0b0f19] border border-[#334155] rounded px-3.5 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-blue-500"
            />
            <button
              type="submit"
              disabled={streaming || !input.trim()}
              className="px-4 py-2.5 rounded bg-[#2563eb] hover:bg-[#1d4ed8] disabled:opacity-50 text-white text-sm font-medium inline-flex items-center gap-1.5"
            >
              <span>{streaming ? 'Streaming' : 'Send'}</span>
              <SendIcon className="w-4 h-4" />
            </button>
          </div>
        </form>
      </div>

      <CitationDrawer
        citation={drawerCitation}
        allCitations={drawerAllCitations}
        onSelectCitation={setDrawerCitation}
        onClose={() => setDrawerCitation(null)}
      />
    </div>
  );
};
