import { useCallback, useEffect, useMemo, useState, type FC } from 'react';
import { toast } from 'sonner';
import { EnterprisePageHeader } from '../../workspace/components/EnterprisePrimitives';
import { money } from '../../workspace/utils/enterpriseData';
import {
  loadTeamTargets,
  setTarget,
  type TeamTargetsResponse,
} from '../services/targetService';

/**
 * TargetsPage — the Manager/Admin set-target screen
 * (Phase 3 Targets, 2026-12-06).
 * ------------------------------------------------------------------
 * One row per person in the caller's scope (the same scoped set
 * the rollup reads): name, achieved so far this month, an amount
 * field and Save. The month picker defaults to the current
 * Dhaka month (the server's period). Saves go through
 * POST /api/targets — the server re-checks the Manager/Admin
 * gate and the scope on every call; this page only renders what
 * the API returns, and row state changes only after the API
 * resolves (no fake-success saves). The person is notified
 * server-side when their target is created or changed.
 */

function shiftPeriod(period: string, delta: number): string {
  const match = /^(\d{4})-(\d{2})$/.exec(period);
  if (!match) return period;
  let y = Number(match[1]);
  let m = Number(match[2]) + delta;
  while (m < 1) { m += 12; y -= 1; }
  while (m > 12) { m -= 12; y += 1; }
  return `${y}-${String(m).padStart(2, '0')}`;
}

function initialsOf(name: string): string {
  return String(name || '?')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(part => part[0])
    .join('')
    .toUpperCase() || '?';
}

const TargetsPage: FC = () => {
  const [period, setPeriod] = useState<string | undefined>(undefined);
  const [data, setData] = useState<TeamTargetsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);

  const load = useCallback(async (p?: string) => {
    try {
      const res = await loadTeamTargets(p);
      setData(res);
      setPeriod(res.period);
      setError(null);
    } catch (err: any) {
      setError(err?.message || 'Targets could not be loaded.');
    }
  }, []);

  useEffect(() => { void load(period); }, [load, period]);

  const rows = useMemo(() => data?.rows || [], [data]);

  const draftFor = (employeeId: string, current: number | null): string => (
    drafts[employeeId] !== undefined ? drafts[employeeId] : (current === null ? '' : String(current))
  );

  const save = async (employeeId: string, name: string, current: number | null) => {
    const raw = draftFor(employeeId, current).trim();
    const amount = Number(raw);
    if (!raw || !Number.isFinite(amount) || amount <= 0) {
      toast.error('Enter a target amount above 0.');
      return;
    }
    setSavingId(employeeId);
    try {
      const res = await setTarget(employeeId, data?.period || period || '', amount);
      if (!res?.success || !res.target) throw new Error('Saving the target failed.');
      // State only after the API resolves — the saved value comes
      // back from the server, never from the draft.
      setData(prev => prev ? {
        ...prev,
        rows: prev.rows.map(r => r.employeeId === employeeId
          ? { ...r, target: res.target!.target, pct: res.target!.target > 0 ? Math.round((r.achieved / res.target!.target) * 1000) / 10 : null }
          : r),
      } : prev);
      setDrafts(prev => {
        const next = { ...prev };
        delete next[employeeId];
        return next;
      });
      toast.success(`${name}'s ${data?.label || ''} target is now ${money(res.target.target)}.`);
    } catch (err: any) {
      toast.error(err?.message || 'Saving the target failed.');
    } finally {
      setSavingId(null);
    }
  };

  return (
    <div className="ep-page">
      <EnterprisePageHeader path="/targets" />

      <div className="ep-card">
        <div className="ep-cardhead">
          <div>
            <h3>{data?.label || 'Monthly targets'}</h3>
            <div className="ep-muted">
              Set a monthly premium target per person. Achieved updates automatically from conversions.
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="ep-btn"
              aria-label="Previous month"
              disabled={!data}
              onClick={() => data && setPeriod(shiftPeriod(data.period, -1))}
            >
              ‹
            </button>
            <button
              type="button"
              className="ep-btn"
              aria-label="Next month"
              disabled={!data}
              onClick={() => data && setPeriod(shiftPeriod(data.period, 1))}
            >
              ›
            </button>
          </div>
        </div>

        {error ? (
          <p className="ep-empty" role="alert">{error}</p>
        ) : data === null ? (
          <p className="ep-empty">Loading targets…</p>
        ) : !data.canSet ? (
          <p className="ep-empty">Only a Manager or Admin can set targets.</p>
        ) : rows.length === 0 ? (
          <p className="ep-empty">No people in your scope yet.</p>
        ) : (
          <div className="ep-tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Employee</th>
                  <th style={{ textAlign: 'center' }}>Achieved</th>
                  <th style={{ textAlign: 'center' }}>Target (৳)</th>
                  <th style={{ textAlign: 'center' }}>Progress</th>
                  <th style={{ textAlign: 'center' }}><span className="sr-only">Save</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map(row => {
                  const draft = draftFor(row.employeeId, row.target);
                  const dirty = draft.trim() !== (row.target === null ? '' : String(row.target));
                  return (
                    <tr key={row.userId}>
                      <td>
                        <span className="ep-person">
                          <span className="ep-miniavatar" aria-hidden="true">{initialsOf(row.name)}</span>
                          <span>
                            <strong>{row.name}</strong>
                            {row.isSelf ? ' (you)' : ''}
                            <span className="ep-cellsub">
                              {row.designation || row.roleName || row.employeeId}
                            </span>
                          </span>
                        </span>
                      </td>
                      <td style={{ textAlign: 'center' }}>{money(row.achieved)}</td>
                      <td style={{ textAlign: 'center' }}>
                        <input
                          className="ep-input"
                          type="number"
                          inputMode="numeric"
                          min={0}
                          value={draft}
                          placeholder="Not set"
                          aria-label={`Target for ${row.name}`}
                          style={{ maxWidth: 130, textAlign: 'right' }}
                          onChange={e => setDrafts(prev => ({ ...prev, [row.employeeId]: e.target.value }))}
                        />
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        {row.pct === null ? <span className="ep-muted">—</span> : `${row.pct}%`}
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        <button
                          type="button"
                          className="ep-btn ep-btn-primary"
                          disabled={!dirty || savingId === row.employeeId}
                          onClick={() => void save(row.employeeId, row.name, row.target)}
                        >
                          {savingId === row.employeeId ? 'Saving…' : 'Save'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export default TargetsPage;
