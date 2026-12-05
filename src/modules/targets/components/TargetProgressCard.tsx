import { useEffect, useState, type FC } from 'react';
import { loadMyTarget, type MyTargetResponse } from '../services/targetService';
import { money } from '../../workspace/utils/enterpriseData';

/**
 * TargetProgressCard — the Employee home monthly-target card
 * (Phase 3 Targets, 2026-12-06).
 * ------------------------------------------------------------------
 * "{Month} target ৳50,000 · Achieved ৳32,000 (64%)" + progress
 * bar, in the board's card language. Data comes from
 * GET /api/targets/my (server-computed from this month's
 * conversions — nothing is derived or invented here). No target
 * set → the honest "No target set for {month} yet." state (the
 * achieved figure still shows when there is one — it is real
 * either way). A fetch failure hides the card rather than
 * breaking the home (the league table's graceful-degradation
 * precedent); a retry rides the next home load.
 */
export const TargetProgressCard: FC = () => {
  const [data, setData] = useState<MyTargetResponse | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    loadMyTarget()
      .then(res => { if (alive) setData(res); })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, []);

  if (failed) return null;

  const label = data?.label || 'this month';
  const pct = data?.pct ?? null;
  const barPct = pct === null ? 0 : Math.max(0, Math.min(100, pct));

  return (
    <div className="ep-card">
      <div className="ep-cardhead">
        <h3>Monthly target</h3>
        {data && data.target !== null && pct !== null && (
          <span className="ep-pill">{pct}%</span>
        )}
      </div>
      {!data ? (
        <p className="ep-empty">Loading your target…</p>
      ) : data.target === null ? (
        <p className="ep-empty">
          No target set for {label} yet.
          {data.achieved > 0 && (
            <> You have collected {money(data.achieved)} from {data.converted} converted lead{data.converted === 1 ? '' : 's'} this month.</>
          )}
        </p>
      ) : (
        <>
          <p style={{ margin: '2px 0 10px', fontSize: 13, fontWeight: 600 }}>
            {label} target {money(data.target)} · Achieved {money(data.achieved)} ({pct}%)
          </p>
          <div className="ep-health-bar" role="progressbar" aria-valuenow={Math.round(barPct)} aria-valuemin={0} aria-valuemax={100} aria-label={`${label} target progress`}>
            <span style={{ width: `${barPct}%` }} />
          </div>
          <p className="ep-muted" style={{ margin: '8px 0 0' }}>
            {data.converted} converted lead{data.converted === 1 ? '' : 's'} this month
            {data.achieved >= data.target
              ? ' · Target reached'
              : ` · ${money(data.target - data.achieved)} to go`}
          </p>
        </>
      )}
    </div>
  );
};
