/**
 * Unified profile photo (Mahadi, 2026-12-06): ONE photo across all
 * apps — Agent Hub, Learning Hub and LeadFlow (standalone entry
 * included). The central store is the Learning Hub Supabase Storage
 * bucket `avatars`, one object per person at the fixed key
 * `<employee_id>/avatar.jpg` (LH 0033 system; the LH employees
 * table stores the public URL in `avatar_url`).
 *
 * Display resolution order:
 *   1. the person's stored `avatarUrl` (LeadFlow profile_photo —
 *      after a central upload this IS the LH public URL; legacy
 *      data-URL avatars keep working);
 *   2. the LH convention URL built from the employeeId, when the
 *      base is configured (`VITE_LH_AVATAR_BASE_URL`, e.g.
 *      https://<lh-project>.supabase.co/storage/v1/object/public);
 *   3. initials (the component falls back on image error too, so a
 *      person with no central photo yet shows initials, never a
 *      broken image).
 */
export function lhAvatarUrl(employeeId: string | null | undefined): string {
  const base = String(import.meta.env?.VITE_LH_AVATAR_BASE_URL || '').replace(/\/+$/, '');
  const id = String(employeeId || '').trim();
  if (!base || !id) return '';
  return `${base}/avatars/${encodeURIComponent(id)}/avatar.jpg`;
}

export function resolveAvatarUrl(person: {
  avatarUrl?: string | null;
  employeeId?: string | null;
}): string {
  const stored = String(person?.avatarUrl || '').trim();
  if (stored) return stored;
  return lhAvatarUrl(person?.employeeId);
}

export function initialsOf(name: string | null | undefined): string {
  return (
    String(name || '?')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map(part => part[0])
      .join('')
      .toUpperCase() || '?'
  );
}
