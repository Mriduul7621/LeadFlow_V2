import { useEffect, useMemo, useState, type FC } from 'react';
import { Link } from 'react-router-dom';
import {
  loadTeamTargets,
  type TeamTargetRow,
  type TeamTargetsResponse,
} from '../services/targetService';
import { money } from '../../workspace/utils/enterpriseData';

/**
 * TargetRollupTable — per-person target vs achieved on the Team
 * Overview home (Phase 3 Targets, 2026-12-06).
 * ------------------------------------------------------------------
 * The leader's monthly-target rollup, directly under the
 * follow-up control table (the two per-person control tables sit
 * together; this is the ONE place the rollup lives). Rows come
 * from GET /api/targets/team — the same scoped people set as the
 * league — and are joined onto the home's display scope exactly
 * like FollowUpLeagueTable, so the table can never name anyone
 * the rest of the home hides.
 *
 * Columns: Employee · Target · Achieved · Progress · Converted.
 * Default sort Progress desc with no-target rows last (they have
 * no honest percentage). The team total comes from the server
 * (scope-wide, not the display slice). "Set targets →" appears
 * only when the server says this caller may set (canSet —
 * Manager/Admin); the set surface itself is the Targets page.
 */

type SortKey = 'name' | 'target' | 'achieved' | 'pct' | 'converted';

interface RollupSort {
  key: SortKey;
  dir: 'asc' | 'desc';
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

function sortRows(rows: TeamTargetRow[], sort: RollupSort): TeamTargetRow[] {
  const dir = sort.dir === 'desc' ? -1 : 1;
  return [...rows].sort((a, b) => {
    if (sort.key === 'name') return dir * a.name.localeCompare(b.name);
    if (sort.key === 'pct') {
      // No-target rows have no percentage — always last, either way.
      if (a.pct === null && b.pct === null) return a.name.localeCompare(b.name);
      if (a.pct === null) return 1;
      if (b.pct === null) return -1;
      return dir * (a.pct - b.pct) || a.name.localeCompare(b.name);
    }
    const av = sort.key === 'target' ? (a.target ?? -1) : a[sort.key];
    const bv = sort.key === 'target' ? (b.target ?? -1) : b[sort.key];
    return dir * (av - bv) || a.name.localeCompare(b.name);
  });
}

interface SortHeaderProps {
  label: string;
  sortKey: SortKey;
  sort: RollupSort;
  onSort: (key: SortKey) => void;
  center?: boolean;
}

const SortHeader: FC<SortHeaderProps> = ({ label, sortKey, sort, onSort, center }) => {
  const active = sort.key === sortKey;
  return (
    <th style={center ? { textAlign: 'center' } : undefined}>
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        aria-label={`Sort by ${label}${active ? ` (${sort.dir === 'desc' ? 'descending' : 'ascending'})` : ''}`}
        style={{
          background: 'none',
          border: 'none',
          padding: 0,
          font: 'inherit',
          color: 'inherit',
          cursor: 'pointer',
          textTransform: 'inherit',
          letterSpacing: 'inherit',
        }}
      >
        {label}
        {active ? (sort.dir === 'desc' ? ' ↓' : ' ↑') : ''}
      </button>
    </th>
  );
};

export interface TargetRollupTableProps {
  /** Employee ids in the home's display scope (scopePeople result). */
  scopeEmployeeIds: Set<string>;
}

export const TargetRollupTable: FC<TargetRollupTableProps> = ({ scopeEmployeeIds }) => {
  const [data, setData] = useState<TeamTargetsResponse | null>(null);
  const [error, setError] = useState(false);
  const [sort, setSort] = useState<RollupSort>({ key: 'pct', dir: 'desc' });

  useEffect(() => {
    let cancelled = false;
    loadTeamTargets()
      .then(res => { if (!cancelled) setData(res); })
      .catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, []);

  const scopedRows = useMemo(() => {
    if (!data) return [];
    return data.rows.filter(r => scopeEmployeeIds.has(String(r.employeeId).toUpperCase()));
  }, [data, scopeEmployeeIds]);

  const sorted = useMemo(() => sortRows(scopedRows, sort), [scopedRows, sort]);

  const onSort = (key: SortKey) => setSort(current => (
    current.key === key
      ? { key, dir: current.dir === 'desc' ? 'asc' : 'desc' }
      : { key, dir: key === 'name' ? 'asc' : 'desc' }
  ));

  const totals = data?.totals;

  return (
    <div className="ep-card ep-tablecard" style={{ marginTop: 18 }}>
      <div className="ep-tablehead">
        <div>
          <h3>Monthly targets{data?.label ? ` · ${data.label}` : ''}</h3>
          <div className="ep-muted">
            Target vs achieved premium · achieved updates automatically from conversions
          </div>
        </div>
        {data?.canSet && (
          <Link className="ep-viewall" to="/targets">Set targets →</Link>
        )}
      </div>
      <div className="ep-tablewrap">
        <table>
          <thead>
            <tr>
              <SortHeader label="Employee" sortKey="name" sort={sort} onSort={onSort} />
              <SortHeader label="Target" sortKey="target" sort={sort} onSort={onSort} center />
              <SortHeader label="Achieved" sortKey="achieved" sort={sort} onSort={onSort} center />
              <SortHeader label="Progress" sortKey="pct" sort={sort} onSort={onSort} center />
              <SortHeader label="Converted" sortKey="converted" sort={sort} onSort={onSort} center />
            </tr>
          </thead>
          <tbody>
            {error ? (
              <tr>
                <td colSpan={5} className="ep-td-empty">Monthly targets could not be loaded.</td>
              </tr>
            ) : data === null ? (
              <tr>
                <td colSpan={5} className="ep-td-empty">Loading monthly targets…</td>
              </tr>
            ) : sorted.length === 0 ? (
              <tr>
                <td colSpan={5} className="ep-td-empty">No people in scope yet.</td>
              </tr>
            ) : (
              <>
                {sorted.map(row => (
                  <tr key={row.userId}>
                    <td>
                      <Link
                        to={`/leads?member=${encodeURIComponent(row.employeeId)}`}
                        className="ep-person"
                        aria-label={`Open ${row.name}'s leads`}
                      >
                        <span className="ep-miniavatar" aria-hidden="true">{initialsOf(row.name)}</span>
                        <span>
                          <strong>{row.name}</strong>
                          {row.isSelf ? ' (you)' : ''}
                          <span className="ep-cellsub">
                            {row.designation || row.roleName || row.employeeId}
                          </span>
                        </span>
                      </Link>
                    </td>
                    <td style={{ textAlign: 'center' }}>
                      {row.target === null ? <span className="ep-muted">Not set</span> : money(row.target)}
                    </td>
                    <td style={{ textAlign: 'center' }}>{money(row.achieved)}</td>
                    <td style={{ textAlign: 'center' }}>
                      {row.pct === null ? <span className="ep-muted">—</span> : `${row.pct}%`}
                    </td>
                    <td style={{ textAlign: 'center' }}>{row.converted}</td>
                  </tr>
                ))}
                {totals && (
                  <tr>
                    <td><strong>Team total</strong></td>
                    <td style={{ textAlign: 'center' }}><strong>{money(totals.target)}</strong></td>
                    <td style={{ textAlign: 'center' }}><strong>{money(totals.achieved)}</strong></td>
                    <td style={{ textAlign: 'center' }}>
                      <strong>{totals.pct === null ? '—' : `${totals.pct}%`}</strong>
                    </td>
                    <td style={{ textAlign: 'center' }}><strong>{totals.converted}</strong></td>
                  </tr>
                )}
              </>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
