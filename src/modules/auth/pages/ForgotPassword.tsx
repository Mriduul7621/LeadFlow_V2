import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { ApiError } from '../../shared/api/http';
import LanguagePill from '../../../design/LanguagePill';
import PasswordField from '../components/PasswordField';
import { checkPasswordAgainstPolicy, fetchPasswordPolicy, passwordPolicyHint, usePasswordPolicy } from '../services/passwordPolicy';

/**
 * Forgot password (identity unification, Mahadi 2026-12-09):
 * identifier + date of birth + new password in one step,
 * delegated server-side to the shared LH credential store — the
 * new credential then works in LeadFlow, Learning Hub and Agent
 * Hub alike. DOB enters dd/mm/yyyy (Mahadi date rule) and is
 * checked LH-side only; LeadFlow never stores it. Failure is
 * generic (no enumeration).
 */
export default function ForgotPassword() {
  const navigate = useNavigate();
  const [identifier, setIdentifier] = React.useState('');
  const [dob, setDob] = React.useState('');
  const [newPassword, setNewPassword] = React.useState('');
  const [confirmPassword, setConfirmPassword] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const passwordPolicy = usePasswordPolicy();

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const id = identifier.trim();
    const normalizedId = id.includes('@') ? id.toLowerCase() : id;
    if (!/^\d{2}\/\d{2}\/\d{4}$/.test(dob.trim())) {
      setError('Enter your date of birth as dd/mm/yyyy.');
      return;
    }
    const policyCheck = checkPasswordAgainstPolicy(newPassword, await fetchPasswordPolicy());
    if (!policyCheck.ok) {
      setError(`${policyCheck.message} ${policyCheck.messageBn}`);
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('The new passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: normalizedId, dob: dob.trim(), newPassword }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body?.success === false) {
        throw new ApiError(res.status, body?.message || 'We could not reset the password. Please try again.');
      }
      toast.success('Password reset successfully. Please sign in with your new password.');
      navigate('/login', { replace: true });
    } catch (err) {
      const message = err instanceof ApiError
        ? err.message
        : 'We could not reset the password. Please check your connection and try again.';
      setError(message);
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div id="forgot-password-page-container" className="leadflow-auth-root">
      <section className="leadflow-login-screen lf-rise-in">
        <LanguagePill className="lf-login-lang" />
        <div className="leadflow-login-content">
          <div className="leadflow-login-brand">
            <img src="/icon.svg" alt="" className="leadflow-login-brand-icon" />
            <span>LeadFlow</span>
          </div>
          <div className="leadflow-login-heading">
            <h1>Forgot Password</h1>
            <p>Reset with your ID or email and date of birth. The new password works in every Shanta Life app.</p>
          </div>
          <div className="leadflow-login-form">
            {error && <p className="leadflow-field-error" role="alert">{error}</p>}
            <form onSubmit={onSubmit} className="leadflow-credentials-form" id="forgot-form">
              <div className="leadflow-login-field">
                <label htmlFor="forgot-identifier">Employee ID, FA Code or Email</label>
                <input
                  id="forgot-identifier"
                  type="text"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="Enter your employee ID, FA code or email"
                  autoComplete="username"
                  required
                />
              </div>
              <div className="leadflow-login-field">
                <label htmlFor="forgot-dob">Date of Birth (dd/mm/yyyy)</label>
                <input
                  id="forgot-dob"
                  type="text"
                  inputMode="numeric"
                  value={dob}
                  onChange={(e) => setDob(e.target.value)}
                  placeholder="dd/mm/yyyy"
                  autoComplete="bday"
                  required
                />
              </div>
              <div className="leadflow-login-field">
                <label htmlFor="forgot-new-password">New Password</label>
                <PasswordField
                  id="forgot-new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Create a new password"
                  autoComplete="new-password"
                  required
                />
                <p className="leadflow-field-error" style={{ color: '#8a8378' }}>{passwordPolicyHint(passwordPolicy)}</p>
              </div>
              <div className="leadflow-login-field">
                <label htmlFor="forgot-confirm-password">Confirm New Password</label>
                <PasswordField
                  id="forgot-confirm-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter new password"
                  autoComplete="new-password"
                  required
                />
              </div>
              <button type="submit" disabled={submitting} className="leadflow-login-submit" id="forgot-submit-btn">
                {submitting ? <span className="leadflow-spinner" /> : 'Reset Password'}
              </button>
            </form>
            <p className="leadflow-login-help">
              Remembered it? <Link to="/login">Back to sign in</Link>
            </p>
          </div>
        </div>
        <footer className="leadflow-auth-footer">
          <img src="/shanta-life-logo.png" alt="Shanta Life" className="leadflow-auth-footer-logo" />
          <span>LeadFlow • Shanta Life Insurance PLC</span>
        </footer>
      </section>
    </div>
  );
}
