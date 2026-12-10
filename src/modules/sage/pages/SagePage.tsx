import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Send, Sparkles } from 'lucide-react';
import { useAuthStore } from '../../auth/store/authStore';
import { useLanguageStore } from '../../../store/languageStore';
import {
  readPersistentCache,
  writePersistentCache,
} from '../../shared/api/persistentCache';
import {
  SAGE_SUGGESTIONS,
  sageGreeting,
  type SageMemory,
} from '../sageEngine';
import { resolveEmbeddedHubMode } from '../../auth/services/hubEntry';

/**
 * SagePage — Sage in LeadFlow (Mahadi, 2026-12-10).
 * ------------------------------------------------------------------
 * LeadFlow's own assistant, designed like Learning Hub Sage: a
 * friendly chat with suggested questions, simple-language answers
 * (EN/BN follows the app language), and personal answers from real
 * role-scoped data. The brain lives server-side
 * (POST /sage/ask → sageEngine KB + scoped queries); this page is
 * only the chat surface. Sage is LeadFlow's own feature — it stays
 * available in embedded (Hub-entered) mode too.
 *
 * Instant-load: the conversation paints immediately from the
 * identity-keyed persistent cache (lf-cache:v1:<userId>:sage-chat,
 * swept on sign-out) and every new answer is written back.
 */

interface SageMessage {
  role: 'user' | 'sage';
  text: string;
  action?: { label: string; to: string } | null;
  suggestions?: string[] | null;
}

const CACHE_RESOURCE = 'sage-chat';
const MEMORY_RESOURCE = 'sage-memory';
const MAX_MESSAGES = 60;

function firstNameOf(fullName?: string | null): string | undefined {
  const tokens = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  const skip = new Set(['md', 'md.', 'mr', 'mr.', 'mst', 'mst.']);
  const token = tokens.find((t) => !skip.has(t.toLowerCase()) && t.replace(/\./g, '').length > 1);
  return token;
}


/**
 * Admin Knowledge Base management (Mahadi 2026-12-10): upload /
 * preview / confirm-save / download / delete the Markdown KB.
 * Standalone only — embedded Hub mode hides it like User
 * Management/settings (Sage chat itself works embedded). The
 * server enforces admin on every KB endpoint regardless.
 */
function SageKbAdminPanel({ lang }: { lang: 'en' | 'bn' }) {
  const [meta, setMeta] = React.useState<any>(null);
  const [preview, setPreview] = React.useState<any>(null);
  const [pendingMd, setPendingMd] = React.useState('');
  const [status, setStatus] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  const loadMeta = React.useCallback(async () => {
    try {
      const res = await fetch('/api/sage/kb');
      const payload = await res.json().catch(() => null);
      if (res.ok && payload?.success) setMeta(payload.data);
    } catch { /* panel stays quiet; chat still works */ }
  }, []);

  React.useEffect(() => { void loadMeta(); }, [loadMeta]);

  const onFile = async (file: File | undefined) => {
    setStatus('');
    setPreview(null);
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.md')) {
      setStatus(lang === 'bn' ? 'শুধু .md ফাইল আপলোড করা যাবে।' : 'Only .md files can be uploaded.');
      return;
    }
    const text = await file.text();
    setPendingMd(text);
    setBusy(true);
    try {
      const res = await fetch('/api/sage/kb/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contentMd: text }),
      });
      const payload = await res.json().catch(() => null);
      if (payload?.success) setPreview(payload.data);
      else setStatus(payload?.message || 'Preview failed.');
    } finally { setBusy(false); }
  };

  const save = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/sage/kb', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contentMd: pendingMd, confirm: true }),
      });
      const payload = await res.json().catch(() => null);
      if (res.ok && payload?.success) {
        setStatus(lang === 'bn'
          ? `সেভ হয়েছে: ${payload.data.topicCount}টি টপিক, Version ${payload.data.version}। Sage এখন নতুন নিয়মে উত্তর দেবে।`
          : `Saved: ${payload.data.topicCount} topics, Version ${payload.data.version}. Sage now answers from the new rules.`);
        setPreview(null);
        setPendingMd('');
        await loadMeta();
      } else {
        setStatus(payload?.message || 'Save failed.');
      }
    } finally { setBusy(false); }
  };

  const download = async () => {
    const res = await fetch('/api/sage/kb/download');
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'leadflow-kb.md';
    a.click();
    URL.revokeObjectURL(url);
  };

  const remove = async () => {
    const ok = window.confirm(lang === 'bn'
      ? 'আপলোড করা Knowledge Base মুছে ফেলবেন? Sage তখন মূল (seed) KB থেকে উত্তর দেবে।'
      : 'Delete the uploaded Knowledge Base? Sage will fall back to the seed KB.');
    if (!ok) return;
    setBusy(true);
    try {
      const res = await fetch('/api/sage/kb', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true }),
      });
      const payload = await res.json().catch(() => null);
      if (res.ok && payload?.success) {
        setStatus(lang === 'bn'
          ? `মুছে ফেলা হয়েছে। এখন Version ${payload.data.version} (${payload.data.source}), ${payload.data.topicCount}টি টপিক।`
          : `Deleted. Now Version ${payload.data.version} (${payload.data.source}), ${payload.data.topicCount} topics.`);
        await loadMeta();
      } else {
        setStatus(payload?.message || 'Delete failed.');
      }
    } finally { setBusy(false); }
  };

  return (
    <section className="rounded-2xl border border-stone-200 bg-white p-4" aria-label="Sage Knowledge Base">
      <h2 className="text-sm font-bold text-stone-900">
        {lang === 'bn' ? 'Knowledge Base (Admin)' : 'Knowledge Base (Admin)'}
      </h2>
      <p className="mt-1 text-xs text-stone-500">
        {meta
          ? `Version ${meta.version} · ${meta.effective || ''} · ${meta.topicCount} topics · ${meta.source}`
          : '…'}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label className="cursor-pointer rounded-full px-3 py-1.5 text-xs font-semibold text-white" style={{ background: '#978C21' }}>
          {lang === 'bn' ? 'KB আপলোড (.md)' : 'Upload KB (.md)'}
          <input
            type="file"
            accept=".md,text/markdown"
            className="hidden"
            onChange={(event) => void onFile(event.target.files?.[0])}
          />
        </label>
        <button type="button" onClick={() => void download()} className="rounded-full border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700">
          {lang === 'bn' ? 'KB ডাউনলোড' : 'Download KB'}
        </button>
        <button type="button" disabled={busy} onClick={() => void remove()} className="rounded-full border border-red-200 bg-white px-3 py-1.5 text-xs font-semibold text-red-600 disabled:opacity-50">
          {lang === 'bn' ? 'KB মুছুন' : 'Delete KB'}
        </button>
      </div>
      {preview ? (
        <div className="mt-3 rounded-xl bg-[#FBF6EC] p-3 text-xs text-stone-700">
          {preview.ok ? (
            <>
              <p className="font-semibold">
                {lang === 'bn'
                  ? `প্রিভিউ: ${preview.topicCount}টি টপিক সেভ হবে (Version ${preview.version || 'auto'})`
                  : `Preview: ${preview.topicCount} topics will be saved (Version ${preview.version || 'auto'})`}
              </p>
              <p className="mt-1">{preview.topics.map((t: any) => t.topic).join(' · ')}</p>
              <button type="button" disabled={busy} onClick={() => void save()} className="mt-2 rounded-full px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50" style={{ background: '#F37021' }}>
                {lang === 'bn' ? 'নিশ্চিত করে সেভ করুন' : 'Confirm and save'}
              </button>
            </>
          ) : (
            <p className="font-semibold text-red-600">{preview.errors.join(' ')}</p>
          )}
        </div>
      ) : null}
      {status ? <p className="mt-2 text-xs font-medium text-stone-700" role="status">{status}</p> : null}
    </section>
  );
}

export default function SagePage() {
  const user = useAuthStore((state) => state.user);
  const language = useLanguageStore((state) => state.language);
  const lang = language === 'bn' ? 'bn' : 'en';

  const [messages, setMessages] = React.useState<SageMessage[]>(() => {
    const cached = readPersistentCache<SageMessage[]>(user?.id, CACHE_RESOURCE);
    if (cached?.data?.length) return cached.data.slice(-MAX_MESSAGES);
    const greeting = sageGreeting(lang, firstNameOf((user as any)?.fullName || (user as any)?.name));
    return [{ role: 'sage', text: greeting.text, suggestions: greeting.suggestions }];
  });
  const [memory, setMemory] = React.useState<SageMemory>(() => {
    const cached = readPersistentCache<SageMemory>(user?.id, MEMORY_RESOURCE);
    return cached?.data?.recentTopics ? cached.data : { recentTopics: [] };
  });
  const [draft, setDraft] = React.useState('');
  const [typing, setTyping] = React.useState(false);
  const scrollRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    writePersistentCache(user?.id, CACHE_RESOURCE, messages.slice(-MAX_MESSAGES));
  }, [messages, user?.id]);

  React.useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, typing]);

  const ask = async (raw: string) => {
    const question = raw.trim();
    if (!question || typing) return;
    setDraft('');
    setMessages((prev) => [...prev, { role: 'user', text: question }].slice(-MAX_MESSAGES));
    setTyping(true);
    try {
      const res = await fetch('/api/sage/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question, lang, memory }),
      });
      const payload = await res.json().catch(() => null);
      if (!res.ok || !payload?.success) {
        throw new Error(payload?.message || 'Sage could not answer right now.');
      }
      if (payload.data.memory) {
        setMemory(payload.data.memory);
        writePersistentCache(user?.id, MEMORY_RESOURCE, payload.data.memory);
      }
      setMessages((prev) => [
        ...prev,
        {
          role: 'sage',
          text: String(payload.data.answer || ''),
          action: payload.data.action || null,
          suggestions: payload.data.suggestions || null,
        },
      ].slice(-MAX_MESSAGES));
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          role: 'sage',
          text: lang === 'bn'
            ? 'দুঃখিত, এখন উত্তর দিতে পারছি না। ইন্টারনেট দেখে আবার চেষ্টা করুন।'
            : 'Sorry, I could not answer just now. Check your connection and try again.',
        },
      ].slice(-MAX_MESSAGES));
    } finally {
      setTyping(false);
    }
  };

  const suggestions = SAGE_SUGGESTIONS.map((s) => s[lang]);
  const role = String((user as any)?.roleCode || (user as any)?.role || '').toUpperCase();
  const isAdmin = role === 'ADMIN' || role === 'SUPERADMIN';
  const embedded = resolveEmbeddedHubMode();

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      <header className="flex items-center gap-3">
        <div
          className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-white"
          style={{ background: 'linear-gradient(135deg, #978C21, #F37021)' }}
          aria-hidden="true"
        >
          <Sparkles className="h-6 w-6" />
        </div>
        <div>
          <h1 className="text-xl font-bold text-stone-900">Sage</h1>
          <p className="text-sm text-stone-500">
            {lang === 'bn'
              ? 'আপনার LeadFlow সহকারী — লিড, ফলো-আপ, টার্গেট ও টিম নিয়ে জিজ্ঞেস করুন'
              : 'Your LeadFlow assistant — ask about leads, follow-ups, target and team'}
          </p>
        </div>
      </header>

      <div
        ref={scrollRef}
        className="flex max-h-[62vh] min-h-[320px] flex-col gap-3 overflow-y-auto rounded-2xl border border-stone-200 bg-white p-4"
        aria-live="polite"
      >
        {messages.map((message, index) => (
          <div
            key={index}
            className={message.role === 'user' ? 'flex justify-end' : 'flex justify-start'}
          >
            <div
              className={
                message.role === 'user'
                  ? 'max-w-[85%] whitespace-pre-line rounded-2xl rounded-br-md px-4 py-3 text-sm text-white'
                  : 'max-w-[85%] whitespace-pre-line rounded-2xl rounded-bl-md bg-[#FBF6EC] px-4 py-3 text-sm text-stone-800'
              }
              style={message.role === 'user' ? { background: '#978C21' } : undefined}
            >
              <p>{message.text}</p>
              {message.action ? (
                <Link
                  to={message.action.to}
                  className="mt-2 inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-semibold text-white"
                  style={{ background: '#F37021' }}
                >
                  {message.action.label}
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              ) : null}
              {message.suggestions?.length ? (
                <div className="mt-3 flex flex-wrap gap-2">
                  {message.suggestions.map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      onClick={() => void ask(suggestion)}
                      className="rounded-full border border-[#978C21] bg-white px-3 py-1.5 text-xs font-medium text-stone-700"
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        ))}
        {typing ? (
          <div className="flex justify-start" role="status" aria-label="Sage is typing">
            <div className="flex items-center gap-1.5 rounded-2xl rounded-bl-md bg-[#FBF6EC] px-4 py-3">
              <span className="h-2 w-2 animate-bounce rounded-full bg-[#978C21]" />
              <span className="h-2 w-2 animate-bounce rounded-full bg-[#978C21] [animation-delay:120ms]" />
              <span className="h-2 w-2 animate-bounce rounded-full bg-[#978C21] [animation-delay:240ms]" />
            </div>
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap gap-2">
        {suggestions.map((suggestion) => (
          <button
            key={suggestion}
            type="button"
            onClick={() => void ask(suggestion)}
            className="rounded-full border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-stone-700"
          >
            {suggestion}
          </button>
        ))}
      </div>

      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void ask(draft);
        }}
      >
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={lang === 'bn' ? 'Sage-কে জিজ্ঞেস করুন…' : 'Ask Sage…'}
          aria-label={lang === 'bn' ? 'Sage-কে জিজ্ঞেস করুন' : 'Ask Sage'}
          className="min-w-0 flex-1 rounded-full border border-stone-200 bg-white px-4 py-3 text-sm text-stone-800 outline-none focus:border-[#978C21]"
        />
        <button
          type="submit"
          disabled={typing || !draft.trim()}
          aria-label={lang === 'bn' ? 'পাঠান' : 'Send'}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white disabled:opacity-50"
          style={{ background: '#F37021' }}
        >
          <Send className="h-5 w-5" aria-hidden="true" />
        </button>
      </form>

      {isAdmin && !embedded ? <SageKbAdminPanel lang={lang} /> : null}
    </div>
  );
}