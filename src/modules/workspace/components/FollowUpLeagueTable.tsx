import { useEffect, useMemo, useState, type FC } from 'react';
import { Link } from 'react-router-dom';
import {
  loadFollowUpLeague,
  type FollowUpLeagueRow,
} from '../../team/services/followUpLeagueService';
import {
  DEFAULT_LEAGUE_SORT,
  leagueBucketUrl,
  leagueMemberUrl,
  nextLeagueSort,
  sortLeagueRows,
  type LeagueSort,
  type LeagueSortKey,
} from '../utils/followUpLeague';

/**
 * FollowUpLeagueTable — per-agent follow-up control table
 * (Must Batch B, 2026-12-04, product review Must #3).
 * ------------------------------------------------------------------
 * The leader's morning instrument on the Team Overview home: one
 * row per agent in scope with Overdue / Due today / No next date /
 * Untouched 7d+ / Converted (this month) counts — names, not
 * percentages. Counts come from GET /api/team/follow-up-league
 * (server-aggregated, scope-identical to the overview roster);
 * rows are joined onto the home's already-scoped `people` so the
 * table can never name anyone the rest of the home hides.
 *
 * Sortable columns (default Overdue desc). Every non-zero count
 * links to the exact list it counted (Queue bucket + assignee, or
 * the LeadList member filter). The table scrolls inside its card
 * on phones (ep-tablewrap) — never the page.
 */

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

interface CountCellProps {
  value: number;
  to: string;
  warn?: boolean;
}

const CountCell: FC<CountCellProps> = ({ value, to, warn }) => (
  <td style={{ textAlign: 'center' }}>
    {value > 0 ? (
      <Link to={to} className={warn ? 'ep-pill warn' : 'ep-teamlink'} aria-label={`${value} leads`}>
        {value}
      </Link>
    ) : (
      <span className="ep-muted">0</span>
    )}
  </td>
);

interface SortHeaderProps {
  label: string;
  sortKey: LeagueSortKey;
  sort: LeagueSort;
  onSort: (key: LeagueSortKey) => void;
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

export interface FollowUpLeagueTableProps {
  /** Employee ids in the home's display scope (scopePeople result). */
  scopeEmployeeIds: Set<string>;
}

export const FollowUpLeagueTable: FC<FollowUpLeagueTableProps> = ({ scopeEmployeeIds }) => {
  const [rows, setRows] = useState<FollowUpLeagueRow[] | null>(null);
  const [error, setError] = useState(false);
  const [sort, setSort] = useState<LeagueSort>(DEFAULT_LEAGUE_SORT);

  useEffect(() => {
    let cancelled = false;
    loadFollowUpLeague()
      .then(res => {
        if (!cancelled) setRows(res.rows);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const scopedRows = useMemo(() => {
    if (!rows) return [];
    return rows.filter(r => scopeEmployeeIds.has(String(r.employeeId).toUpperCase()));
  }, [rows, scopeEmployeeIds]);

  const sorted = useMemo(() => sortLeagueRows(scopedRows, sort), [scopedRows, sort]);

  const onSort = (key: LeagueSortKey) => setSort(current => nextLeagueSort(current, key));

  return (
    <div className="ep-card ep-tablecard" style={{ marginTop: 18 }}>
      <div className="ep-tablehead">
        <div>
          <h3>Follow-up control</h3>
          <div className="ep-muted">
            Per agent · overdue first · click a count to open that agent&apos;s leads
          </div>
        </div>
        <Link className="ep-viewall" to="/follow-up">Open the queue →</Link>
      </div>
      <div className="ep-tablewrap">
        <table>
          <thead>
            <tr>
              <SortHeader label="Employee" sortKey="name" sort={sort} onSort={onSort} />
              <SortHeader label="Overdue" sortKey="overdue" sort={sort} onSort={onSort} center />
              <SortHeader label="Due today" sortKey="dueToday" sort={sort} onSort={onSort} center />
              <SortHeader label="No next date" sortKey="noNextDate" sort={sort} onSort={onSort} center />
              <SortHeader label="Untouched 7d+" sortKey="untouched7d" sort={sort} onSort={onSort} center />
              <SortHeader label="Converted (month)" sortKey="convertedThisMonth" sort={sort} onSort={onSort} center />
            </tr>
          </thead>
          <tbody>
            {error ? (
              <tr>
                <td colSpan={6} className="ep-td-empty">
                  Follow-up control could not be loaded.
                </td>
              </tr>
            ) : rows === null ? (
              <tr>
                <td colSpan={6} className="ep-td-empty">Loading follow-up control…</td>
              </tr>
            ) : sorted.length === 0 ? (
              <tr>
                <td colSpan={6} className="ep-td-empty">No agents in scope yet.</td>
              </tr>
            ) : (
              sorted.map(row => (
                <tr key={row.userId}>
                  <td>
                    <Link
                      to={leagueMemberUrl(row.employeeId)}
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
                  <CountCell value={row.overdue} to={leagueBucketUrl('overdue', row.employeeId)} warn />
                  <CountCell value={row.dueToday} to={leagueBucketUrl('today', row.employeeId)} />
                  <CountCell value={row.noNextDate} to={leagueBucketUrl('noaction', row.employeeId)} warn />
                  <CountCell value={row.untouched7d} to={leagueMemberUrl(row.employeeId)} />
                  <CountCell value={row.convertedThisMonth} to={leagueMemberUrl(row.employeeId)} />
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
