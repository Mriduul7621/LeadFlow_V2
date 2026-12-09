/**
 * HubCredentialService — LeadFlow's client for the LH cross-app
 * credential RPCs (LH migration 0127, CONTRACT.md in
 * lh-cross-app-credential-contract).
 * ------------------------------------------------------------------
 * Mahadi's rule (2026-12-09): one password everywhere; password
 * change/forgot from any app; user created in any app gets role
 * access in all apps. The LH Supabase credential store is the ONE
 * store. LeadFlow delegates verify / change / forgot / provision
 * to the four guarded, service_role-only RPCs — server-side only,
 * never direct table writes (the service-role key bypasses RLS,
 * so the RPCs are the guard), and the key never reaches a browser.
 *
 * Failure posture (fail safe, never lock everyone out): when the
 * RPC layer is unconfigured or unreachable (non-200 / network /
 * timeout — e.g. SQL 0127 not run yet), callers fall back to the
 * flagged local bcrypt path and log it. A handled `ok:false`
 * answer (invalid / locked / inactive) is authoritative and is
 * NEVER bypassed by a local check for unified users.
 *
 * Credential values and DOBs are never logged here.
 */

export interface HubIdentity {
  employee_id: string;
  payroll_employee_id: string | null;
  official_email: string | null;
  name: string;
  mobile: string;
  designation: string | null;
  org_rank: number | null;
  tier_rank: number | null;
  supervisor_id: string | null;
  is_active: boolean;
  is_stub: boolean;
  leadflow_role: string | null;
  agent_hub_role: string | null;
  has_subordinates: boolean;
  roles: string[];
  credential_updated_at: string | null;
}

export type HubRpcResult =
  | { available: true; body: Record<string, any> }
  | { available: false; reason: 'unconfigured' | 'transport' };

const RPC_TIMEOUT_MS = 6000;

let hubFetch: typeof fetch = (...args: Parameters<typeof fetch>) => fetch(...args);
/** Test seam: stub the LH RPC HTTP call. Pass null to restore. */
export function _setHubCredentialFetchForTest(fn: typeof fetch | null): void {
  hubFetch = fn || ((...args: Parameters<typeof fetch>) => fetch(...args));
}

export function hubCredentialConfig(): { url: string; key: string } | null {
  const url = String(process.env.LEARNINGHUB_SUPABASE_URL || '').replace(/\/+$/, '');
  const key = String(process.env.LEARNINGHUB_SERVICE_ROLE_KEY || '');
  return url && key ? { url, key } : null;
}

export function isHubCredentialConfigured(): boolean {
  return hubCredentialConfig() !== null;
}

/**
 * One RPC call. Handled outcomes come back HTTP 200 with
 * `{ok:true|false, code?}`; anything else is transport/config
 * failure and reported as unavailable so the caller can apply
 * the flagged local fallback instead of locking people out.
 */
async function callRpc(fn: string, params: Record<string, unknown>): Promise<HubRpcResult> {
  const cfg = hubCredentialConfig();
  if (!cfg) return { available: false, reason: 'unconfigured' };
  try {
    const res = await hubFetch(`${cfg.url}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: {
        apikey: cfg.key,
        Authorization: `Bearer ${cfg.key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    } as any);
    if (!res.ok) return { available: false, reason: 'transport' };
    const body = await res.json().catch(() => null);
    if (!body || typeof body !== 'object') return { available: false, reason: 'transport' };
    return { available: true, body: body as Record<string, any> };
  } catch {
    return { available: false, reason: 'transport' };
  }
}

/**
 * Identifier normalization for the RPC layer: email is
 * case-insensitive (lowercased); Code / Payroll ID stay exact
 * (trim only) per the contract.
 */
export function normalizeHubIdentifier(identifier: string): string {
  const trimmed = String(identifier || '').trim();
  return trimmed.includes('@') ? trimmed.toLowerCase() : trimmed;
}

export function hubCredentialVerify(identifier: string, credential: string): Promise<HubRpcResult> {
  return callRpc('hub_service_credential_verify', {
    p_identifier: normalizeHubIdentifier(identifier),
    p_credential: credential,
  });
}

export function hubCredentialChange(
  identifier: string,
  current: string,
  newCredential: string
): Promise<HubRpcResult> {
  return callRpc('hub_service_credential_change', {
    p_identifier: normalizeHubIdentifier(identifier),
    p_current: current,
    p_new_credential: newCredential,
  });
}

export function hubCredentialForgot(
  identifier: string,
  dobIso: string,
  newCredential: string
): Promise<HubRpcResult> {
  return callRpc('hub_service_credential_forgot', {
    p_identifier: normalizeHubIdentifier(identifier),
    p_dob: dobIso,
    p_new_credential: newCredential,
  });
}

export interface HubProvisionPerson {
  employee_id?: string;
  payroll_employee_id?: string;
  full_name: string;
  mobile: string;
  designation?: string;
  official_email?: string;
  dob?: string;
  supervisor_id?: string;
  leadflow_role?: string;
  agent_hub_role?: string;
}

export function hubProvisionIdentity(person: HubProvisionPerson): Promise<HubRpcResult> {
  const p_person: Record<string, string> = { full_name: person.full_name, mobile: person.mobile };
  for (const key of [
    'employee_id', 'payroll_employee_id', 'designation', 'official_email',
    'dob', 'supervisor_id', 'leadflow_role', 'agent_hub_role',
  ] as const) {
    const value = String(person[key] || '').trim();
    if (value) p_person[key] = key === 'official_email' ? value.toLowerCase() : value;
  }
  return callRpc('hub_service_provision_identity', { p_person });
}

/**
 * Best-effort provisioning for LeadFlow create paths: a person
 * created in LeadFlow must exist in the shared store so the same
 * credential opens LH / Agent Hub. Never fails the LeadFlow
 * create — the local row stands, the gap is logged (flagged
 * fallback) and a later directory sync / create retry links it
 * (the RPC is idempotent create-or-link).
 */
export async function provisionIdentityBestEffort(
  person: HubProvisionPerson,
  source: string
): Promise<Record<string, any> | null> {
  if (!person.full_name?.trim() || !person.mobile?.trim()) {
    console.warn(`[identity] provision skipped (${source}): name/mobile missing — shared identity not created`);
    return null;
  }
  const result = await hubProvisionIdentity(person);
  if (!result.available) {
    console.warn(`[identity] provision unavailable (${source}, ${(result as { reason?: string }).reason}) — LeadFlow row stands, shared identity pending`);
    return null;
  }
  if (result.body.ok !== true) {
    console.warn(`[identity] provision refused (${source}): ${String(result.body.code || 'unknown')}`);
    return null;
  }
  return result.body;
}
