import React from 'react';

/**
 * CacheFreshness — the stale-data honesty line (Instant-load,
 * Mahadi 2026-12-09). Surfaces that paint from the persistent cache
 * show when the figures were last server-confirmed ("Updated
 * 10:42 AM") and, while the background revalidation runs, that an
 * update is in flight. Cached numbers are never presented as fresh.
 *
 * Renders nothing when there is no timestamp yet (first-ever load
 * still shows its skeleton, which is its own honesty signal).
 */

export function formatUpdatedTime(epochMs: number): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(epochMs));
}

export function CacheFreshness({
  updatedAt,
  refreshing,
}: {
  updatedAt: number | null;
  refreshing?: boolean;
}) {
  if (!updatedAt) return null;
  return (
    <p
      className="ep-muted"
      role="status"
      aria-label={refreshing ? 'Updating data' : `Data updated at ${formatUpdatedTime(updatedAt)}`}
      style={{ fontSize: 11, margin: '0 0 10px', display: 'flex', alignItems: 'center', gap: 6 }}
    >
      <span
        aria-hidden="true"
        style={{
          width: 7,
          height: 7,
          borderRadius: '50%',
          background: refreshing ? '#F37021' : '#978C21',
          display: 'inline-block',
          flexShrink: 0,
        }}
      />
      {refreshing ? 'Updating…' : `Updated ${formatUpdatedTime(updatedAt)}`}
    </p>
  );
}
