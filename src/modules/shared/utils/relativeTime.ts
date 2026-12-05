/**
 * relativeTime — board-style relative timestamps ("2h ago",
 * "Yesterday", "3d ago") for the Admin board screens (Role
 * Redesign Batch 5: Lead Pool rows, Audit Log rows, Delete
 * Request bylines). Day boundaries are Asia/Dhaka business days;
 * anything a week or older falls back to a short Dhaka date.
 */

function dhakaDayIndex(date: Date): number {
  // Whole Dhaka calendar days since the epoch. Asia/Dhaka is a
  // fixed +06:00 offset (no DST), so shifting by 6h and taking
  // the UTC day number is exact.
  return Math.floor((date.getTime() + 6 * 60 * 60 * 1000) / 86400000);
}

export function relativeTimeLabel(value: string | number | Date | null | undefined, now: Date = new Date()): string {
  if (value === null || value === undefined || value === '') return '—';
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return '—';

  const diffMs = now.getTime() - date.getTime();
  if (diffMs < 60 * 1000) return 'just now';
  if (diffMs < 60 * 60 * 1000) return `${Math.floor(diffMs / 60000)}m ago`;

  const dayDiff = dhakaDayIndex(now) - dhakaDayIndex(date);
  if (dayDiff <= 0) return `${Math.floor(diffMs / 3600000)}h ago`;
  if (dayDiff === 1) return 'Yesterday';
  if (dayDiff < 7) return `${dayDiff}d ago`;

  return date.toLocaleDateString('en-GB', {
    timeZone: 'Asia/Dhaka',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}
