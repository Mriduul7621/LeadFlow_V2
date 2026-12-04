/**
 * leadAging.ts — next-action + last-activity aging for the lead list
 * (Must Batch A, 2026-12-04, product review Must #5).
 * ------------------------------------------------------------------
 * Pure helpers over the fields the list payload already carries
 * (mapLeadRow): `nextFollowUpDate` (next_follow_up_at),
 * `lastFollowUpDate` (last_contacted_at), `statusHistory[].date`,
 * `creationDate` / `timestamp`. No new server field, no schema
 * change — the list was simply not showing time.
 *
 * "Last activity" is the latest real touch the payload records:
 * the last logged follow-up (lastFollowUpDate) or the newest
 * status-history entry, whichever is later. A lead never touched
 * falls back to its creation instant — for an untouched lead, age
 * IS its staleness. `timestamp` (updated_at) is deliberately not
 * used as the primary signal: any edit bumps it, so it would call
 * a typo fix "activity".
 *
 * Day counts are Dhaka calendar days (dhakaDayStartMs boundaries),
 * matching every other "today" definition in the app.
 */

import type { Lead } from '../../shared/types';
import { dhakaDayStartMs, formatDhakaShort } from '../../workspace/utils/enterpriseData';

const DAY_MS = 24 * 3600 * 1000;

function parseMs(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const ms = new Date(raw).getTime();
  return Number.isNaN(ms) ? null : ms;
}

/** The scheduled next-follow-up instant, or null when none is set. */
export function nextFollowUpMs(lead: Lead): number | null {
  return parseMs(lead.nextFollowUpDate);
}

/**
 * The last real activity instant on a lead: max(last follow-up,
 * newest status-history entry), falling back to creation. Null
 * only when the payload carries no parseable date at all.
 */
export function lastActivityMs(lead: Lead): number | null {
  let latest: number | null = parseMs(lead.lastFollowUpDate);
  for (const entry of lead.statusHistory || []) {
    const ms = parseMs(entry?.date);
    if (ms !== null && (latest === null || ms > latest)) latest = ms;
  }
  if (latest !== null) return latest;
  return parseMs(lead.creationDate) ?? parseMs(lead.timestamp);
}

/** Whole Dhaka calendar days between an instant and now (>= 0). */
export function dhakaDaysSince(ms: number, now: Date = new Date()): number {
  const diff = dhakaDayStartMs(now) - dhakaDayStartMs(new Date(ms));
  return Math.max(0, Math.round(diff / DAY_MS));
}

/**
 * Compact staleness label for the list sub-line: "Active today",
 * "Active 3d ago", or '' when no activity date is knowable.
 */
export function lastActivityLabel(lead: Lead, now: Date = new Date()): string {
  const ms = lastActivityMs(lead);
  if (ms === null) return '';
  const days = dhakaDaysSince(ms, now);
  return days === 0 ? 'Active today' : `Active ${days}d ago`;
}

/**
 * The next-follow-up cell text: the Dhaka short date when one is
 * set, else null (the caller renders its own "No date" flag, which
 * differs for terminal leads).
 */
export function nextFollowUpDateLabel(lead: Lead): string | null {
  const ms = nextFollowUpMs(lead);
  if (ms === null) return null;
  return formatDhakaShort(new Date(ms).toISOString());
}
