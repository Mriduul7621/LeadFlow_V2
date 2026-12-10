import { lazy, Suspense } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Sparkles } from 'lucide-react';
import { useLanguageStore } from '../../../store/languageStore';
import { useEnterpriseDisplayRole } from '../../../layouts/enterpriseDisplayRole';
import { HomeSkeleton } from '../components/EnterprisePrimitives';

/**
 * EnterpriseHome — the root route (Enterprise Preview redesign,
 * 2026-11-19).
 * ------------------------------------------------------------------
 * `/` renders exactly one role overview, chosen by the DISPLAY
 * enterprise role (useEnterpriseDisplayRole): the caller's own
 * derived role — or, for a super admin using the sidebar rolebox,
 * the role being previewed. The preview is display-only (the
 * home's data hooks are still scoped to the real logged-in user).
 * There is no switcher for ordinary users, no landing redirect
 * and no Workbench-first bounce: the role overview IS the landing
 * page, and the Daily Workbench stays one tap away in the sidebar
 * ("Daily Workbench") and in the Team/My-work toggle on the
 * Workbench itself.
 *
 * The four homes are lazy chunks (the route-level code-splitting
 * rule): the shell never downloads a home the caller will not see.
 */

const AdminHome = lazy(() => import('./AdminHome').then(m => ({ default: m.AdminHome })));
const ManagerHome = lazy(() => import('./ManagerHome').then(m => ({ default: m.ManagerHome })));
const TeamLeadHome = lazy(() => import('./TeamLeadHome').then(m => ({ default: m.TeamLeadHome })));
const AgentHome = lazy(() => import('./AgentHome').then(m => ({ default: m.AgentHome })));

export default function EnterpriseHome() {
  const { role, loading } = useEnterpriseDisplayRole();
  const language = useLanguageStore((state) => state.language);

  if (loading) return <HomeSkeleton label="Loading your workspace" />;

  return (
    <>
      {/* Sage (Mahadi 2026-12-10): LeadFlow's own assistant — one
          home entry for every role, above the role overview. */}
      <Link
        to="/sage"
        className="mb-4 flex items-center gap-3 rounded-2xl border border-stone-200 bg-white p-4"
      >
        <span
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white"
          style={{ background: 'linear-gradient(135deg, #978C21, #F37021)' }}
          aria-hidden="true"
        >
          <Sparkles className="h-5 w-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-bold text-stone-900">Sage</span>
          <span className="block truncate text-xs text-stone-500">
            {language === 'bn'
              ? 'লিড, ফলো-আপ, টার্গেট ও টিম নিয়ে জিজ্ঞেস করুন'
              : 'Ask about your leads, follow-ups, target and team'}
          </span>
        </span>
        <ArrowRight className="h-4 w-4 shrink-0 text-stone-400" aria-hidden="true" />
      </Link>
    <Suspense fallback={<HomeSkeleton label="Loading your workspace" />}>
      {role === 'admin' ? (
        <AdminHome />
      ) : role === 'manager' ? (
        <ManagerHome />
      ) : role === 'teamLead' ? (
        <TeamLeadHome />
      ) : (
        <AgentHome />
      )}
    </Suspense>
    </>
  );
}
