import React, { useState, useEffect } from 'react';
import {
  ChevronDown,
  LogOut,
  X,
  Bell,
  Lock,
  WifiOff,

  CircleHelp,
  Info,
  Settings,
  ArrowLeft,
} from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuthStore } from '../modules/auth/store/authStore';
import { AGENT_HUB_HOME_URL, applyHubEntryDom, isHubOwnedPath, readHubEntryClaims, redirectToAgentHubLogin, resolveEmbeddedHubMode, visibleNavItems } from '../modules/auth/services/hubEntry';
import { unregisterPush } from '../native/pushNotifications';
import { SystemNotification, RolePermission } from '../modules/shared/types';
import { cn } from '../lib/utils';
import { notificationService } from '../modules/notifications/services/notificationService';
import { adminService, readCachedRoles } from '../modules/admin/services/adminService';
import { scheduleInstantPrefetch } from '../modules/shared/api/prefetch';
import { userService } from '../modules/users/services/userService';
import { toast } from 'sonner';
import {
  readSessionCache,
  writeSessionCache,
} from '../modules/shared/api/sessionCache';
import { markShellStartupSettled, waitForShellStartup } from '../modules/shared/api/startupPriority';
import { resolveFeatureRouteAccess } from './featureRouteAccess';
import { UserAvatar } from '../modules/shared/components/UserAvatar';
import { buildEnterpriseBottomNavTabs, buildEnterpriseNavGroups, enterpriseActivePath, enterpriseBottomNavActivePath, enterpriseLabelForPath } from './enterpriseNav';
import EnterpriseBottomNav from './EnterpriseBottomNav';
// Sage placement (Mahadi 2026-12-10): side avatar like Agent
// Hub / Learning Hub — never a tile, never a nav entry. Lazy so
// the avatar asset stays out of the entry chunk.
const SageFloatingAvatar = React.lazy(
  () => import('../modules/sage/components/SageFloatingAvatar'),
);
import LanguagePill from '../design/LanguagePill';
import ThemeToggle from '../design/ThemeToggle';
import { ENTERPRISE_ROLE_LABELS, type EnterpriseRole } from './enterpriseRole';
import { useEnterpriseRole } from './useEnterpriseRole';
import {
  canPreviewRoles,
  isPreviewingRole,
  resolveDisplayRole,
  ENTERPRISE_PREVIEW_ROLE_OPTIONS,
} from './enterprisePreview';
import { EnterpriseDisplayRoleProvider } from './enterpriseDisplayRole';
import DhakaClock from './DhakaClock';
import { usePermissions } from '../modules/shared/hooks/usePermissions';
import PasswordField from '../modules/auth/components/PasswordField';
import { checkPasswordAgainstPolicy, fetchPasswordPolicy, passwordPolicyHint, usePasswordPolicy } from '../modules/auth/services/passwordPolicy';

/**
 * AppLayout — the enterprise shell (Enterprise Preview redesign,
 * 2026-11-19).
 * ------------------------------------------------------------------
 * The sample prototype's shell, rebuilt on LeadFlow's real routes
 * and real permissions: a 250px sticky white sidebar (brand block,
 * role-based grouped nav, Help/About footer) and a 70px sticky
 * topbar (breadcrumb, Dhaka clock, notification bell, profile
 * chip). The sidebar is a drawer at <=720px with a hamburger;
 * the old floating nav pill, utility bar and mobile bottom tab
 * bar are retired with it.
 *
 * The sidebar shows exactly ONE role's nav, derived from the
 * caller's real scope and role (useEnterpriseRole) — except for
 * super admins, who may PREVIEW another role's nav + overview
 * from the sidebar rolebox (fix round, 2026-11-19; see
 * enterprisePreview.ts). The preview is display-only: data stays
 * scoped to the real user and page access still enforces real
 * permissions. The preview choice is re-validated against the
 * super-admin check on every render, so a non-super-admin can
 * never switch roles — including through tampered client state.
 * Entries are filtered by the SAME resolvers the router uses
 * (resolveFeatureRouteAccess for the route module + canAccess
 * for the functional permission), so a role that cannot open a
 * page never sees its sidebar entry either.
 *
 * Kept verbatim from the old shell: the forced first-login
 * password reset, the 30-minute session timeout, the notification
 * bell + panel, the offline badge, the roles-matrix load, the
 * drawer lifecycle (back button closes it; no in-drawer close or
 * exit control), and the startup-gate sequencing.
 */

const ROLE_MENU_TTL_MS = 5 * 60 * 1000;
const NOTIFICATION_REFRESH_MS = 60_000;

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { user, logout, token } = useAuthStore();
  const passwordPolicy = usePasswordPolicy();
  // Agent Hub entry (Phase 4): when the session was exchanged from
  // the Hub, profile/settings/user-management belong to the Hub —
  // hide them here and render in the Hub's theme (Addenda 1+3).
  // Standalone entry is untouched.
  const hubClaims = readHubEntryClaims(token);
  // Embedded mode is the session-scoped marker (Mahadi
  // 2026-12-10): a direct standalone open shows profile /
  // settings / user management normally even with a persisted
  // hub-entry token restored; the claim still drives the theme.
  const [hubEntry] = useState(() => resolveEmbeddedHubMode());
  useEffect(() => {
    applyHubEntryDom(hubClaims);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);
  const { canAccess, serverPermissionsSettled } = usePermissions();
  // Super-admin role preview (fix round, 2026-11-19): the role
  // chosen in the sidebar rolebox, or null for the caller's own
  // view. Component state only — never persisted — and the
  // display role is re-derived from the super-admin check on
  // every render (see resolveDisplayRole). Declared before the
  // display-role derivation below (TDZ).
  const [previewRole, setPreviewRole] = useState<EnterpriseRole | null>(null);
  const { role: enterpriseRole, loading: roleLoading, hasSubordinates } = useEnterpriseRole();
  // The role the shell DISPLAYS: the caller's own derived role,
  // unless a super admin is previewing another role (display
  // only — data and route access still use the real user).
  // Re-derived from the super-admin check on every render, so a
  // preview choice made while the role was ADMIN is dropped the
  // moment the caller is not a super admin.
  const canPreview = canPreviewRoles(user?.role);
  const displayRole = resolveDisplayRole({ realRole: enterpriseRole, previewRole, canPreview });
  const isPreviewing = isPreviewingRole({ realRole: enterpriseRole, previewRole, canPreview });
  const location = useLocation();
  const navigate = useNavigate();
  const [notifications, setNotifications] = useState<SystemNotification[]>([]);
  const [isNotifOpen, setIsNotifOpen] = useState(false);
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  // Instant-load: seed from the persisted roles mirror so the nav
  // paints correctly on the first frame; the effect below still
  // revalidates (session-cache TTL rules unchanged).
  const [rolesPermissions, setRolesPermissions] = useState<RolePermission[]>(() => readCachedRoles());
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwResetLoading, setPwResetLoading] = useState(false);
  const refreshNotifsRef = React.useRef<() => void>(() => undefined);
  const [isOffline, setIsOffline] = useState<boolean>(() => typeof navigator !== 'undefined' ? !navigator.onLine : false);

  // Instant-load prefetch: once the role is known, warm the
  // bottom-nav chunks + lead/queue data in idle time, behind the
  // startup gate (see modules/shared/api/prefetch.ts).
  useEffect(() => {
    if (!user || roleLoading) return;
    scheduleInstantPrefetch(user.id, displayRole);
  }, [user, roleLoading, displayRole]);

  useEffect(() => {
    if (!user) return;
    const cacheKey = `roles:${user.id}`;
    const cached = readSessionCache<RolePermission[]>(cacheKey);
    if (cached) setRolesPermissions(cached.value);

    const fetchPerms = async () => {
      try {
        const rp = await adminService.getRoles();
        writeSessionCache(cacheKey, rp);
        setRolesPermissions(rp);
      } catch (err) {
        console.error(err);
      }
    };

    const isFresh = Boolean(cached) && Date.now() - cached!.fetchedAt <= ROLE_MENU_TTL_MS;
    if (!isFresh) void fetchPerms();

    const tick = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      const entry = readSessionCache<RolePermission[]>(cacheKey);
      if (!entry || Date.now() - entry.fetchedAt > ROLE_MENU_TTL_MS) void fetchPerms();
    }, 60_000);

    return () => clearInterval(tick);
  }, [user]);

  useEffect(() => {
    if (!user) return;
    if (!localStorage.getItem('leadflow_last_activity')) {
      localStorage.setItem('leadflow_last_activity', Date.now().toString());
    }
    const checkTimeoutInterval = setInterval(() => {
      const lastActivityStr = localStorage.getItem('leadflow_last_activity');
      if (!lastActivityStr) return;
      const lastActivity = parseInt(lastActivityStr, 10);
      const now = Date.now();
      if (now - lastActivity > 1800000) {
        clearInterval(checkTimeoutInterval);
        toast.error("Session expired due to 30 minutes of inactivity.", {
          duration: 7000,
          id: "session-timeout-toast"
        });
        logout();
        navigate('/login');
      }
    }, 2000);
    let lastWriteTime = 0;
    const handleGesture = () => {
      const now = Date.now();
      if (now - lastWriteTime > 1000) {
        localStorage.setItem('leadflow_last_activity', now.toString());
        lastWriteTime = now;
      }
    };
    const activityEvents = ['mousedown','mousemove','keydown','scroll','touchstart','click'];
    activityEvents.forEach((ev) => window.addEventListener(ev, handleGesture, { passive: true }));
    return () => {
      clearInterval(checkTimeoutInterval);
      activityEvents.forEach((ev) => window.removeEventListener(ev, handleGesture));
    };
  }, [user, logout, navigate]);

  useEffect(() => {
    if (!user) return;
    const cacheKey = `notifications:${user.employeeId || user.id}`;
    const cached = readSessionCache<SystemNotification[]>(cacheKey);
    if (cached) setNotifications(cached.value);
    let stopped = false;
    let inFlight: Promise<void> | null = null;
    const fetchNotifs = (): Promise<void> => {
      if (!inFlight) {
        inFlight = (async () => {
          try {
            const list = await notificationService.getNotifications(user.employeeId);
            if (stopped) return;
            writeSessionCache(cacheKey, list);
            setNotifications(list);
          } catch (err) {
            console.error(err);
          } finally {
            inFlight = null;
          }
        })();
      }
      return inFlight;
    };
    refreshNotifsRef.current = fetchNotifs;
    // Tier 3: do not compete with GET /api/dashboard on first login.
    // Wait on the SHELL gate (not first-dashboard-critical): a first
    // visit to /workbench /users /leads must still fetch the bell, but
    // must not pretend the later first Dashboard KPI already ran.
    // Panel-open and the 60 s refresh still call fetchNotifs directly.
    if (!cached) {
      void waitForShellStartup().then(() => {
        if (stopped) return;
        void fetchNotifs();
      });
    }
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      void fetchNotifs();
    }, NOTIFICATION_REFRESH_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
      refreshNotifsRef.current = () => undefined;
    };
  }, [user]);

  useEffect(() => {
    if (isNotifOpen) void refreshNotifsRef.current();
  }, [isNotifOpen]);

  useEffect(() => {
    // Non-dashboard routes have no KPI request. Release SHELL waiters
    // (notifications / options) so they cannot hang — but do NOT mark
    // first-dashboard-critical. The later first Dashboard load of this
    // session must still sequence GET /api/dashboard ahead of today/
    // upcoming / scheduled.
    if (location.pathname !== '/') markShellStartupSettled();
  }, [location.pathname]);

  /**
   * Mobile drawer lifecycle (the sidebar is a drawer only at
   * <=720px; on desktop it is always visible and this state is
   * inert): it never survives a navigation, it closes on Escape,
   * and while open the page behind it must not scroll.
   *
   * Closing is the BACK BUTTON's job: opening the drawer pushes one history
   * entry (same URL, marker state) so the device/browser back gesture pops
   * that entry and closes the drawer instead of leaving the page. There is
   * deliberately no in-drawer close/exit control. When the user taps a menu
   * item the marker entry stays behind, so back from the destination page
   * lands on the page they opened the drawer from.
   */
  useEffect(() => {
    setIsSidebarOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    const onPopState = () => setIsSidebarOpen(false);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const openSidebar = () => {
    setIsSidebarOpen(true);
    window.history.pushState({ ...(window.history.state || {}), lfSidebar: true }, '');
  };

  const closeSidebar = () => {
    // Pop our own marker entry when it is the current one; popstate then
    // performs the actual close so history stays truthful.
    if (window.history.state?.lfSidebar) {
      window.history.back();
      return;
    }
    setIsSidebarOpen(false);
  };

  useEffect(() => {
    if (!isSidebarOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeSidebar();
    };
    window.addEventListener('keydown', onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSidebarOpen]);

  const syncNotifications = (next: SystemNotification[]) => {
    if (!user) return;
    writeSessionCache(`notifications:${user.employeeId || user.id}`, next);
    setNotifications(next);
  };

  const handleMarkAsRead = async (id: string) => {
    await notificationService.markNotificationAsRead(id);
    syncNotifications(notifications.map(n => n.id === id ? { ...n, read: true } : n));
  };

  /** Notification click: a lead-delete-request notification opens
   *  the admin review page (the lead itself is not the action);
   *  every other notification keeps the lead-list deep link. */
  const handleNotificationClick = (notif: SystemNotification) => {
    handleMarkAsRead(notif.id);
    if (notif.eventType === 'lead-delete-request') {
      navigate('/leads/delete-requests');
    } else if (notif.leadId) {
      navigate(`/leads?leadId=${notif.leadId}`);
    }
    setIsNotifOpen(false);
  };

  const handleMarkAllRead = async () => {
    if (!user) return;
    try {
      await notificationService.markAllNotificationsAsRead(user.employeeId);
      syncNotifications(notifications.map(n => ({ ...n, read: true })));
      toast.success("All notifications marked as read");
    } catch (err) {
      console.error(err);
      toast.error("Failed to mark notifications as read");
    }
  };

  const handleDeleteAll = async () => {
    if (!user) return;
    try {
      await notificationService.deleteAllNotifications(user.employeeId);
      syncNotifications([]);
      toast.success("All notifications deleted successfully");
    } catch (err) {
      console.error(err);
      toast.error("Failed to delete notifications");
    }
  };

  const unreadCount = notifications.filter(n => !n.read).length;

  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  if (!user) return <>{children}</>;

  if (user && user.mustChangePassword) {
    const handleForcedPasswordReset = async (e: React.FormEvent) => {
      e.preventDefault();
      const trimmed = newPassword.trim();
      // Password policy (Mahadi 2026-12-10): regular password
      // only, live admin rules; server enforces authoritatively.
      const policyCheck = checkPasswordAgainstPolicy(trimmed, await fetchPasswordPolicy());
      if (!policyCheck.ok) {
        toast.error(`${policyCheck.message} ${policyCheck.messageBn}`);
        return;
      }
      if (trimmed !== confirmPassword.trim()) {
        toast.error("Confirm password does not match new password.");
        return;
      }
      setPwResetLoading(true);
      try {
        // Dedicated forced first-login flow (POST /api/auth/change-required-password):
        // self-only, no users.edit / admin / Settings capability required. The
        // server returns the authoritative profile with mustChangePassword=false.
        const updatedUser = await userService.changeRequiredPassword(trimmed, currentPassword.trim());
        useAuthStore.getState().setUser(updatedUser);
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
        toast.success("Password updated successfully. Welcome to LeadFlow.");
      } catch (err: any) {
        // Server update failed: keep the modal open and the forced state intact.
        toast.error(err.message || "Failed to update password. Try again.");
      } finally {
        setPwResetLoading(false);
      }
    };

    return (
      <div id="forced_reset_container" className="fixed inset-0 bg-[#FDFBF7] z-50 flex items-center justify-center p-6">
        <div
          className="lf-pop-in max-w-md w-full bg-white border border-stone-200 p-8 rounded-[12px] shadow-xl space-y-6"
        >
          <div className="space-y-2 text-center">
            <div className="mx-auto w-12 h-12 bg-[#978C21]/10 rounded-full flex items-center justify-center text-[#978C21] mb-2">
              <Lock className="w-6 h-6 animate-pulse" />
            </div>
            <h2 className="text-sm font-black uppercase tracking-[0.18em] text-[#978C21]">Set New Password</h2>
            <p className="text-[11px] text-stone-400 font-medium leading-relaxed">
              For security, create a new password before continuing.
            </p>
          </div>

          <form onSubmit={handleForcedPasswordReset} className="space-y-4">
            <div className="space-y-2">
              <label className="text-sm font-medium text-stone-600">Current (Temporary) Password</label>
              <PasswordField
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="The temporary password you signed in with"
                autoComplete="current-password"
                inputClassName="w-full px-4 py-3 bg-[#FFFCF8] border border-stone-200 focus:border-[#978C21] outline-none text-sm rounded-[10px] transition-all"
              />
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium text-stone-600">New Password</label>
              <PasswordField
                required
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Create a new password"
                autoComplete="new-password"
                inputClassName="w-full px-4 py-3 bg-[#FFFCF8] border border-stone-200 focus:border-[#978C21] outline-none text-sm rounded-[10px] transition-all"
              />
              <p className="text-[11px] text-stone-400 font-medium">{passwordPolicyHint(passwordPolicy)}</p>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium text-slate-700">Confirm Password</label>
              <PasswordField
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter new password"
                autoComplete="new-password"
                inputClassName="w-full px-4 py-3 bg-[#FFFCF8] border border-stone-200 focus:border-[#978C21] outline-none text-sm rounded-[10px] transition-all"
              />
            </div>

            <button
              id="submit_forced_reset"
              type="submit"
              disabled={pwResetLoading}
              className="w-full py-4 bg-[#978C21] hover:bg-[#83781C] text-white font-black text-xs uppercase tracking-widest transition-colors shadow-md flex items-center justify-center gap-2 cursor-pointer rounded-[10px]"
            >
              {pwResetLoading ? 'Updating password...' : 'Update Password & Continue'}
            </button>
          </form>

          {/* Logout stays usable even while the forced-change flag is set. */}
          <button
            type="button"
            onClick={() => { void unregisterPush(); logout(); redirectToAgentHubLogin(); }}
            className="w-full text-center text-xs font-medium text-stone-400 hover:text-red-600 transition-colors cursor-pointer"
          >
            Log out
          </button>
        </div>
      </div>
    );
  }

  const userRoleName = user.role || '';
  const userRoleNormalized = userRoleName.toUpperCase();
  const matchedPermission = rolesPermissions.find(rp => rp.roleId === userRoleName || rp.roleId === userRoleNormalized);

  /**
   * Role sidebar contents. Same visibility rule as the router: an
   * entry appears only when BOTH the route module (Feature Access)
   * and its functional `view` permission allow the destination —
   * so the sidebar can never surface a page the user would be
   * bounced out of. While the role is still deriving, no nav
   * renders at all (a skeleton instead): showing the agent nav to
   * a manager for one frame would be a wrong answer, not a loading
   * state.
   */
  const sidebarGroups = roleLoading
    ? []
    : buildEnterpriseNavGroups({
        // The teamLeadAllowed / managerAllowed predicates (Lead
        // Intake, User Management) need the tree fact and the
        // derived enterprise role; roleLoading already waits for
        // the overview, so both are settled whenever the nav
        // renders at all. Route access always uses the REAL role,
        // never the preview.
        canOpen: (route: string) => resolveFeatureRouteAccess(route, userRoleName, matchedPermission, { hasSubordinates, isManager: enterpriseRole === 'manager' }),
        canAccess,
        grantsSettled: serverPermissionsSettled,
        role: displayRole,
      })
        // Hub-entry mode: the Hub owns profile/settings/user
        // management — those destinations leave the nav entirely.
        .map(group => ({ ...group, items: visibleNavItems(group.items, hubEntry) }))
        .filter(group => group.items.length > 0);
  const activePath = enterpriseActivePath(sidebarGroups, location.pathname);
  const crumbLabel = enterpriseLabelForPath(sidebarGroups, location.pathname);
  // Role Redesign Batch 1 (2026-12-05): the boards' mobile header
  // (apptop) carries the page title on the left — the Employee
  // home shows the brand ("LeadFlow"), every other screen its
  // page title. Desktop keeps the breadcrumb below.
  const mobileTitle = displayRole === 'agent' && location.pathname === '/' ? 'LeadFlow' : crumbLabel;

  // The mobile bottom bar: the DISPLAY role's most important pages
  // (Overview first), through the same access predicates as the
  // sidebar — so it follows a super-admin role preview exactly like
  // the sidebar does, and never shows a tab the user cannot open.
  const bottomNavTabs = roleLoading
    ? []
    : buildEnterpriseBottomNavTabs({
        canOpen: (route: string) => resolveFeatureRouteAccess(route, userRoleName, matchedPermission, { hasSubordinates, isManager: enterpriseRole === 'manager' }),
        canAccess,
        grantsSettled: serverPermissionsSettled,
        role: displayRole,
      }).filter(tab => !hubEntry || !isHubOwnedPath(tab.path));
  const bottomNavActivePath = enterpriseBottomNavActivePath(bottomNavTabs, location.pathname);

  const handleLogout = () => {
    // Explicit sign-out: unregister push (the session-null sync must
    // not — it cannot tell sign-out from session expiry, and an
    // expired session keeps its device subscription).
    void unregisterPush();
    logout();
    // Sign-out — standalone or embedded — lands on the Agent Hub
    // login, never the LeadFlow login (Mahadi 2026-12-25).
    // Embedded postMessages the parent Hub to end its session
    // too, with top-level navigation as the fallback.
    redirectToAgentHubLogin();
  };

  return (
    <div className="ep-shell">
      <aside
        id="leadflow-sidebar"
        className={cn('ep-sidebar', isSidebarOpen && 'open')}
        aria-label="Sidebar navigation"
      >
        <div className="ep-brand">
          {/* The original Shanta Life logo (Mahadi, 2026-11-20): the
              enterprise redesign's 'L' monogram tile was replaced —
              the logo was in the sidebar before the redesign. */}
          <img className="ep-logo" src="/shanta-life-logo.png" alt="Shanta Life" />
          <div>
            <strong>LeadFlow</strong>
            <small>Sales workspace</small>
          </div>
        </div>
        {/* Super-admin role preview (fix round, 2026-11-19): the
            sample's sidebar rolebox, restored 1:1. Rendered only
            when the caller passes the super-admin check AND the
            role has finished deriving — never for other users. */}
        {canPreview && !roleLoading && (
          <div className="ep-rolebox">
            <label htmlFor="ep-role-preview">Preview role</label>
            <select
              id="ep-role-preview"
              value={previewRole ?? enterpriseRole}
              onChange={e => setPreviewRole(e.target.value as EnterpriseRole)}
              aria-label="Preview the workspace as another role"
            >
              {ENTERPRISE_PREVIEW_ROLE_OPTIONS.map(role => (
                <option key={role} value={role}>
                  {ENTERPRISE_ROLE_LABELS[role]}
                </option>
              ))}
            </select>
          </div>
        )}
        {roleLoading ? (
          <div className="ep-nav-skeleton" role="status" aria-label="Loading navigation">
            <div className="ep-skeleton-line" />
            <div className="ep-skeleton-line" />
            <div className="ep-skeleton-line" />
            <div className="ep-skeleton-line" />
          </div>
        ) : (
          <nav className="ep-nav" aria-label="Primary navigation">
            {sidebarGroups.map(group => (
              <div key={group.title}>
                <div className="ep-navlabel">{group.title}</div>
                <div className="ep-navgroup">
                  {group.items.map(item => {
                    const active = item.path === activePath;
                    return (
                      <Link
                        key={`${group.title}:${item.path}:${item.label}`}
                        to={item.path}
                        className={cn('ep-navitem', active && 'active')}
                        aria-current={active ? 'page' : undefined}
                      >
                        <span className="ep-navico" aria-hidden="true">
                          <item.icon className="h-[19px] w-[19px]" strokeWidth={1.9} />
                        </span>
                        {item.label}
                      </Link>
                    );
                  })}
                </div>
              </div>
            ))}
            {sidebarGroups.length === 0 && (
              <p className="ep-nav-empty">No pages are enabled for your role.</p>
            )}
          </nav>
        )}
        <div className="ep-sidefoot">
          {hubEntry && (
            <a href={AGENT_HUB_HOME_URL} className="ep-sidefoot-link">
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" /> Back to Agent Hub
            </a>
          )}
          <Link to="/help" className="ep-sidefoot-link">
            <CircleHelp className="h-3.5 w-3.5" aria-hidden="true" /> Help
          </Link>
          <Link to="/about" className="ep-sidefoot-link">
            <Info className="h-3.5 w-3.5" aria-hidden="true" /> About
          </Link>
        </div>
        {/* Sidebar profile (Agent workspace 2026-11-20, extended
            to ALL roles by the Team Lead / Manager / Admin
            workspace: no role has an ACCOUNT group anymore, so
            the profile lives at the sidebar bottom for everyone —
            avatar + name + employee ID, with a settings gear
            beside it. Both lead to /settings, exactly like the
            topbar profile chip; the gear is the explicit settings
            entry, not a sidebar page. The ep-agent-profile class
            names are kept to avoid CSS churn. */}
          <div className="ep-agent-profile">
            {hubEntry ? (
              <span className="ep-agent-profile-who" title={user.name}>
                <UserAvatar
                  name={user.name}
                  employeeId={user.employeeId}
                  avatarUrl={user.avatarUrl}
                  className="ep-avatar"
                />
                <span className="ep-agent-profile-copy">
                  <strong>{user.name}</strong>
                  <small>{user.employeeId || user.role}</small>
                </span>
              </span>
            ) : (
            <Link
              to="/settings"
              className="ep-agent-profile-who"
              aria-label={`${user.name} · Profile`}
              title={user.name}
            >
              <UserAvatar
                name={user.name}
                employeeId={user.employeeId}
                avatarUrl={user.avatarUrl}
                className="ep-avatar"
              />
              <span className="ep-agent-profile-copy">
                <strong>{user.name}</strong>
                <small>{user.employeeId || user.role}</small>
              </span>
            </Link>
            )}
            {!hubEntry && (
              <Link
                to="/settings"
                className="ep-agent-profile-gear"
                aria-label="Settings"
                title="Settings"
              >
                <Settings className="h-[17px] w-[17px]" />
              </Link>
            )}
          </div>
      </aside>
      {isSidebarOpen && (
        <div
          className="ep-sidebar-scrim"
          onClick={closeSidebar}
          aria-hidden="true"
        />
      )}

      <div className="ep-main">
        <header className="ep-topbar">
          <div className="ep-topbar-left">
            {/* Role Redesign Batch 1 (2026-12-05): the boards'
                mobile header is a plain row — page title, bell,
                olive avatar circle — with no hamburger and no
                breadcrumb. The avatar IS the drawer trigger on
                phones (same toggle id + drawer lifecycle as the
                old hamburger); desktop keeps the breadcrumb and
                the always-visible sidebar. */}
            <span className="ep-mobile-title">{mobileTitle}</span>
            <div className="ep-crumb">
              Workspace / <b>{crumbLabel}</b>
            </div>
          </div>
          <div className="ep-topright">
            {isOffline && (
              <span className="ep-offline" role="status" aria-live="polite">
                <WifiOff className="w-3.5 h-3.5" />
                Connection degraded
              </span>
            )}
            <ThemeToggle />
            <LanguagePill />
            <DhakaClock className="ep-topbar-clock" />
            <div className="relative">
              <button
                onClick={() => setIsNotifOpen(!isNotifOpen)}
                className="ep-bell"
                aria-label="Notifications"
                aria-haspopup="dialog"
                aria-expanded={isNotifOpen}
              >
                <Bell className="w-[18px] h-[18px]" />
                {unreadCount > 0 && (
                  <span className="ep-bell-badge">
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                )}
              </button>

              {isNotifOpen && (
                <>
                  <div
                    className="fixed inset-0 z-40"
                    onClick={() => setIsNotifOpen(false)}
                    aria-hidden="true"
                  />
                  <div className="absolute right-0 mt-2 w-[340px] max-w-[92vw] bg-white border border-stone-100 rounded-[12px] shadow-xl py-3 z-50 text-left max-h-[420px] overflow-hidden flex flex-col" role="dialog" aria-label="Notifications">
                    <div className="px-4 py-2.5 border-b border-stone-100 flex justify-between items-center">
                      <span className="text-sm font-bold text-stone-800">Notifications {unreadCount > 0 && `(${unreadCount})`}</span>
                      <button onClick={() => setIsNotifOpen(false)} className="p-1 rounded-full hover:bg-stone-50" aria-label="Close"><X className="w-4 h-4 text-stone-400" /></button>
                    </div>
                    {notifications.length > 0 && (
                      <div className="px-3 py-2 border-b border-stone-50 flex items-center justify-between bg-[#FFFCF8]">
                        <button
                          onClick={(e) => { e.stopPropagation(); handleMarkAllRead(); }}
                          className="text-xs font-semibold text-[#978C21] hover:underline cursor-pointer px-2 py-1 rounded"
                        >
                          Mark All Read
                        </button>
                        <button
                          onClick={(e) => { e.stopPropagation(); handleDeleteAll(); }}
                          className="text-xs font-semibold text-red-600 hover:underline cursor-pointer px-2 py-1 rounded"
                        >
                          Delete All
                        </button>
                      </div>
                    )}

                    <div className="divide-y divide-stone-50 overflow-y-auto flex-1">
                      {notifications.length === 0 ? (
                        <div className="px-4 py-10 text-center">
                          <div className="w-10 h-10 rounded-full bg-stone-50 border border-stone-100 flex items-center justify-center mx-auto mb-3"><Bell className="w-5 h-5 text-stone-300" /></div>
                          <p className="text-sm font-medium text-stone-500">No notifications yet</p>
                        </div>
                      ) : (
                        notifications.map((notif) => (
                          <div
                            key={notif.id}
                            onClick={() => handleNotificationClick(notif)}
                            className={cn(
                              "p-4 hover:bg-stone-50 transition-colors cursor-pointer text-left",
                              !notif.read ? "bg-[#978C21]/[0.06] border-l-[3px] border-l-[#978C21]" : ""
                            )}
                            role="button"
                            tabIndex={0}
                            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleNotificationClick(notif); } }}
                          >
                            <div className="flex justify-between items-start gap-2">
                              <h5 className="text-sm font-semibold text-stone-800 leading-tight">{notif.title}</h5>
                              {!notif.read && <span className="w-2 h-2 rounded-full bg-[#978C21] mt-1.5 shrink-0" aria-label="Unread" />}
                            </div>
                            <p className="text-[13px] text-stone-500 mt-1.5 leading-relaxed line-clamp-2">{notif.message}</p>
                            <span className="text-xs text-stone-400 mt-2 block font-mono">
                              {new Date(notif.date).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
                            </span>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* Mobile avatar (boards' apptop): the olive circle is
                the drawer trigger on phones — same toggle id and
                drawer lifecycle the hamburger carried. Hidden on
                desktop, where the sidebar is always visible and
                the profile chip below carries the avatar. */}
            <button
              type="button"
              id="leadflow-sidebar-toggle"
              className="ep-mobile-avatar"
              aria-label="Menu"
              aria-haspopup="dialog"
              aria-expanded={isSidebarOpen}
              aria-controls="leadflow-sidebar"
              onClick={() => (isSidebarOpen ? closeSidebar() : openSidebar())}
            >
              <UserAvatar
                name={user.name}
                employeeId={user.employeeId}
                avatarUrl={user.avatarUrl}
                className="ep-avatar"
              />
            </button>

            <div className="flex items-center gap-1">
              {/* Profile chip — the sample's avatar + name + role, and
                  the chip itself leads to the Profile page
                  (/settings). Sign-out stays in the menu beside it.
                  Hub-entry mode: the chip is Hub-owned, so it leaves;
                  the user menu (sign-out) stays. */}
              {!hubEntry && (
              <Link
                to="/settings"
                className="ep-profile-chip"
                aria-label={`${user.name} · Profile`}
                title={user.name}
              >
                <UserAvatar
                  name={user.name}
                  employeeId={user.employeeId}
                  avatarUrl={user.avatarUrl}
                  className="ep-avatar"
                />
                <span className="ep-userlabel">
                  <span>{user.name}</span>
                  <small>{roleLoading ? '' : ENTERPRISE_ROLE_LABELS[displayRole]}</small>
                </span>
              </Link>
              )}
              <div className="relative group">
                <button
                  onClick={() => setIsUserMenuOpen((open) => !open)}
                  className="p-1.5 rounded-full hover:bg-stone-50 transition-colors"
                  aria-haspopup="menu"
                  aria-expanded={isUserMenuOpen}
                  aria-label="User menu"
                >
                  <ChevronDown className="w-4 h-4 text-stone-400 group-hover:text-stone-600 transition-colors" />
                </button>
                {isUserMenuOpen && (
                  <button
                    type="button"
                    className="fixed inset-0 z-40 cursor-default"
                    aria-label="Close user menu"
                    onClick={() => setIsUserMenuOpen(false)}
                  />
                )}
                <div className={cn(
                  "absolute right-0 top-[110%] w-64 bg-white rounded-[12px] shadow-xl border border-stone-100 py-2 transition-all duration-150 transform origin-top-right z-50 overflow-hidden",
                  isUserMenuOpen
                    ? "opacity-100 visible"
                    : "opacity-0 invisible group-hover:opacity-100 group-hover:visible group-focus-within:opacity-100 group-focus-within:visible",
                )} role="menu" aria-label="User menu">
                  <div className="px-5 py-4 border-b border-stone-50">
                    <p className="text-xs text-stone-400 font-medium">Logged in as</p>
                    <p className="text-sm text-stone-800 font-bold truncate mt-1">{user.name}</p>
                    <p className="text-xs text-stone-500 mt-1 truncate">{user.email}</p>
                    <span className="inline-flex mt-2 px-2 py-0.5 bg-[#978C21]/10 text-[#978C21] rounded-full text-[11px] font-bold border border-[#978C21]/20">{user.role}</span>
                  </div>
                  {hubEntry && (
                    <a
                      href={AGENT_HUB_HOME_URL}
                      className="w-full px-5 py-3 flex items-center gap-3 text-stone-700 hover:bg-stone-50 text-sm font-semibold transition-colors text-left"
                      role="menuitem"
                    >
                      <ArrowLeft className="w-4 h-4" />
                      Back to Agent Hub
                    </a>
                  )}
                  <button
                    onClick={handleLogout}
                    className="w-full px-5 py-3 flex items-center gap-3 text-red-600 hover:bg-red-50 text-sm font-semibold transition-colors text-left"
                    role="menuitem"
                  >
                    <LogOut className="w-4 h-4" />
                    Logout
                  </button>
                </div>
              </div>
            </div>
          </div>
        </header>

        <main className="ep-content">
          {/* While a super admin previews another role, the banner
              is unmissable and one click returns to the real view.
              Non-super-admins can never reach this branch:
              isPreviewing is false unless canPreview is true. */}
          {isPreviewing && (
            <div className="ep-preview-banner" role="status">
              <span>
                Previewing as {ENTERPRISE_ROLE_LABELS[displayRole]} — display only.
                Your access and data are unchanged.
              </span>
              <button
                type="button"
                className="ep-preview-back"
                onClick={() => setPreviewRole(null)}
              >
                Back to my view
              </button>
            </div>
          )}
          <EnterpriseDisplayRoleProvider
            value={{
              role: displayRole,
              loading: roleLoading,
              isPreviewing,
              realRole: enterpriseRole,
              quickActions: sidebarGroups
                .flatMap(group => group.items)
                .filter(item => item.path !== '/'),
            }}
          >
            {children}
          </EnterpriseDisplayRoleProvider>
        </main>
      </div>
      <EnterpriseBottomNav tabs={bottomNavTabs} activePath={bottomNavActivePath} />
      {/* Sage side avatar — every app page, embedded + standalone;
          AppLayout never wraps login/intro, and the component
          hides itself on /sage. */}
      <React.Suspense fallback={null}>
        <SageFloatingAvatar />
      </React.Suspense>
    </div>
  );
}
