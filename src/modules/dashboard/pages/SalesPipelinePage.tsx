import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, RefreshCw, TrendingUp } from 'lucide-react';
import { cn } from '../../../lib/utils';
import { dashboardService, type DashboardMetrics } from '../services/dashboardService';
import LeadQualitySnapshot from '../components/LeadQualitySnapshot';
import NoAccessYet from '../../shared/components/NoAccessYet';
import { EnterprisePageHeader } from '../../workspace/components/EnterprisePrimitives';
import { getLeadStatusHex } from '../../workflow/utils/leadStatusMeta';
import { isForbiddenError } from '../../shared/api/forbidden';

/**
 * SalesPipelinePage — the pipeline board that used to sit on Home.
 * ------------------------------------------------------------------
 * Home now keeps only the personal today/tomorrow work; the pipeline is
 * a destination of its own, reachable from the left sidebar only.
 *
 * Data authority is unchanged: every stage count comes from the SAME
 * server-authoritative GET /api/dashboard payload (PostgreSQL + Dhaka +
 * visibility-scoped). Nothing here is derived from client lead lists and
 * no new endpoint was added, so the page inherits the dashboard's role and
 * data visibility rules exactly.
 *
 * The Lead Quality snapshot moved here from Home (2026-10): it is the same
 * server-computed scope aggregate of that same payload, now shown next to
 * the stage board it explains, instead of on the personal work page.
 */

/**
 * Every canonical status, in pipeline order (Must Batch A,
 * 2026-12-04): the board used to show seven stages, omitting the
 * mid-pipeline "Follow-up Set" and "Proposal Sent" (and No
 * Response / Busy / Not Interested), so the stage counts never
 * summed to the total and the real bottleneck was invisible. All
 * twelve now render — the counts sum to the total exactly (the
 * dashboard payload counts every status, Proposal Sent included).
 */
const PIPELINE_STAGES = [
  'New',
  'Contacted',
  'No Response',
  'Busy',
  'Interested',
  'Follow-up Set',
  'Meeting Fixed',
  'Meeting Completed',
  'Proposal Sent',
  'Pipeline Locked',
  'Converted',
  'Not Interested',
] as const;

const formatCount = (n: number) => Number(n || 0).toLocaleString('en-US');

/**
 * The board's seven-stage funnel (screen 9), in order — the
 * bottleneck is read across these consecutive stages only. The
 * other five statuses are side-states (No Response, Busy,
 * Follow-up Set, Proposal Sent, Not Interested), not funnel steps.
 */
const BOARD_FUNNEL_STAGES = [
  'New',
  'Contacted',
  'Interested',
  'Meeting Fixed',
  'Meeting Completed',
  'Pipeline Locked',
  'Converted',
] as const;

export default function SalesPipelinePage() {
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // F3: a 403 is a permissions gap, not a failure — say so instead of
  // showing a red "try again" card that can never succeed.
  const [forbidden, setForbidden] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setForbidden(false);
    try {
      const data = await dashboardService.getDashboard();
      setMetrics(data);
    } catch (err) {
      if (isForbiddenError(err)) {
        setMetrics(null);
        setForbidden(true);
      } else {
        setError(err instanceof Error ? err.message : 'Could not load the sales pipeline.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const totalLeads = metrics?.totalLeads ?? 0;
  const statusCounts = metrics?.statusCounts ?? {};
  const stages = useMemo(() => PIPELINE_STAGES.map(stage => {
    const count = Number((statusCounts as Record<string, number>)[stage] || 0);
    const pct = totalLeads > 0 ? Math.round((count / totalLeads) * 100) : 0;
    return { stage, count, pct };
  }), [statusCounts, totalLeads]);

  // E9-10 (Batch 2): the board's summary line.
  const convertedCount = Number((statusCounts as Record<string, number>)['Converted'] || 0);
  const convertedPct = totalLeads > 0 ? Math.round((convertedCount / totalLeads) * 100) : 0;
  const maxStageCount = Math.max(0, ...stages.map(s => s.count));

  // E9-11 (Batch 2): the bottleneck — the largest consecutive
  // drop across the board's funnel stages. Honest numbers only;
  // shown only when a real drop exists.
  const bottleneck = useMemo(() => {
    let best: { from: string; to: string; fromCount: number; toCount: number; drop: number } | null = null;
    for (let i = 0; i < BOARD_FUNNEL_STAGES.length - 1; i += 1) {
      const from = BOARD_FUNNEL_STAGES[i];
      const to = BOARD_FUNNEL_STAGES[i + 1];
      const fromCount = Number((statusCounts as Record<string, number>)[from] || 0);
      const toCount = Number((statusCounts as Record<string, number>)[to] || 0);
      const drop = fromCount - toCount;
      if (fromCount > 0 && drop > 0 && (!best || drop > best.drop)) {
        best = { from, to, fromCount, toCount, drop };
      }
    }
    return best;
  }, [statusCounts]);

  return (
    <div className="ep-page">
      {/* E9-1/E9-2 (Batch 2): no BackButton, no total-leads pill
          — the board screen carries neither. */}
      <EnterprisePageHeader
        path="/sales-pipeline"
        actions={(
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="ep-btn"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
            Refresh
          </button>
        )}
      />

      {forbidden ? (
        <NoAccessYet module="the sales pipeline" hint="Pipeline stages come from the dashboard read, which your role cannot see yet." />
      ) : error && (
        <div className="flex items-center justify-between gap-4 rounded-[12px] border border-red-200 bg-red-50 px-5 py-4">
          <div className="flex items-center gap-3 text-red-700">
            <AlertTriangle className="h-5 w-5" />
            <div>
              <p className="text-sm font-semibold">{error}</p>
              <p className="mt-0.5 text-xs text-red-500">Your saved data is unchanged. Please try again.</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            className="ep-btn ep-btn-danger"
          >
            Retry
          </button>
        </div>
      )}

      {forbidden ? null : loading && !metrics ? (
        <div className="ep-card" style={{ marginBottom: 16 }}>
          <div className="ep-stagebar">
            {Array.from({ length: 12 }).map((_, i) => (
              <div key={i} className="ep-stagebar-row">
                <span className="h-3 animate-pulse rounded bg-stone-100" />
                <span className="ep-stagebar-track animate-pulse" />
                <span className="h-3 animate-pulse rounded bg-stone-100" />
              </div>
            ))}
          </div>
        </div>
      ) : (
        <section className="ep-card" style={{ marginBottom: 16 }}>
          <div className="ep-cardhead">
            <h3>Stage board</h3>
            <TrendingUp className="hidden h-5 w-5 shrink-0 text-[#978C21] md:block" />
          </div>
          {/* E9-10 (Batch 2): the board's summary line. */}
          <p className="ep-pipeline-summary">
            <strong>{formatCount(totalLeads)}</strong> leads in pipeline · {convertedPct}% converted
          </p>
          {/* E9-4/E9-5/E9-6/E9-7 (Batch 2): horizontal bars for
              all twelve stages, filled with the board's stage
              colours; no "% of leads" line, no stage-flow text. */}
          <div className="ep-stagebar">
            {stages.map(s => (
              <div key={s.stage} className="ep-stagebar-row">
                <span className="ep-stagebar-label">{s.stage}</span>
                <span className="ep-stagebar-track">
                  <span
                    className="ep-stagebar-fill"
                    style={{
                      display: 'block',
                      width: maxStageCount > 0 ? `${(s.count / maxStageCount) * 100}%` : '0%',
                      background: getLeadStatusHex(s.stage),
                    }}
                  />
                </span>
                <span className="ep-stagebar-value">
                  <strong>{formatCount(s.count)}</strong> · {s.pct}%
                </span>
              </div>
            ))}
          </div>
          {/* E9-11 (Batch 2): the bottleneck, in plain words. */}
          {bottleneck && (
            <div className="ep-bottleneck">
              <AlertTriangle className="h-4 w-4 shrink-0" style={{ marginTop: 1 }} />
              <span>
                <strong>Bottleneck:</strong> {formatCount(bottleneck.fromCount)} in {bottleneck.from}, only{' '}
                {formatCount(bottleneck.toCount)} in {bottleneck.to} — {formatCount(bottleneck.drop)} leads are
                waiting at {bottleneck.from}.
              </span>
            </div>
          )}
        </section>
      )}

      {!loading && <LeadQualitySnapshot quality={metrics?.quality} />}
    </div>
  );
}
