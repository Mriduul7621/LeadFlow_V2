import { useEffect, useState, type FormEvent } from 'react';
import { useAuthStore } from '../../auth/store/authStore';
import { userService } from '../../users/services/userService';
import { apiRequest, jsonBody } from '../../shared/api/http';
import {
  disablePushReminders,
  enablePushReminders,
  getPushReminderState,
  type PushReminderState,
} from '../../notifications/services/pushService';
import { toast } from 'sonner';
import { EnterprisePageHeader } from '../../workspace/components/EnterprisePrimitives';
import { UserAvatar } from '../../shared/components/UserAvatar';
import { removeProfilePhoto, uploadProfilePhoto } from '../../shared/profilePhoto';
import { ApiError } from '../../shared/api/http';
import PasswordField from '../../auth/components/PasswordField';
import { checkPasswordAgainstPolicy, fetchPasswordPolicy, passwordPolicyHint, usePasswordPolicy } from '../../auth/services/passwordPolicy';

export default function ProfileSettings() {
  const { user, login, isOfflineMode } = useAuthStore();
  const [name, setName] = useState(user?.name || '');
  const [email, setEmail] = useState(user?.email || '');
  const [phone, setPhone] = useState(user?.phone || user?.contact || '');
  const [savingProfile, setSavingProfile] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);
  const passwordPolicy = usePasswordPolicy();
  const [pushState, setPushState] = useState<PushReminderState | 'loading'>('loading');
  const [pushBusy, setPushBusy] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);

  /**
   * Unified profile photo (Mahadi, 2026-12-06): one photo across
   * Agent Hub, Learning Hub and LeadFlow — uploaded to the shared
   * LH store; device-local fallback until the store is configured.
   */
  const handlePhotoFile = async (file: File) => {
    if (!user) return;
    setPhotoBusy(true);
    try {
      const result = await uploadProfilePhoto(file);
      login(
        { ...user, avatarUrl: result.avatarUrl },
        useAuthStore.getState().token || undefined,
        isOfflineMode,
      );
      toast.success(
        result.central
          ? 'Profile photo updated — it now shows in every app.'
          : 'Photo saved on this device — the shared photo store is not configured yet.',
      );
    } catch (error) {
      toast.error(
        error instanceof ApiError || error instanceof Error
          ? error.message
          : 'Profile photo upload failed.',
      );
    } finally {
      setPhotoBusy(false);
    }
  };

  const handleRemovePhoto = async () => {
    if (!user) return;
    setPhotoBusy(true);
    try {
      await removeProfilePhoto();
      login(
        { ...user, avatarUrl: '' },
        useAuthStore.getState().token || undefined,
        isOfflineMode,
      );
      toast.success('Profile photo removed.');
    } finally {
      setPhotoBusy(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    getPushReminderState()
      .then(state => {
        if (!cancelled) setPushState(state);
      })
      .catch(() => {
        if (!cancelled) setPushState('server-disabled');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const togglePushReminders = async (enabled: boolean) => {
    setPushBusy(true);
    try {
      const next = enabled ? await enablePushReminders() : await disablePushReminders();
      setPushState(next);
      if (enabled && next === 'subscribed') {
        toast.success('Follow-up reminders are on for this device.');
      } else if (enabled && next === 'denied') {
        toast.error('Notifications are blocked in your browser settings for this site.');
      } else if (!enabled && next === 'unsubscribed') {
        toast.success('Follow-up reminders are off for this device.');
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not update reminder settings.');
    } finally {
      setPushBusy(false);
    }
  };

  useEffect(() => {
    setName(user?.name || '');
    setEmail(user?.email || '');
    setPhone(user?.phone || user?.contact || '');
  }, [user?.id, user?.name, user?.email, user?.phone, user?.contact]);

  const saveProfile = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!user) return;
    const cleanName = name.trim();
    const cleanEmail = email.trim().toLowerCase();
    const cleanPhone = phone.trim();
    if (!cleanName) {
      toast.error('Name is required.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      toast.error('Enter a valid email address.');
      return;
    }
    setSavingProfile(true);
    try {
      const updatedUser = await userService.updateOwnProfile({
        name: cleanName,
        email: cleanEmail,
        phone: cleanPhone,
      });
      login(updatedUser, useAuthStore.getState().token || undefined, isOfflineMode);
      toast.success('Profile updated.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not update your profile.');
    } finally {
      setSavingProfile(false);
    }
  };

  const savePassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!user) return;
    if (!currentPassword || !newPassword || !confirmPassword) {
      toast.error('Complete all password fields.');
      return;
    }
    // Password policy mirror; the server enforces the live value.
    const policyCheck = checkPasswordAgainstPolicy(newPassword, await fetchPasswordPolicy());
    if (!policyCheck.ok) {
      toast.error(`${policyCheck.message} ${policyCheck.messageBn}`);
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error('The new passwords do not match.');
      return;
    }
    setSavingPassword(true);
    try {
      const result = await apiRequest<{ token?: string }>('/api/auth/change-password', {
        method: 'POST',
        ...jsonBody({ userId: user.id, currentPassword, newPassword }),
      });
      // Older sessions are revoked server-side; keep this one alive
      // with the fresh token.
      if (result?.token && user) login(user, result.token, isOfflineMode);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      toast.success('Password updated.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not update your password.');
    } finally {
      setSavingPassword(false);
    }
  };

  return (
    <div className="ep-page" style={{ maxWidth: 720 }}>
      <EnterprisePageHeader path="/settings" />

      <section className="ep-card" style={{ marginBottom: 16 }}>
        <div className="ep-cardhead">
          <h3>Profile photo</h3>
        </div>
        <div className="flex items-center gap-4">
          <UserAvatar
            name={user?.name || 'U'}
            employeeId={user?.employeeId}
            avatarUrl={user?.avatarUrl}
            className="ep-avatar"
            style={{ width: 64, height: 64, fontSize: 20 }}
            imgClassName="w-full h-full object-cover rounded-full"
          />
          <div className="flex flex-wrap items-center gap-2">
            <label className="ep-btn ep-btn-primary" style={{ cursor: photoBusy ? 'wait' : 'pointer' }}>
              {photoBusy ? 'Uploading…' : user?.avatarUrl ? 'Change photo' : 'Upload photo'}
              <input
                type="file"
                accept="image/*"
                className="hidden"
                disabled={photoBusy}
                onChange={event => {
                  const file = event.target.files?.[0];
                  if (file) void handlePhotoFile(file);
                  event.target.value = '';
                }}
              />
            </label>
            {user?.avatarUrl ? (
              <button type="button" className="ep-btn" disabled={photoBusy} onClick={() => void handleRemovePhoto()}>
                Remove
              </button>
            ) : null}
          </div>
        </div>
        <p className="mt-3 text-sm text-stone-500">
          One photo for every app — it shows in LeadFlow, Learning Hub and Agent Hub.
        </p>
      </section>

      <section className="ep-card" style={{ marginBottom: 16 }}>
        <div className="ep-cardhead">
          <h3>Personal details</h3>
        </div>
        <form onSubmit={saveProfile} className="space-y-4">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-stone-600">Name</span>
            <input autoComplete="name" value={name} onChange={event => setName(event.target.value)} className="ep-input" required />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-stone-600">Mobile number</span>
            <input type="tel" autoComplete="tel" maxLength={20} value={phone} onChange={event => setPhone(event.target.value)} className="ep-input" />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-stone-600">Email address</span>
            <input type="email" autoComplete="email" value={email} onChange={event => setEmail(event.target.value)} className="ep-input" required />
          </label>
          <button type="submit" disabled={savingProfile} className="ep-btn ep-btn-primary">
            {savingProfile ? 'Saving…' : 'Save changes'}
          </button>
        </form>
      </section>

      <section className="ep-card" style={{ marginBottom: 16 }}>
        <div className="ep-cardhead">
          <h3>Password</h3>
        </div>
        <form onSubmit={savePassword} className="space-y-4">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-stone-600">Current password</span>
            <PasswordField autoComplete="current-password" value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} inputClassName="ep-input" required />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-stone-600">New password</span>
            <PasswordField autoComplete="new-password" value={newPassword} onChange={event => setNewPassword(event.target.value)} inputClassName="ep-input" required />
            <span className="block text-[11px] text-stone-400 font-medium">{passwordPolicyHint(passwordPolicy)}</span>
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-stone-600">Confirm new password</span>
            <PasswordField autoComplete="new-password" value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} inputClassName="ep-input" required />
          </label>
          <button type="submit" disabled={savingPassword} className="ep-btn">
            {savingPassword ? 'Updating…' : 'Update password'}
          </button>
        </form>
      </section>

      <section className="ep-card">
        <div className="ep-cardhead">
          <h3>Follow-up reminders</h3>
        </div>
        <p className="text-sm text-stone-500">
          Get one free push notification on this device each morning with your follow-ups due
          today and overdue. Tapping it opens My Work. Nothing is sent to customers.
        </p>
        <div className="mt-5">
          {pushState === 'loading' ? (
            <p className="text-sm text-stone-500">Checking reminder availability…</p>
          ) : pushState === 'unsupported' ? (
            <p className="text-sm text-stone-500">
              This browser or app does not support push notifications, so reminders are
              unavailable on this device.
            </p>
          ) : pushState === 'server-disabled' ? (
            <p className="text-sm text-stone-500">
              Reminders are not enabled on the server yet, so this device cannot subscribe.
            </p>
          ) : (
            <>
              <label className="flex min-h-11 cursor-pointer items-center gap-3">
                <input
                  type="checkbox"
                  checked={pushState === 'subscribed'}
                  disabled={pushBusy}
                  onChange={event => togglePushReminders(event.target.checked)}
                />
                <span className="text-sm font-medium text-stone-700">
                  Daily follow-up reminder on this device
                </span>
              </label>
              {pushState === 'denied' && (
                <p className="mt-1 text-sm text-stone-500">
                  Notifications are blocked for this site in your browser settings. Allow
                  notifications there, then turn this on again.
                </p>
              )}
              {pushState === 'subscribed' && (
                <p className="mt-1 text-sm text-stone-500">
                  On — you will get one summary each morning when follow-ups are due.
                </p>
              )}
            </>
          )}
        </div>
      </section>
    </div>
  );
}
