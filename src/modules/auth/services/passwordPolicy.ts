import React from 'react';

/**
 * passwordPolicy.ts — client mirror of the server password policy
 * (Mahadi, 2026-12-10: PIN box removed, regular password
 * everywhere; default minimum 6 + capital + small + number, each
 * rule admin-toggleable — on = must include, off = optional).
 *
 * The server is authoritative (GET /api/auth/password-policy for
 * the live rules, enforcement on every password set); this mirror
 * only gives instant feedback naming the unmet rule in EN + BN.
 * Sign-in is NOT policy-checked: an existing credential —
 * including an old 6-digit PIN — still signs in as a password.
 */

export interface PasswordPolicy {
  minLength: number;
  requireUppercase: boolean;
  requireLowercase: boolean;
  requireNumber: boolean;
}

export const DEFAULT_PASSWORD_POLICY: PasswordPolicy = {
  minLength: 6,
  requireUppercase: true,
  requireLowercase: true,
  requireNumber: true,
};

export type PasswordPolicyFailure = 'minLength' | 'uppercase' | 'lowercase' | 'number';

export interface PasswordPolicyCheck {
  ok: boolean;
  failures: PasswordPolicyFailure[];
  message: string;
  messageBn: string;
}

export function checkPasswordAgainstPolicy(password: string, policy: PasswordPolicy): PasswordPolicyCheck {
  const pw = String(password || '');
  const failures: PasswordPolicyFailure[] = [];
  if (pw.length < policy.minLength) failures.push('minLength');
  if (policy.requireUppercase && !/[A-Z]/.test(pw)) failures.push('uppercase');
  if (policy.requireLowercase && !/[a-z]/.test(pw)) failures.push('lowercase');
  if (policy.requireNumber && !/[0-9]/.test(pw)) failures.push('number');
  const en: Record<PasswordPolicyFailure, string> = {
    minLength: `at least ${policy.minLength} characters`,
    uppercase: 'at least one capital letter (A-Z)',
    lowercase: 'at least one small letter (a-z)',
    number: 'at least one number (0-9)',
  };
  const bn: Record<PasswordPolicyFailure, string> = {
    minLength: `কমপক্ষে ${policy.minLength} অক্ষর`,
    uppercase: 'কমপক্ষে একটি বড় হাতের অক্ষর (A-Z)',
    lowercase: 'কমপক্ষে একটি ছোট হাতের অক্ষর (a-z)',
    number: 'কমপক্ষে একটি সংখ্যা (0-9)',
  };
  return {
    ok: failures.length === 0,
    failures,
    message: failures.length ? `Password must have ${failures.map(f => en[f]).join(', ')}.` : '',
    messageBn: failures.length ? `পাসওয়ার্ডে থাকতে হবে ${failures.map(f => bn[f]).join(', ')}।` : '',
  };
}

/** Short rule summary for helper text under a new-password field. */
export function passwordPolicyHint(policy: PasswordPolicy): string {
  const parts = [`at least ${policy.minLength} characters`];
  if (policy.requireUppercase) parts.push('one capital letter');
  if (policy.requireLowercase) parts.push('one small letter');
  if (policy.requireNumber) parts.push('one number');
  return `Use ${parts.join(', ')}.`;
}

let cachedPolicy: PasswordPolicy | null = null;

/** Live policy from the server; code defaults until it answers. */
export async function fetchPasswordPolicy(): Promise<PasswordPolicy> {
  try {
    const res = await fetch('/api/auth/password-policy');
    const body = await res.json().catch(() => null);
    const data = body?.data;
    if (res.ok && data && Number.isFinite(data.minLength)) {
      cachedPolicy = {
        minLength: data.minLength,
        requireUppercase: data.requireUppercase !== false,
        requireLowercase: data.requireLowercase !== false,
        requireNumber: data.requireNumber !== false,
      };
      return cachedPolicy;
    }
  } catch {
    // Offline / cold start: defaults mirror the server default and
    // the server still enforces authoritatively on submit.
  }
  return cachedPolicy ?? { ...DEFAULT_PASSWORD_POLICY };
}

/** React hook: defaults first paint, live policy when it lands. */
export function usePasswordPolicy(): PasswordPolicy {
  const [policy, setPolicy] = React.useState<PasswordPolicy>(
    () => cachedPolicy ?? { ...DEFAULT_PASSWORD_POLICY }
  );
  React.useEffect(() => {
    let cancelled = false;
    void fetchPasswordPolicy().then(p => {
      if (!cancelled) setPolicy(p);
    });
    return () => { cancelled = true; };
  }, []);
  return policy;
}

/**
 * Client-generated temporary password (admin create flows):
 * always satisfies the policy it is given (length at least
 * max(10, minLength), one of each required class guaranteed).
 * The server re-validates on create and flags must-change.
 */
export function generateCompliantTempPassword(policy: PasswordPolicy = DEFAULT_PASSWORD_POLICY): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnpqrstuvwxyz';
  const digits = '23456789';
  const all = upper + lower + digits;
  const pick = (set: string) => set[Math.floor(Math.random() * set.length)];
  const chars: string[] = [];
  if (policy.requireUppercase) chars.push(pick(upper));
  if (policy.requireLowercase) chars.push(pick(lower));
  if (policy.requireNumber) chars.push(pick(digits));
  const size = Math.max(10, policy.minLength);
  while (chars.length < size) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}
