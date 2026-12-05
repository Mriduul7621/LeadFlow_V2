import { DEFAULT_LEAD_STATUSES, DropdownOption } from '../../shared/types';
import { metadataService } from '../../metadata/services/metadataService';
import { registerSessionCacheClearHandler } from '../../shared/api/sessionCache';

/**
 * leadStatusMeta.ts
 * ------------------------------------------------------------------
 * Central place for lead-status color/order/won-lost logic. Lead
 * statuses are admin-configurable (Metadata Engine, type='lead_status'),
 * so this module fetches them once, caches in-memory, and exposes
 * synchronous lookups the UI can call inside render without awaiting -
 * falling back to the original hardcoded defaults until the real data
 * has loaded once, so existing pages never break during the transition.
 */

/**
 * Role Redesign Batch 2 (2026-12-05): the fallback colours now
 * follow the Employee board's Lead Stages legend exactly —
 * New blue #0359B3, Contacted teal #026A8B, Interested olive
 * #978C21, Meeting Fixed orange #F3702B, Meeting Completed
 * purple #7C3AED, Pipeline Locked rust #B45309, Converted green
 * #2E7D46. The five statuses the board's 7-stage legend does not
 * name keep distinct harmonious tones. Admin-configured colours
 * from the Metadata Engine still win at runtime; these are only
 * the pre-load / no-colour fallbacks.
 */
const DEFAULT_COLOR_MAP: Record<string, string> = {
  'New': 'blue',
  'Contacted': 'teal',
  'No Response': 'slate',
  'Busy': 'yellow',
  'Interested': 'olive',
  'Follow-up Set': 'indigo',
  'Meeting Fixed': 'orange',
  'Meeting Completed': 'violet',
  'Proposal Sent': 'cyan',
  'Pipeline Locked': 'amber',
  'Converted': 'green',
  'Not Interested': 'red',
};

const COLOR_CLASS_MAP: Record<string, string> = {
  slate: 'bg-slate-100 text-slate-500 border-slate-200',
  blue: 'bg-blue-100 text-blue-600 border-blue-200',
  amber: 'bg-amber-100 text-amber-700 border-amber-200',
  orange: 'bg-orange-100 text-orange-600 border-orange-200',
  teal: 'bg-teal-100 text-teal-600 border-teal-200',
  indigo: 'bg-indigo-100 text-indigo-600 border-indigo-200',
  purple: 'bg-purple-100 text-purple-600 border-purple-200',
  violet: 'bg-violet-100 text-violet-600 border-violet-200',
  cyan: 'bg-cyan-100 text-cyan-700 border-cyan-200',
  yellow: 'bg-yellow-100 text-yellow-700 border-yellow-200',
  green: 'bg-green-100 text-green-700 border-green-200',
  red: 'bg-red-100 text-red-600 border-red-200',
  // Board olive tint (Interested): #F2F1DC wash, deep-olive text.
  olive: 'bg-[#F2F1DC] text-[#7E771B] border-[#E3E1C0]',
};

/** Board hex per colour name — for bars/charts that need a solid
    fill rather than badge classes (Sales Pipeline stage bars). */
const COLOR_HEX_MAP: Record<string, string> = {
  slate: '#64748B',
  blue: '#0359B3',
  amber: '#B45309',
  orange: '#F3702B',
  teal: '#026A8B',
  indigo: '#4F46E5',
  purple: '#7C3AED',
  violet: '#7C3AED',
  cyan: '#0891B2',
  yellow: '#CA8A04',
  green: '#2E7D46',
  red: '#DC2626',
  olive: '#978C21',
};

let cachedStatuses: DropdownOption[] | null = null;
let loadPromise: Promise<DropdownOption[]> | null = null;

function clearLeadStatusSessionCache(): void {
  cachedStatuses = null;
  loadPromise = null;
}

registerSessionCacheClearHandler(clearLeadStatusSessionCache);

function fallbackList(): DropdownOption[] {
  return DEFAULT_LEAD_STATUSES.map((value, i) => ({
    type: 'FollowUpStatus',
    value,
    label: value,
    status: 'Active' as const,
    sortOrder: i + 1,
    meta: {
      color: DEFAULT_COLOR_MAP[value] || 'slate',
      isWon: value === 'Converted',
      isLost: value === 'Not Interested',
      isTerminal: value === 'Converted' || value === 'Not Interested',
    },
  }));
}

/** Kicks off (and caches) loading the real, admin-configured status list. Call once at app boot / dashboard mount. */
export async function preloadLeadStatuses(): Promise<DropdownOption[]> {
  if (cachedStatuses) return cachedStatuses;
  if (!loadPromise) {
    loadPromise = metadataService.getAllValues('FollowUpStatus').then(values => {
      cachedStatuses = values.length > 0 ? values : fallbackList();
      return cachedStatuses;
    }).catch(() => {
      cachedStatuses = fallbackList();
      return cachedStatuses;
    });
  }
  return loadPromise;
}

/** Synchronous accessor - returns whatever is cached so far (defaults until preload resolves). */
function getStatuses(): DropdownOption[] {
  if (!cachedStatuses) {
    // Kick off a background load for next time, but return defaults now
    // so callers never have to await this inside render logic.
    preloadLeadStatuses();
    return fallbackList();
  }
  return cachedStatuses;
}

export function getLeadStatusMeta(status: string): { color: string; isWon: boolean; isLost: boolean; isTerminal: boolean } {
  const match = getStatuses().find(s => s.value === status);
  const meta = match?.meta || {};
  return {
    color: meta.color || DEFAULT_COLOR_MAP[status] || 'slate',
    isWon: !!meta.isWon,
    isLost: !!meta.isLost,
    isTerminal: !!meta.isTerminal,
  };
}

/** Tailwind badge classes for a given status - drop-in replacement for the old hardcoded switch/case functions. */
export function getLeadStatusColorClasses(status: string): string {
  const { color } = getLeadStatusMeta(status);
  return COLOR_CLASS_MAP[color] || COLOR_CLASS_MAP.slate;
}

/** Solid board hex for a given status (stage bars / charts). */
export function getLeadStatusHex(status: string): string {
  const { color } = getLeadStatusMeta(status);
  return COLOR_HEX_MAP[color] || COLOR_HEX_MAP.slate;
}

/** Numeric pipeline order for sorting (e.g. Kanban columns) - lower = earlier stage. */
export function getLeadStatusOrder(status: string): number {
  const match = getStatuses().find(s => s.value === status);
  return match?.sortOrder ?? 999;
}

export function invalidateLeadStatusCache() {
  cachedStatuses = null;
  loadPromise = null;
}
