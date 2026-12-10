import React, { Suspense, lazy } from 'react';
import {
  createBrowserRouter,
  RouterProvider,
  Navigate,
  useLocation
} from 'react-router-dom';
import Login from './modules/auth/pages/Login';
const ForgotPassword = lazy(() => import('./modules/auth/pages/ForgotPassword'));
import ProtectedRoute from './modules/auth/components/ProtectedRoute';
import AdminRoute from './modules/auth/components/AdminRoute';
import FeatureGate from './modules/auth/components/FeatureGate';
import { initializeAuthSession } from './modules/auth/services/authFlow';
import { markHubEmbeddedSession } from './modules/auth/services/hubEntry';
import ChunkErrorBoundary from './modules/shared/components/ChunkErrorBoundary';
import { Toaster } from 'sonner';
import { useSessionTimeout } from './modules/shared/hooks/useSessionTimeout';
import { isIntroDone } from './design/introState';
import { registerAppNavigator } from './native/appNavigation';

// Instant-load (Mahadi 2026-12-09): the first-launch intro (409 KB
// of embedded photos) and the app-push cards download only when
// they can actually show — never in every launch's initial bundle.
// The seen-flag check above is a tiny synchronous module.
const IntroFlow = lazy(() => import('./design/IntroFlow'));
const AppPushCards = lazy(() => import('./design/AppPushCards'));

/**
 * Route-level code splitting (Performance Phase 2)
 * ------------------------------------------------------------------
 * Every feature page is loaded with `React.lazy` so the production build
 * emits one chunk per route. The login page and the app shell therefore
 * never download or parse the code of pages the user will not visit
 * (recharts, xlsx, the full calendar, admin tables, ...). Login stays a
 * STATIC import on purpose: it is the only unauthenticated route and it
 * must render without any chunk round-trip.
 *
 * Security is untouched: every authenticated route still renders through
 * the same `ProtectedRoute` gate, and the server still authorizes every
 * API call. Instant-load (Mahadi 2026-12-09) lets that gate paint the
 * shell + this user's own cached data while the session validates in
 * the background (optimistic shell); an invalid session logs out and
 * clears the cache before anything new can load. The gate's children
 * are wrapped in a Suspense
 * boundary that lives INSIDE `AppLayout` - so while a route chunk is
 * streaming in, the sidebar/header stay visible and only the content
 * area shows a compact placeholder. No full-screen spinner per
 * navigation, no route behavior change.
 */
const EnterpriseHome = lazy(() => import('./modules/workspace/pages/EnterpriseHome'));
const LeadGenerate = lazy(() => import('./modules/leads/pages/LeadGenerate'));
const LeadList = lazy(() => import('./modules/leads/pages/LeadList'));
const LeadUpload = lazy(() => import('./modules/leads/pages/LeadUpload'));
const CorporateGroupLead = lazy(() => import('./modules/leads/pages/CorporateGroupLead'));
const TargetsPage = lazy(() => import('./modules/targets/pages/TargetsPage'));
const AllLeads = lazy(() => import('./modules/leads/pages/AllLeads'));
const FollowUpStrategy = lazy(() => import('./modules/leads/pages/FollowUpStrategy'));
const TaskCalendar = lazy(() => import('./modules/auth/pages/TaskCalendar'));
const Activities = lazy(() => import('./modules/leads/pages/Activities'));
const DailyWorkbench = lazy(() => import('./modules/workbench/pages/DailyWorkbench'));
const Lead360 = lazy(() => import('./modules/leads/pages/Lead360'));
const DeleteRequests = lazy(() => import('./modules/leads/pages/DeleteRequests'));
const LeadUpdate = lazy(() => import('./modules/leads/pages/LeadUpdate'));
const UserManagement = lazy(() => import('./modules/users/pages/UserManagement'));
const TeamHierarchy = lazy(() => import('./modules/hierarchy/pages/TeamHierarchy'));
const TeamOverview = lazy(() => import('./modules/team/pages/TeamOverview'));
const TeamKpiDrilldown = lazy(() => import('./modules/team/pages/TeamKpiDrilldown'));
const ExecutionIntelligence = lazy(() => import('./modules/dashboard/pages/ExecutionIntelligence'));
const SelfPerformance = lazy(() => import('./modules/dashboard/pages/SelfPerformance'));
const TeamUserManagement = lazy(() => import('./modules/users/pages/TeamUserManagement'));
const NcpProgress = lazy(() => import('./modules/dashboard/pages/NcpProgress'));
const Settings = lazy(() => import('./modules/settings/pages/Settings'));
const ProfileSettings = lazy(() => import('./modules/settings/pages/ProfileSettings'));
const AdministrationPage = lazy(() => import('./modules/navigation/pages/MorePages').then(module => ({ default: module.AdministrationPage })));
const AuditLogPage = lazy(() => import('./modules/admin/pages/AuditLogPage'));
const NotificationsPage = lazy(() => import('./modules/navigation/pages/MorePages').then(module => ({ default: module.NotificationsPage })));
const HelpPage = lazy(() => import('./modules/navigation/pages/MorePages').then(module => ({ default: module.HelpPage })));
const AboutPage = lazy(() => import('./modules/navigation/pages/MorePages').then(module => ({ default: module.AboutPage })));
const RoadshowPage = lazy(() => import('./modules/roadshows/pages/RoadshowPage'));
const SagePage = lazy(() => import('./modules/sage/pages/SagePage'));
const SalesPipelinePage = lazy(() => import('./modules/dashboard/pages/SalesPipelinePage'));
// Admin-only diagnostics page (its own lazy chunk, like every
// other feature page — see the route map below).
const PerformanceDiagnostics = lazy(() => import('./modules/settings/pages/PerformanceDiagnostics'));

/**
 * Compact content-level fallback for the lazy route pages. Intentionally
 * small (no spinner choreography, no full-screen takeover): it renders in
 * the `<main>` area below the sticky header, so the app shell stays
 * usable while the route chunk loads.
 */
function RouteFallback() {
  return (
    <div className="space-y-4" role="status" aria-label="Loading page">
      <div className="h-9 w-60 bg-stone-100 rounded-[10px] animate-pulse" />
      <div className="h-44 bg-stone-100 rounded-[12px] animate-pulse" />
      <div className="h-28 bg-stone-100 rounded-[12px] animate-pulse" />
    </div>
  );
}

/**
 * One Suspense boundary per route page: suspends only the content area.
 * The boundary is wrapped in ChunkErrorBoundary so that a lazy import
 * failing AFTER a deployment (stale hashed chunk → rejection) recovers
 * with one guarded reload instead of unmounting the app — see
 * modules/shared/components/ChunkErrorBoundary.tsx.
 *
 * `resetKey` (the live location) lets the boundary clear a caught render
 * error when the user navigates away, so one broken page cannot keep the
 * error card on every other route for the rest of the session.
 */
function LazyPage({ page }: { page: React.ReactElement }) {
  const location = useLocation();
  const resetKey = `${location.pathname}${location.search}`;
  return (
    <ChunkErrorBoundary resetKey={resetKey}>
      <Suspense fallback={<RouteFallback />}>{page}</Suspense>
    </ChunkErrorBoundary>
  );
}

const router = createBrowserRouter([
  {
    path: '/login',
    element: <Login />,
  },
  {
    path: '/login/forgot',
    element: <LazyPage page={<ForgotPassword />} />,
  },
  {
    path: '/',
    // Enterprise Preview redesign (2026-11-19): `/` renders the
    // derived role overview (Admin / Manager / Team Lead / Agent).
    // No landing redirect and no Workbench-first bounce any more —
    // the overview IS the landing page, and the Daily Workbench
    // stays one tap away in the sidebar ("Daily Workbench").
    element: <ProtectedRoute><FeatureGate route="/"><LazyPage page={<EnterpriseHome />} /></FeatureGate></ProtectedRoute>,
  },
  {
    // Sales pipeline board — sidebar destination (re-linked by
    // audit Batch 5, 2026-12-04).
    path: '/sales-pipeline',
    element: <ProtectedRoute><FeatureGate route="/sales-pipeline"><LazyPage page={<SalesPipelinePage />} /></FeatureGate></ProtectedRoute>,
  },
  {
    path: '/administration',
    element: <ProtectedRoute><FeatureGate route="/administration"><LazyPage page={<AdminRoute><AdministrationPage /></AdminRoute>} /></FeatureGate></ProtectedRoute>,
  },
  {
    path: '/audit-log',
    element: <ProtectedRoute><FeatureGate route="/audit-log"><LazyPage page={<AdminRoute><AuditLogPage /></AdminRoute>} /></FeatureGate></ProtectedRoute>,
  },
  {
    path: '/notifications',
    element: <ProtectedRoute><FeatureGate route="/notifications"><LazyPage page={<NotificationsPage />} /></FeatureGate></ProtectedRoute>,
  },
  {
    path: '/help',
    element: <ProtectedRoute><FeatureGate route="/help"><LazyPage page={<HelpPage />} /></FeatureGate></ProtectedRoute>,
  },
  {
    path: '/about',
    element: <ProtectedRoute><FeatureGate route="/about"><LazyPage page={<AboutPage />} /></FeatureGate></ProtectedRoute>,
  },
  {
    path: '/roadshows',
    element: <ProtectedRoute><FeatureGate route="/roadshows"><LazyPage page={<RoadshowPage />} /></FeatureGate></ProtectedRoute>,
  },
  {
    // Sage (Mahadi 2026-12-10): LeadFlow's own assistant with its
    // app-wise knowledge base. Every role; embedded Hub mode too
    // (Sage is LeadFlow's own, not Hub-controlled).
    path: '/sage',
    element: <ProtectedRoute><FeatureGate route="/sage"><LazyPage page={<SagePage />} /></FeatureGate></ProtectedRoute>,
  },
  {
    path: '/leads/new',
    element: <ProtectedRoute><FeatureGate route="/leads/new"><LazyPage page={<LeadGenerate />} /></FeatureGate></ProtectedRoute>,  },
  {
    path: '/leads',
    element: <ProtectedRoute><FeatureGate route="/leads"><LazyPage page={<LeadList />} /></FeatureGate></ProtectedRoute>,  },
  {
    // Team Lead My Leads (2026-11-20): own-only list, declared
    // before /leads/:id (react-router ranks static segments
    // above dynamic ones anyway, so /my can never match :id).
    path: '/leads/my',
    element: <ProtectedRoute><FeatureGate route="/leads/my"><LazyPage page={<LeadList scope="my" />} /></FeatureGate></ProtectedRoute>,  },
  {
    // Corporate Group Lead (065): per-company report page, declared
    // before /leads/:id like the other static /leads/* routes.
    path: '/leads/corporate',
    element: <ProtectedRoute><FeatureGate route="/leads/corporate"><LazyPage page={<CorporateGroupLead />} /></FeatureGate></ProtectedRoute>,  },
  {
    // Targets (Phase 3, 2026-12-06): the Manager/Admin set-target
    // screen. The FeatureGate admits Manager + Admin (featureRoute
    // Access); the server re-checks the same gate on every call.
    path: '/targets',
    element: <ProtectedRoute><FeatureGate route="/targets"><LazyPage page={<TargetsPage />} /></FeatureGate></ProtectedRoute>,  },
  {
    path: '/leads/upload',
    element: <ProtectedRoute><FeatureGate route="/leads/upload"><LazyPage page={<LeadUpload />} /></FeatureGate></ProtectedRoute>,  },
  {
    path: '/leads/all',
    element: <ProtectedRoute><FeatureGate route="/leads/all"><LazyPage page={<AllLeads />} /></FeatureGate></ProtectedRoute>,  },
  {
    // Delete-request review (migration 062, 2026-11-20): admin-only
    // review page, declared before /leads/:id like the other static
    // /leads/* routes (react-router ranks static above dynamic
    // anyway, so "delete-requests" can never match :id).
    path: '/leads/delete-requests',
    element: <ProtectedRoute><FeatureGate route="/leads/delete-requests"><LazyPage page={<AdminRoute><DeleteRequests /></AdminRoute>} /></FeatureGate></ProtectedRoute>,
  },
  {
    path: '/follow-up',
    element: <ProtectedRoute><FeatureGate route="/follow-up"><LazyPage page={<FollowUpStrategy />} /></FeatureGate></ProtectedRoute>,  },
  {
    path: '/task-calendar',
    element: <ProtectedRoute><FeatureGate route="/task-calendar"><LazyPage page={<TaskCalendar />} /></FeatureGate></ProtectedRoute>,  },
  {
    path: '/activities',
    element: <ProtectedRoute><FeatureGate route="/activities"><LazyPage page={<Activities />} /></FeatureGate></ProtectedRoute>,  },
  {
    path: '/workbench',
    element: <ProtectedRoute><FeatureGate route="/workbench"><LazyPage page={<DailyWorkbench />} /></FeatureGate></ProtectedRoute>,  },
  {
    path: '/leads/:id/update',
    element: <ProtectedRoute><FeatureGate route="/leads/:id/update"><LazyPage page={<LeadUpdate />} /></FeatureGate></ProtectedRoute>,
  },
  {
    // Lead details edit (2026-11-20): Lead360's Edit button has
    // navigated here since the enterprise merge, but the route did
    // not exist — the catch-all sent the user home. The same form
    // as Add Lead, in edit mode (LeadGenerate detects :id).
    path: '/leads/:id/edit',
    element: <ProtectedRoute><FeatureGate route="/leads/:id/edit"><LazyPage page={<LeadGenerate />} /></FeatureGate></ProtectedRoute>,
  },
  {
    path: '/leads/:id',
    element: <ProtectedRoute><FeatureGate route="/leads/:id"><LazyPage page={<Lead360 />} /></FeatureGate></ProtectedRoute>,  },
  {
    path: '/users',
    element: <ProtectedRoute><FeatureGate route="/users"><LazyPage page={<UserManagement />} /></FeatureGate></ProtectedRoute>,  },
  {
    // Team Lead / Manager User Management (2026-11-20): team list
    // + Employee add, admin-granted via users.add_employee.
    path: '/users/team',
    element: <ProtectedRoute><FeatureGate route="/users/team"><LazyPage page={<TeamUserManagement />} /></FeatureGate></ProtectedRoute>,  },
  {
    path: '/team',
    element: <ProtectedRoute><FeatureGate route="/team"><LazyPage page={<TeamOverview />} /></FeatureGate></ProtectedRoute>,  },
  {
    path: '/team/kpi/:kpi',
    element: <ProtectedRoute><FeatureGate route="/team/kpi/:kpi"><LazyPage page={<TeamKpiDrilldown />} /></FeatureGate></ProtectedRoute>,  },
  {
    path: '/team/organogram',
    element: <ProtectedRoute><FeatureGate route="/team/organogram"><LazyPage page={<TeamHierarchy />} /></FeatureGate></ProtectedRoute>,  },
  {
    path: '/execution-intelligence',
    element: <ProtectedRoute><FeatureGate route="/execution-intelligence"><LazyPage page={<ExecutionIntelligence />} /></FeatureGate></ProtectedRoute>,  },
  {
    // Self Performance / My Performance (2026-11-20): the TL's
    // own performance page (Manager's My Performance too).
    path: '/performance/self',
    element: <ProtectedRoute><FeatureGate route="/performance/self"><LazyPage page={<SelfPerformance />} /></FeatureGate></ProtectedRoute>,  },
  {
    path: '/ncp-progress',
    element: <ProtectedRoute><FeatureGate route="/ncp-progress"><LazyPage page={<NcpProgress />} /></FeatureGate></ProtectedRoute>,  },
  {
    path: '/settings',
    element: <ProtectedRoute><FeatureGate route="/settings"><LazyPage page={<ProfileSettings />} /></FeatureGate></ProtectedRoute>,
  },
  {
    path: '/settings/system',
    element: <ProtectedRoute><FeatureGate route="/settings/system"><LazyPage page={<AdminRoute><Settings /></AdminRoute>} /></FeatureGate></ProtectedRoute>,
  },
  {
    // Fix round (2026-11-19): the CONFIGURATION group's three pages
    // are three distinct routes — each Settings variant shows only
    // its own content. Same gates as /settings/system.
    path: '/settings/status-pipeline',
    element: <ProtectedRoute><FeatureGate route="/settings/status-pipeline"><LazyPage page={<AdminRoute><Settings variant="status-pipeline" /></AdminRoute>} /></FeatureGate></ProtectedRoute>,
  },
  {
    path: '/settings/products-campaigns',
    element: <ProtectedRoute><FeatureGate route="/settings/products-campaigns"><LazyPage page={<AdminRoute><Settings variant="products-campaigns" /></AdminRoute>} /></FeatureGate></ProtectedRoute>,
  },
  {
    // Admin-only mobile diagnostics. Still behind the standard
    // ProtectedRoute gate, plus the ADMIN/SUPERADMIN-only AdminRoute gate
    // (sidebar entry is also admin-only). Client-side only — no new
    // server endpoint exists for this feature.
    path: '/settings/performance-diagnostics',
    element: <ProtectedRoute><FeatureGate route="/settings/performance-diagnostics"><LazyPage page={<AdminRoute><PerformanceDiagnostics /></AdminRoute>} /></FeatureGate></ProtectedRoute>,
  },
  {
    path: '*',
    element: <Navigate to="/" replace />
  }
]);

// FCM push taps navigate from outside React (the tap listener lives
// at module level in src/native/pushNotifications.ts), so the
// router's navigate is registered here once, at module scope.
registerAppNavigator((path: string) => {
  void router.navigate(path);
});

export default function App() {
  // First-launch intro (design system, Mahadi 2026-12-09): shown
  // once after install, before login; completion remembered. A Hub
  // hand-off arrival skips it so SSO lands straight on the
  // dashboard (the intro still shows on the next plain launch).
  const [introDone, setIntroDone] = React.useState<boolean>(() => {
    const params = new URLSearchParams(window.location.search);
    const fragment = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    if (fragment.get('hubToken') || params.get('hub_token')) {
      // Embedded via Agent Hub: session-scoped marker so the
      // download/update cards stay suppressed for this embedded
      // session (Mahadi update policy, 2026-12-09 — Hub owns
      // updating). Set synchronously, before AppPushCards mounts.
      markHubEmbeddedSession();
      return true;
    }
    return isIntroDone();
  });
  // 15-minute idle tracker (it defers itself until auth initialization
  // settles, so a stale localStorage timestamp can never race the startup
  // session validation into a premature logout).
  useSessionTimeout();

  React.useEffect(() => {
    // Deterministic auth initialization: wait for the persisted snapshot to
    // hydrate, confirm the persisted token with PostgreSQL/Supabase, then
    // release the protected routes. Guarded so React StrictMode's double
    // effect run performs exactly one validation request.
    //
    // It never rejects, so `void` cannot create an unhandled rejection.
    void initializeAuthSession();
  }, []);

  if (!introDone) {
    return (
      <Suspense fallback={null}>
        <IntroFlow onDone={() => setIntroDone(true)} />
      </Suspense>
    );
  }

  return (
    <>
      <RouterProvider router={router} />
      <Toaster position="top-right" richColors expand={true} />
      <Suspense fallback={null}>
        <AppPushCards />
      </Suspense>
    </>
  );
}
