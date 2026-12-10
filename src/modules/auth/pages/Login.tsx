import React from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import { ShieldCheck } from 'lucide-react';
import { useAuthStore } from '../store/authStore';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { localDb } from '../../../services/localDb';
import { userService } from '../../users/services/userService';
import { ApiError } from '../../shared/api/http';
import { activateSession, exchangeHubToken, loginWithCredentials } from '../services/authFlow';
import { User } from '../../shared/types';
import { preloadLeadStatuses, invalidateLeadStatusCache } from '../../workflow/utils/leadStatusMeta';
import { waitForShellStartup } from '../../shared/api/startupPriority';
import AndroidAppDownloadLink from '../../../native/AndroidAppDownloadLink';
import LanguagePill from '../../../design/LanguagePill';
import { AGENT_HUB_HOME_URL } from '../services/hubEntry';
import PasswordField from '../components/PasswordField';
import { checkPasswordAgainstPolicy, fetchPasswordPolicy, passwordPolicyHint, usePasswordPolicy } from '../services/passwordPolicy';

// Sign-in is never policy-checked (Mahadi 2026-12-10): an existing
// credential — including an old 6-digit one — signs in as a
// regular password. The policy applies when a password is SET.
const loginSchema = z.object({
  username: z.string().min(3, 'Employee ID or FA Code is required'),
  password: z.string().min(1, 'Password is required'),
});

const setupSchema = z.object({
  fullName: z.string().min(3, 'Full name must be at least 3 characters'),
  employeeId: z.string().min(3, 'Employee ID must be at least 3 characters'),
  email: z.string().email('Invalid email address'),
  password: z.string().min(1, 'Password is required'),
  confirmPassword: z.string(),
}).refine((data) => data.password === data.confirmPassword, {
  message: "Passwords don't match",
  path: ["confirmPassword"],
});

// Agent Hub hand-off params (Phase 4): the Hub token rides in the
// URL FRAGMENT (#hubToken=…&theme=…; legacy ?hub_token= accepted).
// Param names via constants: the English-only source guard
// (ui-localization-modernization) scans this file for a bare
// translation call shape, which a literal `params.get('…')` trips.
const HUB_TOKEN_PARAM = 'hub_token';
const HUB_FRAGMENT_TOKEN_PARAM = 'hubToken';
const HUB_THEME_PARAM = 'theme';

export default function Login() {
  const navigate = useNavigate();
  const [showSplash, setShowSplash] = React.useState(true);
  // Agent Hub single sign-in (Phase 4): opened from the Hub with
  // the Hub token in the URL fragment (#hubToken=...&theme=...;
  // legacy ?hub_token= also accepted) — exchanged for a LeadFlow
  // session (server verifies the Hub signature); on any failure
  // fall back to the normal form. Read synchronously on first
  // render so a Hub arrival NEVER flashes the credential form
  // (Mahadi 2026-12-06: the form appeared with browser-autofilled
  // credentials and he had to click Sign In — the exchange must
  // run behind a "Signing you in…" screen and land straight on
  // the dashboard, like the Learning Hub entry).
  const [hubEntry] = React.useState<{ token: string; theme: 'dark' | 'light' } | null>(() => {
    const params = new URLSearchParams(window.location.search);
    // The Hub hands the token over in the URL FRAGMENT
    // (#hubToken=…&theme=…, mirroring the Learning Hub entry) so it
    // never reaches server logs; the legacy ?hub_token= query shape
    // is still accepted. Fragment wins when both are present.
    const fragment = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const hubToken = fragment.get(HUB_FRAGMENT_TOKEN_PARAM) || params.get(HUB_TOKEN_PARAM);
    if (!hubToken) return null;
    const theme =
      (fragment.get(HUB_THEME_PARAM) || params.get(HUB_THEME_PARAM)) === 'light' ? 'light' : 'dark';
    return { token: hubToken, theme };
  });
  const [hubSigningIn, setHubSigningIn] = React.useState(hubEntry !== null);
  const [hubError, setHubError] = React.useState<string | null>(null);
  const hubExchangeStarted = React.useRef(false);
  const [isFirstTimeSetup, setIsFirstTimeSetup] = React.useState(false);
  const [checkingSetup, setCheckingSetup] = React.useState(true);
  const isAuthenticated = useAuthStore(state => state.isAuthenticated);
  const isInitialized = useAuthStore(state => state.isInitialized);

  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm({
    resolver: zodResolver(loginSchema),
  });

  const { register: registerSetup, handleSubmit: handleSetupSubmit, formState: { errors: setupErrors, isSubmitting: isSetupSubmitting } } = useForm({
    resolver: zodResolver(setupSchema),
  });

  const checkUserCount = async () => {
    try {
      const adminExists = await userService.checkAdminExists();
      setIsFirstTimeSetup(!adminExists);
    } catch (err) {
      console.error("Error checking admin existence:", err);
      setIsFirstTimeSetup(false);
      toast.error(
        err instanceof ApiError
          ? err.message
          : 'Could not verify the database. Please check the server configuration and try again.'
      );
    } finally {
      setCheckingSetup(false);
    }
  };

  React.useEffect(() => {
    checkUserCount();
  }, []);

  // Hub entry: exchange the token immediately on mount (once —
  // the ref guard keeps a StrictMode double-mount from exchanging
  // twice), behind the "Signing you in…" screen, and land straight
  // on the dashboard via activateSession. The token is stripped
  // from the URL immediately so it never lingers in history or
  // screenshots. A transient failure (network / 5xx — e.g. a cold
  // start) retries once; a rejected token (400/401) falls back to
  // the normal form with the reason shown inline, never a loop.
  React.useEffect(() => {
    if (!hubEntry || hubExchangeStarted.current) return;
    hubExchangeStarted.current = true;
    const params = new URLSearchParams(window.location.search);
    params.delete(HUB_TOKEN_PARAM);
    params.delete(HUB_THEME_PARAM);
    const query = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}`);
    const attempt = (isRetry: boolean) => {
      exchangeHubToken(hubEntry.token, hubEntry.theme)
        .then(session =>
          activateSession(session, {
            navigate,
            welcome: user => toast.success(`Welcome back, ${user.name}!`),
            afterAuthentication: warmUpAfterAuthentication,
          })
        )
        .catch(err => {
          const status = err instanceof ApiError ? err.status : 0;
          const transient = status === 0 || status >= 500;
          if (!isRetry && transient) {
            window.setTimeout(() => attempt(true), 1500);
            return;
          }
          console.error('Hub sign-in failed:', err);
          // Embedded flow (Mahadi 2026-12-10): never strand the
          // user on a LeadFlow sign-in fail screen — brief notice,
          // then straight back to Agent Hub home (button below for
          // an immediate return). Standalone login is untouched.
          const message =
            err instanceof ApiError
              ? `Hub sign-in failed. ${err.message}`
              : 'Hub sign-in failed.';
          setHubError(message);
          setHubSigningIn(false);
        });
    };
    attempt(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  React.useEffect(() => {
    if (!hubError) return;
    const timer = window.setTimeout(() => {
      window.location.assign(AGENT_HUB_HOME_URL);
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [hubError]);

  React.useEffect(() => {
    const timer = window.setTimeout(() => setShowSplash(false), 1700);
    return () => window.clearTimeout(timer);
  }, []);

  React.useEffect(() => {
    if (isInitialized && isAuthenticated) {
      navigate('/', { replace: true });
    }
  }, [isInitialized, isAuthenticated, navigate]);

  const warmUpAfterAuthentication = (user: User) => {
    localDb.createUser(user);
    invalidateLeadStatusCache();
    // Tier 3: GET /api/options must not join the first-dashboard burst
    // when we land on `/`. If the first protected route is not Dashboard,
    // the shell gate releases so this cannot hang.
    return waitForShellStartup().then(() =>
      preloadLeadStatuses().then(
        () => undefined,
        err => {
          console.warn('[auth] Lead-status preload failed; default statuses stay in use.', err);
        }
      )
    );
  };

  const passwordPolicy = usePasswordPolicy();
  const onSetupSubmit = async (data: any) => {
    const policyCheck = checkPasswordAgainstPolicy(data.password, await fetchPasswordPolicy());
    if (!policyCheck.ok) {
      toast.error(`${policyCheck.message} ${policyCheck.messageBn}`);
      return;
    }
    try {
      const empId = data.employeeId.toUpperCase().trim();
      const session = await userService.bootstrapAdmin({
        fullName: data.fullName,
        employeeId: empId,
        email: data.email.toLowerCase().trim(),
        password: data.password,
      });
      await activateSession(session, {
        navigate,
        welcome: () => toast.success('Super Admin console initialized successfully!'),
        afterAuthentication: warmUpAfterAuthentication,
      });
    } catch (err) {
      console.error("Super Admin setup failed:", err);
      const message =
        err instanceof ApiError
          ? err.message
          : "Failed to setup Super Admin account. Please try again.";
      toast.error(message);
    }
  };

  const onSubmit = async (data: any) => {
    // Email login is case-insensitive (Mahadi 2026-12-09): emails
    // normalize to lowercase; codes keep their existing shape.
    const rawId = String(data.username || '').trim();
    const empId = rawId.includes('@') ? rawId.toLowerCase() : rawId.toUpperCase();
    try {
      const session = await loginWithCredentials(empId, data.password);
      await activateSession(session, {
        navigate,
        welcome: user => toast.success(`Welcome back, ${user.name}!`),
        afterAuthentication: warmUpAfterAuthentication,
      });
    } catch (err) {
      console.error('Login failed:', err);
      const message =
        err instanceof ApiError
          ? err.message
          : 'Login failed. Please check your connection and try again.';
      toast.error(message);
    }
  };

  return (
    <div id="login-page-container" className="leadflow-auth-root">
        {hubSigningIn ? (
          <section key="hub-signing-in" className="leadflow-splash-screen lf-fade-in" aria-label="Signing you in from Agent Hub">
            {/* Hub entry (Mahadi 2026-12-06): while the Hub token
                exchanges, show only this — never the credential
                form. Success navigates straight to the dashboard;
                failure swaps to the normal form with the reason. */}
            <div className="leadflow-splash-brand">
              <img src="/icon.svg" alt="" className="leadflow-splash-icon" />
              <div className="leadflow-wordmark" aria-label="LeadFlow">LeadFlow</div>
              <p className="leadflow-tagline">Signing you in…</p>
              <span className="leadflow-spinner" aria-hidden="true" />
            </div>
            <div className="leadflow-splash-footer">
              <img src="/shanta-life-logo.png" alt="Shanta Life" className="leadflow-splash-footer-logo" />
              <span>Developed by Training &amp; Development Department</span>
            </div>
          </section>
        ) : hubError ? (
          <section key="hub-failed" className="leadflow-splash-screen lf-fade-in" aria-label="Hub sign-in failed">
            <div className="leadflow-splash-brand">
              <img src="/icon.svg" alt="" className="leadflow-splash-icon" />
              <div className="leadflow-wordmark" aria-label="LeadFlow">LeadFlow</div>
              <p className="leadflow-tagline" role="alert">{hubError}</p>
              <p className="leadflow-tagline">Returning to Agent Hub…</p>
              <a href={AGENT_HUB_HOME_URL} className="leadflow-login-submit" style={{ textAlign: 'center', textDecoration: 'none' }}>
                Back to Agent Hub
              </a>
            </div>
            <div className="leadflow-splash-footer">
              <img src="/shanta-life-logo.png" alt="Shanta Life" className="leadflow-splash-footer-logo" />
              <span>Developed by Training &amp; Development Department</span>
            </div>
          </section>
        ) : showSplash ? (
          <section key="splash" className="leadflow-splash-screen lf-fade-in" onClick={() => setShowSplash(false)} aria-label="LeadFlow splash screen">
            {/* Role Redesign Batch 1 (2026-12-05): the boards'
                splash — funnel app icon, plain LeadFlow wordmark,
                CAPTURE • FOLLOW UP • CONVERT tagline, orange rule,
                Shanta Life footer. Click-to-dismiss + the 1.7s
                timer stay (live behaviour the board does not
                depict). */}
            <div className="leadflow-splash-brand">
              <img src="/icon.svg" alt="" className="leadflow-splash-icon" />
              <div className="leadflow-wordmark" aria-label="LeadFlow">LeadFlow</div>
              <p className="leadflow-tagline">CAPTURE • FOLLOW UP • CONVERT</p>
              <span className="leadflow-splash-rule" aria-hidden="true" />
            </div>
            <div className="leadflow-splash-footer">
              <img src="/shanta-life-logo.png" alt="Shanta Life" className="leadflow-splash-footer-logo" />
              <span>Developed by Training &amp; Development Department</span>
            </div>
          </section>
        ) : (
          <section key="login" className="leadflow-login-screen lf-rise-in">
            <LanguagePill className="lf-login-lang" />
            <div className="leadflow-login-content">
              {/* Role Redesign Batch 1 (2026-12-05): the boards'
                  login header — app icon + LeadFlow, top-left. */}
              <div className="leadflow-login-brand">
                <img src="/icon.svg" alt="" className="leadflow-login-brand-icon" />
                <span>LeadFlow</span>
              </div>
              <div className="leadflow-login-heading">
                <h1>{isFirstTimeSetup ? 'Welcome' : 'Welcome Back'}</h1>
                <p>{isFirstTimeSetup ? 'Set up your Lead Management System' : 'Sign in to your Lead Management System'}</p>
              </div>
              <div className="leadflow-login-form">
                {isFirstTimeSetup ? (
                  <form onSubmit={handleSetupSubmit(onSetupSubmit)} className="leadflow-credentials-form">
                    <div className="leadflow-login-field"><label htmlFor="setup-full-name">Full Name</label><input id="setup-full-name" {...registerSetup('fullName')} type="text" placeholder="Enter your full name" autoComplete="name" />{setupErrors.fullName && <p className="leadflow-field-error">{setupErrors.fullName.message as string}</p>}</div>
                    <div className="leadflow-login-field"><label htmlFor="setup-employee-id">Employee ID</label><input id="setup-employee-id" {...registerSetup('employeeId')} type="text" placeholder="Enter your employee ID" autoComplete="off" />{setupErrors.employeeId && <p className="leadflow-field-error">{setupErrors.employeeId.message as string}</p>}</div>
                    <div className="leadflow-login-field"><label htmlFor="setup-email">Email Address</label><input id="setup-email" {...registerSetup('email')} type="email" placeholder="Enter your email address" autoComplete="email" />{setupErrors.email && <p className="leadflow-field-error">{setupErrors.email.message as string}</p>}</div>
                    <div className="leadflow-login-field"><label htmlFor="setup-password">Password</label><PasswordField id="setup-password" {...registerSetup('password')} placeholder="Create a password" autoComplete="new-password" /><p className="leadflow-field-error" style={{ color: '#8a8378' }}>{passwordPolicyHint(passwordPolicy)}</p>{setupErrors.password && <p className="leadflow-field-error">{setupErrors.password.message as string}</p>}</div>
                    <div className="leadflow-login-field"><label htmlFor="setup-confirm-password">Confirm Password</label><PasswordField id="setup-confirm-password" {...registerSetup('confirmPassword')} placeholder="Confirm your password" autoComplete="new-password" />{setupErrors.confirmPassword && <p className="leadflow-field-error">{setupErrors.confirmPassword.message as string}</p>}</div>
                    <button type="submit" disabled={isSetupSubmitting} className="leadflow-login-submit">{isSetupSubmitting ? <span className="leadflow-spinner" /> : <><ShieldCheck size={16} /> Create Admin Account</>}</button>
                  </form>
                ) : (
                  <form onSubmit={handleSubmit(onSubmit)} className="leadflow-credentials-form" id="credential-form">
                    <div className="leadflow-login-field"><label htmlFor="employee-id">Employee ID, FA Code or Email</label><input id="employee-id" {...register('username')} type="text" placeholder="Enter your employee ID, FA code or email" autoComplete="username" />{errors.username && <p className="leadflow-field-error">{errors.username.message as string}</p>}</div>
                    <div className="leadflow-login-field"><label htmlFor="employee-password">Password</label><PasswordField id="employee-password" {...register('password')} placeholder="Enter your password" autoComplete="current-password" />{errors.password && <p className="leadflow-field-error">{errors.password.message as string}</p>}</div>
                    <button type="submit" disabled={isSubmitting || checkingSetup} className="leadflow-login-submit" id="form-submit-btn">{isSubmitting ? <span className="leadflow-spinner" /> : 'Sign In'}</button>
                  </form>
                )}
                {!isFirstTimeSetup && (
                  <p className="leadflow-login-help">
                    <Link to="/login/forgot">Forgot password?</Link>
                  </p>
                )}
                <p className="leadflow-login-help">First time here? Your admin creates your account.</p>
                <AndroidAppDownloadLink />
              </div>
            </div>
            <footer className="leadflow-auth-footer">
              <img src="/shanta-life-logo.png" alt="Shanta Life" className="leadflow-auth-footer-logo" />
              <span>LeadFlow • Shanta Life Insurance PLC</span>
            </footer>
          </section>
        )}
    </div>
  );
}
