import React from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { isChunkLoadError, recoverFromChunkError } from '../../../utils/chunkRecovery';
import { useLanguageStore } from '../../../store/languageStore';

/**
 * Instant-load bundle diet (Mahadi 2026-12-09): this boundary sits
 * in the entry chunk (App.tsx), so importing the 76 KB translations
 * dictionary for seven strings dragged the whole dictionary into
 * the first download. The exact EN/BN strings are inlined here;
 * the dictionary keeps its copies for every other consumer.
 */
const BOUNDARY_STRINGS = {
  en: {
    newVersionTitle: 'New version available',
    newVersionBody:
      'LeadFlow was just updated, and this page was loaded from the previous version. Reload to continue on the latest version.',
    reloadNow: 'Reload now',
    somethingWentWrongTitle: 'Something went wrong',
    somethingWentWrongBody:
      'An unexpected error occurred while showing this page. Your data is safe — reloading the application usually resolves it.',
    reloadApplication: 'Reload Application',
    goDashboard: 'Go to Dashboard',
  },
  bn: {
    newVersionTitle: 'নতুন ভার্সন এসেছে',
    newVersionBody:
      'LeadFlow সবে আপডেট হয়েছে, আর এই পেজটি ছিল আগের ভার্সন থেকে লোড করা। সর্বশেষ ভার্সনে চালু থাকতে পেজটি রিফ্রেশ করুন।',
    reloadNow: 'এখনই রিফ্রেশ করুন',
    somethingWentWrongTitle: 'কিছু একটা ভুল হয়েছে',
    somethingWentWrongBody:
      'এই পেজটি দেখানোর সময় অপ্রত্যাশিত একটা সমস্যা হয়েছে। আপনার ডেটা নিরাপদ — অ্যাপ্লিকেশন রিফ্রেশ করলেই সাধারণত সমাধান হয়ে যায়।',
    reloadApplication: 'অ্যাপ্লিকেশন রিফ্রেশ করুন',
    goDashboard: 'ড্যাশবোর্ডে ফিরে যান',
  },
} as const;

function useBoundaryStrings() {
  const language = useLanguageStore(state => state.language);
  return BOUNDARY_STRINGS[language] || BOUNDARY_STRINGS.en;
}

/**
 * Route-level error boundary for the lazy route pages.
 * ------------------------------------------------------------------
 * Every route page renders through `LazyPage` (App.tsx): a Suspense
 * boundary inside the protected shell. Suspense handles the WHILE
 * (the compact placeholder); this boundary handles the FAILURE — and
 * it handles BOTH failure categories explicitly, because once a
 * descendant throws, the boundary has caught the render error and the
 * crashing child can never "just continue": React needs a replacement
 * tree either way.
 *
 * `staleChunk` — the dynamic import rejected because the deployment's
 *   old hashed chunks are gone. Exactly ONE guarded auto-reload (see
 *   `utils/chunkRecovery.ts` — reload refetches a current index.html,
 *   cooldown makes a loop impossible). If the guard is spent, the
 *   bilingual "New version available / Reload now" card renders.
 *
 * `runtimeError` — any other render error. NEVER auto-reloads (that
 *   would hide a real bug behind a reboot loop); renders a safe
 *   generic fallback with explicit user-controlled actions instead.
 *   Raw error text/stack is deliberately never rendered or logged —
 *   the repo has no error-telemetry sink, and exception text can
 *   carry sensitive payload fragments.
 */
type BoundaryPhase = 'normal' | 'staleChunk' | 'runtimeError';

class ChunkErrorBoundary extends React.Component<
  { children: React.ReactNode; resetKey?: string },
  { phase: BoundaryPhase }
> {
  // React owns both members; declared explicitly because this repo runs
  // without bundled React type declarations (no @types/react).
  declare props: { children: React.ReactNode; resetKey?: string };
  declare state: { phase: BoundaryPhase; resetKey?: string };

  private autoReloadStarted = false;

  constructor(props: { children: React.ReactNode; resetKey?: string }) {
    super(props);
    // `resetKey` is part of the state so getDerivedStateFromProps can tell
    // a real route change from an ordinary re-render.
    this.state = { phase: 'normal', resetKey: props.resetKey };
    this.handleManualReload = this.handleManualReload.bind(this);
  }

  static getDerivedStateFromError(error: unknown): { phase: BoundaryPhase } {
    return { phase: isChunkLoadError(error) ? 'staleChunk' : 'runtimeError' };
  }

  /**
   * Route-change reset.
   * ------------------------------------------------------------------
   * The boundary is rendered once per route element, but React REUSES the
   * instance across in-app navigations (the app shell stays mounted), so
   * without this a caught render error outlived its page: the user moved
   * to another route and still saw the previous page's "Something went
   * wrong" card — one crash effectively broke the whole session until a
   * full reload.
   *
   * `resetKey` is the live location (path+search) supplied by `LazyPage`.
   * A real route change clears the error so the new page gets a clean
   * attempt; if that page throws too, React's error path immediately
   * re-enters `getDerivedStateFromError`, so a genuinely broken page
   * still shows the card instead of a blank screen. Same key => state is
   * left alone (returning null keeps React from re-rendering for
   * nothing).
   */
  static getDerivedStateFromProps(
    props: { resetKey?: string },
    state: { phase: BoundaryPhase; resetKey?: string },
  ): { phase: BoundaryPhase; resetKey?: string } | null {
    if (state.resetKey === props.resetKey) return null;
    return { phase: 'normal', resetKey: props.resetKey };
  }

  componentDidCatch(error: unknown): void {
    // Automatic recovery is reserved for chunk-shaped errors. A generic
    // render error must not reload the app behind the user's back — it
    // gets the fallback UI with explicit actions instead.
    if (!isChunkLoadError(error) || this.autoReloadStarted) return;
    // First chunk failure in this document: one guarded reload. If the
    // guard is spent this returns false and the notice below renders.
    this.autoReloadStarted = recoverFromChunkError();
  }

  handleManualReload(): void {
    // Explicit user intent bypasses the cooldown — a manual reload also
    // revalidates index.html, so this always offers a real way forward.
    recoverFromChunkError({ force: true });
  }

  render(): React.ReactNode {
    if (this.state.phase === 'normal') return this.props.children;
    if (this.state.phase === 'staleChunk') {
      return <ChunkRecoveryNotice onReload={this.handleManualReload} />;
    }
    return <GenericErrorFallback />;
  }
}

/**
 * Stale-chunk recovery card: compact, in-content (the shell around it
 * stays intact — sidebar/header keep working), bilingual via the
 * shared dictionary.
 */
function ChunkRecoveryNotice({ onReload }: { onReload: () => void }) {
  const t = useBoundaryStrings();
  return (
    <div
      role="alert"
      aria-live="assertive"
      className="mx-auto mt-16 max-w-md rounded-[12px] border border-stone-200 bg-white p-6 text-center shadow-xs"
    >
      <div className="mx-auto mb-4 flex h-11 w-11 items-center justify-center rounded-full bg-amber-50">
        <RefreshCw className="h-5 w-5 text-amber-600" />
      </div>
      <h2 className="text-[11px] font-black uppercase tracking-[0.15em] text-stone-800">
        {t.newVersionTitle}
      </h2>
      <p className="mt-2 text-sm leading-relaxed text-stone-500">{t.newVersionBody}</p>
      <button
        type="button"
        onClick={onReload}
        className="mt-5 inline-flex items-center gap-2 rounded-[10px] bg-stone-900 px-4 py-2 text-[11px] font-black uppercase tracking-[0.12em] text-white transition-colors hover:bg-stone-700"
      >
        <RefreshCw className="h-3.5 w-3.5" />
        {t.reloadNow}
      </button>
    </div>
  );
}

/**
 * Generic runtime-error fallback: a professional dead end that never
 * retries the broken child on its own. Renders FIXED strings only —
 * the thrown error's message/stack never reach the DOM (they can
 * carry sensitive fragments and mean nothing to end users).
 */
function GenericErrorFallback() {
  const t = useBoundaryStrings();
  const navigate = useNavigate();
  const onDashboard = typeof window !== 'undefined' && window.location?.pathname === '/';
  return (
    <div
      role="alert"
      aria-live="assertive"
      className="mx-auto mt-16 max-w-md rounded-[12px] border border-stone-200 bg-white p-6 text-center shadow-xs"
    >
      <div className="mx-auto mb-4 flex h-11 w-11 items-center justify-center rounded-full bg-red-50">
        <AlertTriangle className="h-5 w-5 text-red-600" />
      </div>
      <h2 className="text-[11px] font-black uppercase tracking-[0.15em] text-stone-800">
        {t.somethingWentWrongTitle}
      </h2>
      <p className="mt-2 text-sm leading-relaxed text-stone-500">{t.somethingWentWrongBody}</p>
      <div className="mt-5 flex items-center justify-center gap-3">
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="inline-flex items-center gap-2 rounded-[10px] bg-stone-900 px-4 py-2 text-[11px] font-black uppercase tracking-[0.12em] text-white transition-colors hover:bg-stone-700"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          {t.reloadApplication}
        </button>
        {/* "Go to Dashboard" only helps when the crash happened on another
            page; on the dashboard itself the action would just retry the
            same broken route, so it is hidden there (if practical). */}
        {!onDashboard && (
          <button
            type="button"
            onClick={() => navigate('/', { replace: true })}
            className="inline-flex items-center rounded-[10px] border border-stone-300 px-4 py-2 text-[11px] font-black uppercase tracking-[0.12em] text-stone-700 transition-colors hover:bg-stone-100"
          >
            {t.goDashboard}
          </button>
        )}
      </div>
    </div>
  );
}

export default ChunkErrorBoundary;
