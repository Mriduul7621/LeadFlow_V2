/**
 * sage.routes.ts — Sage in LeadFlow (Mahadi, 2026-12-10).
 * ------------------------------------------------------------------
 * POST /sage/ask { question, lang } -> { answer, action?, suggestions? }
 *
 * Sage's brain (KB + intent matching + answer formatting) is the
 * pure module src/modules/sage/sageEngine.ts — LeadFlow's own
 * app-wise knowledge base, designed like Learning Hub Sage.
 * Deterministic data/KB first (exact numbers); Gemini (server-side
 * GEMINI_API_KEY, Mahadi 2026-12-10) only composes around those
 * grounded facts for free-form/advice questions, with deterministic
 * fallback on any failure. Comparison + Excel/PDF/Image export
 * skills live in sageSkills.ts / SageExportService.ts.
 *
 * Privacy (hard rule): data answers read ONLY the caller's scope —
 * the same resolveCallerVisibility + buildDashboardVisibilitySql
 * predicate the lead list, follow-up queue and dashboard enforce
 * (assignee in scope OR creator in scope; admin = all). "My"
 * answers narrow further to leads assigned to the caller. A caller
 * without leads.view gets an honest no-access answer, never data.
 * Premium questions are guided to PremiumPulse/Agent Hub calculator;
 * no number is ever invented here.
 */
import { Router } from 'express';
import { getPool } from '../../database/connection.js';
import { fallbackStore } from '../../fallbackStore.js';
import { getDhakaBusinessDayBounds } from '../../utils/businessTime.js';
import {
  getTerminalStatusInfo,
  getTerminalStatusNamesFallback,
} from '../../services/StageRulesService.js';
import {
  computeAchievedByAssignee,
  currentTargetPeriod,
  getTarget,
  parseTargetPeriod,
  targetPeriodLabel,
} from '../../services/TargetsService.js';
import {
  buildDashboardVisibilitySql,
  getCallerDbInfo,
  hasPermissionCode,
  isLeadAccessible,
  logAccessChange,
  requireAdmin,
  requireAuth,
  resolveCallerVisibility,
  sendDbUnavailable,
  sendJson,
  useDb,
  type CallerDbInfo,
  type CallerVisibilityResult,
} from './shared.js';
import {
  SAGE_KB,
  SAGE_KB_MAX_BYTES,
  SAGE_KB_SEED_EFFECTIVE,
  SAGE_KB_SEED_VERSION,
  detectSageIntent,
  parseSageKbMarkdown,
  resolveSageContext,
  sanitizeSageMemory,
  serializeSageKbMarkdown,
  updateSageMemory,
  formatDueList,
  formatLeadSearch,
  formatMyLeads,
  formatTarget,
  formatTeamSummary,
  formatTopPerformers,
  sageFallback,
  sageGreeting,
  sageKbAnswer,
  sageNoLeadAccess,
  sagePremiumGuide,
  type SageAnswer,
  type SageDataIntent,
  type SageLang,
  type SageLeadLine,
} from '../../../src/modules/sage/sageEngine.js';
import { formatDateDdMmYyyy } from '../../../src/modules/shared/utils/dateFormat.js';
import {
  detectComparison,
  detectExportFormat,
  formatMemberComparison,
  formatMonthComparison,
  formatStatusComparison,
  splitSageQuestions,
  wantsAdvice,
  SAGE_EXPORT_FORMAT_LABEL,
  type SageComparisonKind,
  type SageReport,
  type SageReportDataset,
} from '../../../src/modules/sage/sageSkills.js';
import { composeWithGemini, sageGeminiRateAllowed } from '../../services/SageGeminiService.js';
import { sageAttachmentAck } from '../../../src/modules/sage/sageChatUx.js';
import { buildSageExcel, buildSagePdf } from '../../services/SageExportService.js';

const router = Router();

const LIST_LIMIT = 5;

function leadLine(row: any): SageLeadLine {
  return {
    id: row.id ? String(row.id) : undefined,
    name: String(row.customer_name || row.prospectName || row.name || '—'),
    status: String(row.current_status || row.currentStatus || '—'),
    nextDate: row.next_follow_up_at || row.nextFollowUpDate
      ? formatDateDdMmYyyy(row.next_follow_up_at || row.nextFollowUpDate)
      : null,
    mobile: row.mobile ? String(row.mobile) : null,
  };
}

async function terminalNames(): Promise<string[]> {
  if (!useDb()) return getTerminalStatusNamesFallback();
  try {
    return (await getTerminalStatusInfo(getPool())).names;
  } catch {
    return getTerminalStatusNamesFallback();
  }
}

/* ==================================================================
   DB data answers — every query carries the visibility predicate
================================================================== */

async function dbMyLeads(caller: CallerDbInfo, lang: SageLang): Promise<SageAnswer> {
  const pool = getPool();
  const res = await pool.query(
    `SELECT l.current_status AS status, COUNT(*)::int AS count
     FROM leads l
     WHERE l.is_deleted = FALSE AND l.assigned_to = $1::uuid
     GROUP BY l.current_status ORDER BY count DESC, status ASC`,
    [caller.id],
  );
  const byStatus = res.rows.map((r: any) => ({ status: String(r.status), count: Number(r.count) }));
  const total = byStatus.reduce((sum, s) => sum + s.count, 0);
  return formatMyLeads(lang, total, byStatus);
}

async function dbDueList(
  visibility: CallerVisibilityResult,
  kind: 'due-today' | 'overdue' | 'next-actions',
  lang: SageLang,
): Promise<SageAnswer> {
  const pool = getPool();
  const bounds = getDhakaBusinessDayBounds(new Date());
  const terminal = await terminalNames();
  const params: any[] = [terminal];
  const where = [
    'l.is_deleted = FALSE',
    'l.next_follow_up_at IS NOT NULL',
    'NOT (l.current_status = ANY($1::text[]))',
  ];
  if (kind === 'overdue') {
    params.push(bounds.todayStartIso);
    where.push(`l.next_follow_up_at < $${params.length}`);
  } else if (kind === 'due-today') {
    params.push(bounds.todayStartIso, bounds.tomorrowStartIso);
    where.push(`l.next_follow_up_at >= $${params.length - 1} AND l.next_follow_up_at < $${params.length}`);
  } else {
    params.push(bounds.todayStartIso);
    where.push(`l.next_follow_up_at >= $${params.length}`);
  }
  where.push(buildDashboardVisibilitySql(visibility, params));
  const whereSql = where.join(' AND ');
  const countRes = await pool.query(
    `SELECT COUNT(*)::int AS count FROM leads l WHERE ${whereSql}`,
    params,
  );
  const listRes = await pool.query(
    `SELECT l.id, l.customer_name, l.mobile, l.current_status, l.next_follow_up_at
     FROM leads l WHERE ${whereSql}
     ORDER BY l.next_follow_up_at ASC LIMIT ${LIST_LIMIT}`,
    params,
  );
  return formatDueList(lang, kind, Number(countRes.rows[0]?.count || 0), listRes.rows.map(leadLine));
}

async function dbTeamSummary(
  visibility: CallerVisibilityResult,
  lang: SageLang,
): Promise<SageAnswer> {
  const pool = getPool();
  const bounds = getDhakaBusinessDayBounds(new Date());
  const terminal = await terminalNames();
  const params: any[] = [terminal, bounds.todayStartIso, bounds.tomorrowStartIso];
  const scope = buildDashboardVisibilitySql(visibility, params);
  const res = await pool.query(
    `SELECT
       COUNT(*)::int AS total,
       COUNT(*) FILTER (WHERE l.current_status = ANY($1::text[]))::int AS terminal_count,
       COUNT(*) FILTER (
         WHERE l.next_follow_up_at IS NOT NULL
           AND NOT (l.current_status = ANY($1::text[]))
           AND l.next_follow_up_at < $2
       )::int AS overdue,
       COUNT(*) FILTER (
         WHERE l.next_follow_up_at IS NOT NULL
           AND NOT (l.current_status = ANY($1::text[]))
           AND l.next_follow_up_at >= $2 AND l.next_follow_up_at < $3
       )::int AS due_today
     FROM leads l
     WHERE l.is_deleted = FALSE AND ${scope}`,
    params,
  );
  const row = res.rows[0] || {};
  let memberCount = visibility.all ? 0 : visibility.userIds.length;
  if (visibility.all) {
    const users = await pool.query(
      `SELECT COUNT(*)::int AS count FROM users WHERE COALESCE(is_active, TRUE) = TRUE`,
    );
    memberCount = Number(users.rows[0]?.count || 0);
  }
  // Converted = won-terminal only; terminal_count includes lost, so
  // count won separately for honesty.
  const won = (await getTerminalStatusInfo(pool).catch(() => null))?.wonNames || ['Converted'];
  const wonParams: any[] = [won];
  const wonScope = buildDashboardVisibilitySql(visibility, wonParams);
  const wonRes = await pool.query(
    `SELECT COUNT(*)::int AS count FROM leads l
     WHERE l.is_deleted = FALSE AND l.current_status = ANY($1::text[]) AND ${wonScope}`,
    wonParams,
  );
  return formatTeamSummary(
    lang,
    memberCount,
    Number(row.total || 0),
    Number(row.overdue || 0),
    Number(row.due_today || 0),
    Number(wonRes.rows[0]?.count || 0),
  );
}

async function dbLeadSearch(
  visibility: CallerVisibilityResult,
  term: string,
  lang: SageLang,
): Promise<SageAnswer> {
  const pool = getPool();
  const params: any[] = [`%${term}%`];
  const scope = buildDashboardVisibilitySql(visibility, params);
  const res = await pool.query(
    `SELECT l.id, l.customer_name, l.mobile, l.current_status, l.next_follow_up_at
     FROM leads l
     WHERE l.is_deleted = FALSE AND ${scope}
       AND (l.customer_name ILIKE $1 OR l.mobile ILIKE $1
            OR COALESCE(l.custom_fields->>'policyNo', '') ILIKE $1
            OR COALESCE(l.custom_fields->>'proposalNo', '') ILIKE $1)
     ORDER BY l.created_at DESC LIMIT ${LIST_LIMIT}`,
    params,
  );
  return formatLeadSearch(lang, term, res.rows.map(leadLine));
}

async function topPerformers(
  visibility: CallerVisibilityResult,
  lang: SageLang,
): Promise<SageAnswer> {
  const period = parseTargetPeriod(currentTargetPeriod());
  if (!period) return sageFallback(lang);
  const achieved = await computeAchievedByAssignee(visibility, period);
  const ranked = [...achieved.entries()]
    .filter(([, v]) => v.converted > 0)
    .sort((a, b) => b[1].premium - a[1].premium || b[1].converted - a[1].converted)
    .slice(0, LIST_LIMIT);
  const names = new Map<string, string>();
  if (useDb() && ranked.length > 0) {
    const pool = getPool();
    const res = await pool.query(
      `SELECT id::text AS id, full_name, employee_id FROM users WHERE id::text = ANY($1::text[])`,
      [ranked.map(([key]) => key.toLowerCase())],
    );
    for (const row of res.rows as any[]) {
      names.set(String(row.id).toUpperCase(), String(row.full_name || row.employee_id || '—'));
    }
  } else {
    for (const user of (fallbackStore.users as any[]) || []) {
      names.set(String(user.employeeId || '').toUpperCase(), String(user.fullName || user.name || user.employeeId || '—'));
      names.set(String(user.id || '').toUpperCase(), String(user.fullName || user.name || user.employeeId || '—'));
    }
  }
  return formatTopPerformers(
    lang,
    targetPeriodLabel(period.period),
    ranked.map(([key, v]) => ({
      name: names.get(key.toUpperCase()) || key,
      converted: v.converted,
      premium: v.premium,
    })),
  );
}

async function myTarget(
  caller: CallerDbInfo,
  visibility: CallerVisibilityResult,
  lang: SageLang,
): Promise<SageAnswer> {
  const period = parseTargetPeriod(currentTargetPeriod());
  if (!period) return sageFallback(lang);
  const [targetRow, achieved] = await Promise.all([
    getTarget(caller.id, period.period),
    computeAchievedByAssignee(visibility, period),
  ]);
  // Achieved map keys: users.id (DB) or employeeId (demo).
  const mine =
    achieved.get(caller.id.toUpperCase()) ||
    achieved.get(String(caller.employee_id || '').toUpperCase()) ||
    { converted: 0, premium: 0 };
  return formatTarget(
    lang,
    targetPeriodLabel(period.period),
    targetRow ? Number(targetRow.targetAmount) : null,
    mine.premium,
    mine.converted,
  );
}

/* ==================================================================
   Demo-mode mirrors (fallbackStore, same scope rules)
================================================================== */

function demoScopedLeads(caller: CallerDbInfo, visibility: CallerVisibilityResult): any[] {
  return ((fallbackStore.leads as any[]) || []).filter(
    (l) => l.is_deleted !== true && l.isDeleted !== true &&
      isLeadAccessible(
        { assignedTo: l.assignedTo, createdBy: l.createdBy ?? null } as any,
        visibility,
        caller,
      ),
  );
}

async function demoDataAnswer(
  caller: CallerDbInfo,
  visibility: CallerVisibilityResult,
  intent: SageDataIntent,
  searchTerm: string | undefined,
  lang: SageLang,
): Promise<SageAnswer> {
  const scoped = demoScopedLeads(caller, visibility);
  const terminal = new Set(getTerminalStatusNamesFallback().map((s) => s.toLowerCase()));
  const bounds = getDhakaBusinessDayBounds(new Date());

  if (intent === 'my-leads') {
    const mine = scoped.filter(
      (l) => String(l.assignedTo || '').toUpperCase() === String(caller.employee_id || '').toUpperCase() ||
        String(l.assignedTo || '') === caller.id,
    );
    const counts = new Map<string, number>();
    for (const l of mine) counts.set(String(l.currentStatus || '—'), (counts.get(String(l.currentStatus || '—')) || 0) + 1);
    const byStatus = [...counts.entries()]
      .map(([status, count]) => ({ status, count }))
      .sort((a, b) => b.count - a.count);
    return formatMyLeads(lang, mine.length, byStatus);
  }

  if (intent === 'due-today' || intent === 'overdue' || intent === 'next-actions') {
    const rows = scoped
      .filter((l) => {
        if (terminal.has(String(l.currentStatus || '').toLowerCase())) return false;
        const t = l.nextFollowUpDate ? new Date(l.nextFollowUpDate).getTime() : NaN;
        if (!Number.isFinite(t)) return false;
        if (intent === 'overdue') return t < bounds.todayStart.getTime();
        if (intent === 'due-today') return t >= bounds.todayStart.getTime() && t < bounds.tomorrowStart.getTime();
        return t >= bounds.todayStart.getTime();
      })
      .sort((a, b) => new Date(a.nextFollowUpDate).getTime() - new Date(b.nextFollowUpDate).getTime());
    return formatDueList(lang, intent, rows.length, rows.slice(0, LIST_LIMIT).map(leadLine));
  }

  if (intent === 'team-summary') {
    const memberCount = visibility.all
      ? ((fallbackStore.users as any[]) || []).length
      : visibility.userIds.length;
    const overdue = scoped.filter((l) =>
      !terminal.has(String(l.currentStatus || '').toLowerCase()) &&
      l.nextFollowUpDate && new Date(l.nextFollowUpDate).getTime() < bounds.todayStart.getTime()).length;
    const dueToday = scoped.filter((l) => {
      if (terminal.has(String(l.currentStatus || '').toLowerCase()) || !l.nextFollowUpDate) return false;
      const t = new Date(l.nextFollowUpDate).getTime();
      return t >= bounds.todayStart.getTime() && t < bounds.tomorrowStart.getTime();
    }).length;
    const converted = scoped.filter((l) => String(l.currentStatus || '').toLowerCase() === 'converted').length;
    return formatTeamSummary(lang, memberCount, scoped.length, overdue, dueToday, converted);
  }

  if (intent === 'lead-search') {
    const term = String(searchTerm || '').toLowerCase();
    const rows = scoped.filter((l) =>
      String(l.prospectName || '').toLowerCase().includes(term) ||
      String(l.mobile || '').toLowerCase().includes(term) ||
      String(l.customFields?.policyNo || l.policyNo || '').toLowerCase().includes(term) ||
      String(l.customFields?.proposalNo || l.proposalNo || '').toLowerCase().includes(term),
    );
    return formatLeadSearch(lang, String(searchTerm || ''), rows.slice(0, LIST_LIMIT).map(leadLine));
  }

  if (intent === 'my-target') return myTarget(caller, visibility, lang);
  return topPerformers(visibility, lang);
}

/* ==================================================================
   Comparison + report datasets (Mahadi 2026-12-10)
   Every dataset reuses the same visibility predicate — exports
   can never widen access beyond what Sage answers in chat.
================================================================== */

function previousPeriodKey(period: string): string {
  const [y, m] = period.split('-').map(Number);
  const prev = m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 };
  return `${prev.y}-${String(prev.m).padStart(2, '0')}`;
}

async function leadsCreatedInPeriod(
  caller: CallerDbInfo,
  visibility: CallerVisibilityResult,
  period: { start: Date; end: Date },
): Promise<number> {
  if (!useDb()) {
    return demoScopedLeads(caller, visibility).filter((l) => {
      const t = new Date(l.createdAt || l.created_at || 0).getTime();
      return t >= period.start.getTime() && t < period.end.getTime();
    }).length;
  }
  const params: any[] = [period.start.toISOString(), period.end.toISOString()];
  const scope = buildDashboardVisibilitySql(visibility, params);
  const res = await getPool().query(
    `SELECT COUNT(*)::int AS count FROM leads l
     WHERE l.is_deleted = FALSE AND l.created_at >= $1 AND l.created_at < $2 AND ${scope}`,
    params,
  );
  return Number(res.rows[0]?.count || 0);
}

async function monthCompareData(caller: CallerDbInfo, visibility: CallerVisibilityResult) {
  const currentKey = currentTargetPeriod();
  const previousKey = previousPeriodKey(currentKey);
  const current = parseTargetPeriod(currentKey)!;
  const previous = parseTargetPeriod(previousKey)!;
  const [curAchieved, prevAchieved, curCreated, prevCreated] = await Promise.all([
    computeAchievedByAssignee(visibility, current),
    computeAchievedByAssignee(visibility, previous),
    leadsCreatedInPeriod(caller, visibility, current),
    leadsCreatedInPeriod(caller, visibility, previous),
  ]);
  const totals = (map: Map<string, { converted: number; premium: number }>) =>
    [...map.values()].reduce(
      (acc, v) => ({ converted: acc.converted + v.converted, premium: acc.premium + v.premium }),
      { converted: 0, premium: 0 },
    );
  return {
    current: { label: targetPeriodLabel(currentKey), leadsCreated: curCreated, ...totals(curAchieved) },
    previous: { label: targetPeriodLabel(previousKey), leadsCreated: prevCreated, ...totals(prevAchieved) },
  };
}

async function myLeadsByStatus(caller: CallerDbInfo, visibility: CallerVisibilityResult) {
  if (!useDb()) {
    const mine = demoScopedLeads(caller, visibility).filter(
      (l) => String(l.assignedTo || '').toUpperCase() === String(caller.employee_id || '').toUpperCase() ||
        String(l.assignedTo || '') === caller.id,
    );
    const counts = new Map<string, number>();
    for (const l of mine) counts.set(String(l.currentStatus || '—'), (counts.get(String(l.currentStatus || '—')) || 0) + 1);
    return [...counts.entries()].map(([status, count]) => ({ status, count })).sort((a, b) => b.count - a.count);
  }
  const res = await getPool().query(
    `SELECT l.current_status AS status, COUNT(*)::int AS count FROM leads l
     WHERE l.is_deleted = FALSE AND l.assigned_to = $1::uuid
     GROUP BY l.current_status ORDER BY count DESC, status ASC`,
    [caller.id],
  );
  return res.rows.map((r: any) => ({ status: String(r.status), count: Number(r.count) }));
}

async function topPerformerRows(visibility: CallerVisibilityResult, limit: number) {
  const period = parseTargetPeriod(currentTargetPeriod());
  if (!period) return { label: '', rows: [] as Array<{ name: string; converted: number; premium: number }> };
  const achieved = await computeAchievedByAssignee(visibility, period);
  const ranked = [...achieved.entries()]
    .filter(([, v]) => v.converted > 0)
    .sort((a, b) => b[1].premium - a[1].premium || b[1].converted - a[1].converted)
    .slice(0, limit);
  const names = new Map<string, string>();
  if (useDb() && ranked.length > 0) {
    const res = await getPool().query(
      `SELECT id::text AS id, full_name, employee_id FROM users WHERE id::text = ANY($1::text[])`,
      [ranked.map(([key]) => key.toLowerCase())],
    );
    for (const row of res.rows as any[]) {
      names.set(String(row.id).toUpperCase(), String(row.full_name || row.employee_id || '—'));
    }
  } else {
    for (const user of (fallbackStore.users as any[]) || []) {
      names.set(String(user.employeeId || '').toUpperCase(), String(user.fullName || user.name || user.employeeId || '—'));
      names.set(String(user.id || '').toUpperCase(), String(user.fullName || user.name || user.employeeId || '—'));
    }
  }
  return {
    label: targetPeriodLabel(period.period),
    rows: ranked.map(([key, v]) => ({
      name: names.get(key.toUpperCase()) || key,
      converted: v.converted,
      premium: v.premium,
    })),
  };
}

const REPORT_TITLES: Record<SageReportDataset, { en: string; bn: string }> = {
  'my-leads': { en: 'My leads by status', bn: 'স্ট্যাটাস অনুযায়ী আমার লিড' },
  'due-today': { en: 'Follow-ups due today', bn: 'আজকের ফলো-আপ' },
  overdue: { en: 'Overdue follow-ups', bn: 'ওভারডিউ ফলো-আপ' },
  'next-actions': { en: 'Upcoming next actions', bn: 'পরবর্তী কাজ' },
  'team-summary': { en: 'Team summary', bn: 'টিমের সারাংশ' },
  'top-performers': { en: 'Top performers', bn: 'সেরা পারফর্মার' },
  'compare-months': { en: 'Month comparison', bn: 'মাসের তুলনা' },
  'compare-status': { en: 'Your leads by status', bn: 'স্ট্যাটাস অনুযায়ী আপনার লিড' },
  'compare-members': { en: 'Top members compared', bn: 'সেরা সদস্যদের তুলনা' },
};

async function reportForDataset(
  dataset: SageReportDataset,
  caller: CallerDbInfo,
  visibility: CallerVisibilityResult,
  lang: SageLang,
  limit: number,
): Promise<SageReport> {
  const title = REPORT_TITLES[dataset][lang];
  const leadColumns = lang === 'bn'
    ? ['নাম', 'মোবাইল', 'স্ট্যাটাস', 'পরের তারিখ']
    : ['Name', 'Mobile', 'Status', 'Next date'];

  if (dataset === 'compare-months') {
    const data = await monthCompareData(caller, visibility);
    return formatMonthComparison(lang, data.current, data.previous).report;
  }
  if (dataset === 'compare-status' || dataset === 'my-leads') {
    const byStatus = await myLeadsByStatus(caller, visibility);
    const report = formatStatusComparison(lang, byStatus).report;
    return { ...report, dataset, title };
  }
  if (dataset === 'compare-members' || dataset === 'top-performers') {
    const { label, rows } = await topPerformerRows(visibility, limit);
    const report = formatMemberComparison(lang, label, rows).report;
    return { ...report, dataset, title: `${title} (${label})` };
  }
  if (dataset === 'team-summary') {
    const answer = useDb()
      ? await dbTeamSummary(visibility, lang)
      : await demoDataAnswer(caller, visibility, 'team-summary', undefined, lang);
    return {
      dataset, title,
      columns: [lang === 'bn' ? 'বিষয়' : 'Measure', lang === 'bn' ? 'মান' : 'Value'],
      rows: [[lang === 'bn' ? 'সারাংশ' : 'Summary', answer.text]],
    };
  }
  // due-today / overdue / next-actions lead lists
  const kind = dataset;
  if (!useDb()) {
    const scoped = demoScopedLeads(caller, visibility);
    const terminal = new Set(getTerminalStatusNamesFallback().map((s) => s.toLowerCase()));
    const bounds = getDhakaBusinessDayBounds(new Date());
    const rows = scoped
      .filter((l) => {
        if (terminal.has(String(l.currentStatus || '').toLowerCase())) return false;
        const t = l.nextFollowUpDate ? new Date(l.nextFollowUpDate).getTime() : NaN;
        if (!Number.isFinite(t)) return false;
        if (kind === 'overdue') return t < bounds.todayStart.getTime();
        if (kind === 'due-today') return t >= bounds.todayStart.getTime() && t < bounds.tomorrowStart.getTime();
        return t >= bounds.todayStart.getTime();
      })
      .sort((a, b) => new Date(a.nextFollowUpDate).getTime() - new Date(b.nextFollowUpDate).getTime())
      .slice(0, limit)
      .map(leadLine);
    return { dataset, title, columns: leadColumns, rows: rows.map((l) => [l.name, l.mobile || '', l.status, l.nextDate || '']) };
  }
  const bounds = getDhakaBusinessDayBounds(new Date());
  const terminal = await terminalNames();
  const params: any[] = [terminal];
  const where = ['l.is_deleted = FALSE', 'l.next_follow_up_at IS NOT NULL', 'NOT (l.current_status = ANY($1::text[]))'];
  if (kind === 'overdue') {
    params.push(bounds.todayStartIso);
    where.push(`l.next_follow_up_at < $${params.length}`);
  } else if (kind === 'due-today') {
    params.push(bounds.todayStartIso, bounds.tomorrowStartIso);
    where.push(`l.next_follow_up_at >= $${params.length - 1} AND l.next_follow_up_at < $${params.length}`);
  } else {
    params.push(bounds.todayStartIso);
    where.push(`l.next_follow_up_at >= $${params.length}`);
  }
  where.push(buildDashboardVisibilitySql(visibility, params));
  const res = await getPool().query(
    `SELECT l.id, l.customer_name, l.mobile, l.current_status, l.next_follow_up_at
     FROM leads l WHERE ${where.join(' AND ')}
     ORDER BY l.next_follow_up_at ASC LIMIT ${Math.max(1, Math.min(500, limit))}`,
    params,
  );
  const rows = res.rows.map(leadLine);
  return { dataset, title, columns: leadColumns, rows: rows.map((l) => [l.name, l.mobile || '', l.status, l.nextDate || '']) };
}

async function comparisonAnswer(
  kind: SageComparisonKind,
  caller: CallerDbInfo,
  visibility: CallerVisibilityResult,
  lang: SageLang,
): Promise<{ answer: SageAnswer; report: SageReport }> {
  if (kind === 'months') {
    const data = await monthCompareData(caller, visibility);
    return formatMonthComparison(lang, data.current, data.previous);
  }
  if (kind === 'status') {
    return formatStatusComparison(lang, await myLeadsByStatus(caller, visibility));
  }
  const { label, rows } = await topPerformerRows(visibility, 5);
  return formatMemberComparison(lang, label, rows);
}

const DATASET_FOR_INTENT: Partial<Record<string, SageReportDataset>> = {
  'my-leads': 'my-leads',
  'due-today': 'due-today',
  overdue: 'overdue',
  'next-actions': 'next-actions',
  'team-summary': 'team-summary',
  'top-performers': 'top-performers',
};

/* ==================================================================
   POST /sage/ask
   Multi-question messages are answered part by part. Deterministic
   facts first; Gemini composes only for free-form/advice parts.
================================================================== */

interface SagePartResult {
  answer: SageAnswer;
  intentLabel: string;
  intentForMemory: ReturnType<typeof detectSageIntent>;
  report?: SageReport;
  isFallback: boolean;
}

router.post('/sage/ask', requireAuth, async (req: any, res) => {
  if (sendDbUnavailable(res)) return;
  const question = String(req.body?.question || '').trim().slice(0, 500);
  const lang: SageLang = req.body?.lang === 'bn' ? 'bn' : 'en';
  if (!question) {
    return sendJson(res, 400, { success: false, message: 'question is required.' });
  }
  try {
    const caller = await getCallerDbInfo(req);
    if (!caller) {
      return sendJson(res, 403, { success: false, message: 'Your account was not found. Please log in again.' });
    }
    const memory = sanitizeSageMemory(req.body?.memory);
    const kb = await activeKb();
    const exportFormat = detectExportFormat(question);

    // Composer attachment (Mahadi 2026-12-10): image bytes may go
    // to Gemini vision; video bytes never leave the phone and get
    // an honest acknowledgement. Size/type re-validated here —
    // the client check is never trusted.
    const rawAttachment = req.body?.attachment;
    const attachment = rawAttachment && typeof rawAttachment === 'object'
      ? {
          name: String(rawAttachment.name || '').slice(0, 120),
          mimeType: String(rawAttachment.mimeType || ''),
          kind: rawAttachment.kind === 'video' ? 'video' as const : 'image' as const,
          dataBase64: typeof rawAttachment.dataBase64 === 'string'
            ? rawAttachment.dataBase64.slice(0, 12 * 1024 * 1024)
            : undefined,
        }
      : null;
    const attachmentValid = !attachment || (
      (attachment.kind === 'image' && attachment.mimeType.startsWith('image/')) ||
      (attachment.kind === 'video' && attachment.mimeType.startsWith('video/'))
    );
    if (!attachmentValid) {
      return sendJson(res, 400, { success: false, message: 'Only image or video files can be attached.' });
    }

    let scopeCache: { canViewLeads: boolean; visibility: CallerVisibilityResult } | null = null;
    const scope = async () => {
      if (!scopeCache) {
        const [canViewLeads, visibility] = await Promise.all([
          hasPermissionCode(caller, 'leads.view'),
          resolveCallerVisibility(caller),
        ]);
        scopeCache = { canViewLeads, visibility };
      }
      return scopeCache;
    };

    const answerPart = async (part: string, useMemory: boolean): Promise<SagePartResult> => {
      const comparison = detectComparison(part);
      const intent = (useMemory ? resolveSageContext(part, memory) : null) || detectSageIntent(part, kb.entries);

      if (comparison && intent.kind !== 'premium') {
        const { canViewLeads, visibility } = await scope();
        if (!canViewLeads) {
          return { answer: sageNoLeadAccess(lang), intentLabel: `compare-${comparison}`, intentForMemory: intent, isFallback: false };
        }
        const { answer, report } = await comparisonAnswer(comparison, caller, visibility, lang);
        return { answer, report, intentLabel: `compare-${comparison}`, intentForMemory: intent, isFallback: false };
      }
      if (intent.kind === 'greeting') {
        return { answer: sageGreeting(lang), intentLabel: 'greeting', intentForMemory: intent, isFallback: false };
      }
      if (intent.kind === 'premium') {
        return { answer: sagePremiumGuide(lang), intentLabel: 'premium', intentForMemory: intent, isFallback: false };
      }
      if (intent.kind === 'kb') {
        return { answer: sageKbAnswer(intent.entry, lang), intentLabel: 'kb', intentForMemory: intent, isFallback: false };
      }
      if (intent.kind === 'fallback') {
        return { answer: sageFallback(lang), intentLabel: 'fallback', intentForMemory: intent, isFallback: true };
      }
      const { canViewLeads, visibility } = await scope();
      if (!canViewLeads) {
        return { answer: sageNoLeadAccess(lang), intentLabel: intent.intent, intentForMemory: intent, isFallback: false };
      }
      let answer: SageAnswer;
      if (!useDb()) {
        answer = await demoDataAnswer(caller, visibility, intent.intent, intent.searchTerm, lang);
      } else if (intent.intent === 'my-leads') {
        answer = await dbMyLeads(caller, lang);
      } else if (intent.intent === 'due-today' || intent.intent === 'overdue' || intent.intent === 'next-actions') {
        answer = await dbDueList(visibility, intent.intent, lang);
      } else if (intent.intent === 'team-summary') {
        answer = await dbTeamSummary(visibility, lang);
      } else if (intent.intent === 'lead-search') {
        answer = await dbLeadSearch(visibility, String(intent.searchTerm || ''), lang);
      } else if (intent.intent === 'my-target') {
        answer = await myTarget(caller, visibility, lang);
      } else {
        answer = await topPerformers(visibility, lang);
      }
      const dataset = DATASET_FOR_INTENT[intent.intent];
      const report = dataset
        ? await reportForDataset(dataset, caller, visibility, lang, 50).catch(() => undefined)
        : undefined;
      return { answer, report, intentLabel: intent.intent, intentForMemory: intent, isFallback: false };
    };

    const parts = splitSageQuestions(question);
    const results: SagePartResult[] = [];
    for (let i = 0; i < parts.length; i += 1) {
      results.push(await answerPart(parts[i], i === 0 && parts.length === 1));
    }
    // A fallback part next to real answers is noise — drop it.
    const kept = results.some((r) => !r.isFallback) ? results.filter((r) => !r.isFallback) : results.slice(0, 1);
    const last = kept[kept.length - 1];
    let answerText = kept.map((r) => r.answer.text).join('\n\n');
    let source: 'deterministic' | 'gemini' = 'deterministic';

    // Attachment answer: image → Gemini vision when available,
    // otherwise the honest acknowledgement. A generic "look at
    // this file" question gets the ack/vision answer alone; a
    // real question keeps its deterministic answer too.
    let attachmentHandled = false;
    if (attachment) {
      const genericFileQuestion = /look at this file|fileta dekhun|এই ফাইলটা দেখুন/i.test(question);
      let visionAnswer: string | null = null;
      if (attachment.kind === 'image' && attachment.dataBase64 && sageGeminiRateAllowed(caller.id)) {
        visionAnswer = await composeWithGemini({
          question,
          lang,
          groundedAnswer: genericFileQuestion ? '(no grounded answer — answer from the image)' : answerText,
          kbContext: '',
          image: { mimeType: attachment.mimeType, dataBase64: attachment.dataBase64 },
        }).catch(() => null);
      }
      if (visionAnswer) {
        answerText = genericFileQuestion ? visionAnswer : `${visionAnswer}\n\n${answerText}`;
        source = 'gemini';
      } else {
        const ack = sageAttachmentAck(lang, attachment.name, attachment.kind);
        answerText = genericFileQuestion ? ack : `${ack}\n\n${answerText}`;
      }
      attachmentHandled = true;
    }

    // Gemini composition: free-form (fallback) or advice/explain
    // questions only, grounded on the deterministic answer + KB.
    // Premium/greeting stay deterministic. Any failure → keep facts.
    const wantsGemini = !attachmentHandled && kept.length === 1 &&
      last.intentLabel !== 'premium' && last.intentLabel !== 'greeting' &&
      (last.isFallback || wantsAdvice(question));
    if (wantsGemini && sageGeminiRateAllowed(caller.id)) {
      const kbContext = kb.entries
        .map((e) => `${e.topic}: ${e.answer[lang]}`)
        .join('\n')
        .slice(0, 3000);
      const composed = await composeWithGemini({
        question,
        lang,
        groundedAnswer: answerText,
        kbContext,
      }).catch(() => null);
      if (composed) {
        answerText = composed;
        source = 'gemini';
      }
    }

    const report = [...kept].reverse().find((r) => r.report)?.report || null;
    if (exportFormat && report) {
      answerText += lang === 'bn'
        ? `\n\n${SAGE_EXPORT_FORMAT_LABEL[exportFormat]} ফাইল তৈরি — ডাউনলোড হচ্ছে।`
        : `\n\nYour ${SAGE_EXPORT_FORMAT_LABEL[exportFormat]} file is ready — downloading now.`;
    } else if (exportFormat && !report) {
      answerText += lang === 'bn'
        ? '\n\nকোন লিস্টটা ফাইলে চান বলুন — যেমন "Overdue list Excel dao"।'
        : '\n\nTell me which list you want as a file — for example "Overdue list Excel dao".';
    }

    return sendJson(res, 200, {
      success: true,
      data: {
        answer: answerText,
        action: last.answer.action || null,
        suggestions: last.answer.suggestions || null,
        intent: kept.map((r) => r.intentLabel).join('+'),
        kbVersion: kb.version,
        memory: updateSageMemory(memory, last.intentForMemory),
        report,
        exportFormat: exportFormat && report ? exportFormat : null,
        source,
      },
    });
  } catch (error: any) {
    console.error('Sage ask failed:', error?.message || error);
    return sendJson(res, 500, { success: false, message: 'Sage could not answer right now. Please try again.' });
  }
});

/* POST /sage/export { dataset, format: 'xlsx'|'pdf', lang }
   Image export is client-side canvas (real Bangla fonts). */
const EXPORT_DATASETS = new Set<string>([
  'my-leads', 'due-today', 'overdue', 'next-actions',
  'team-summary', 'top-performers',
  'compare-months', 'compare-status', 'compare-members',
]);

router.post('/sage/export', requireAuth, async (req: any, res) => {
  if (sendDbUnavailable(res)) return;
  const dataset = String(req.body?.dataset || '');
  const format = String(req.body?.format || '');
  const lang: SageLang = req.body?.lang === 'bn' ? 'bn' : 'en';
  if (!EXPORT_DATASETS.has(dataset) || !['xlsx', 'pdf'].includes(format)) {
    return sendJson(res, 400, { success: false, message: 'Unknown export dataset or format.' });
  }
  try {
    const caller = await getCallerDbInfo(req);
    if (!caller) {
      return sendJson(res, 403, { success: false, message: 'Your account was not found. Please log in again.' });
    }
    const [canViewLeads, visibility] = await Promise.all([
      hasPermissionCode(caller, 'leads.view'),
      resolveCallerVisibility(caller),
    ]);
    if (!canViewLeads) {
      return sendJson(res, 403, { success: false, message: 'Your role does not have lead-view access.' });
    }
    const report = await reportForDataset(dataset as SageReportDataset, caller, visibility, lang, 500);
    const stamp = formatDateDdMmYyyy(new Date()).replace(/\//g, '-');
    const filename = `sage-${dataset}-${stamp}.${format}`;
    const buffer = format === 'xlsx' ? await buildSageExcel(report) : buildSagePdf(report);
    res.setHeader(
      'Content-Type',
      format === 'xlsx'
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : 'application/pdf',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.status(200).send(buffer);
  } catch (error: any) {
    console.error('Sage export failed:', error?.message || error);
    return sendJson(res, 500, { success: false, message: 'Export could not be prepared right now. Please try again.' });
  }
});


/* ==================================================================
   Knowledge base document (Mahadi 2026-12-10): MD in the repo as
   seed, DB-backed admin-managed copy on top. Latest uploaded row
   wins and Sage answers from it immediately; delete falls back to
   the seed. Demo mode mirrors in memory.
================================================================== */

interface ActiveKb {
  version: number;
  effective: string;
  entries: typeof SAGE_KB;
  contentMd: string;
  source: 'seed' | 'uploaded';
  topicCount: number;
}

let demoKb: { version: number; effective: string; contentMd: string } | null = null;

function seedKb(): ActiveKb {
  return {
    version: SAGE_KB_SEED_VERSION,
    effective: SAGE_KB_SEED_EFFECTIVE,
    entries: SAGE_KB,
    contentMd: serializeSageKbMarkdown(SAGE_KB, SAGE_KB_SEED_VERSION, SAGE_KB_SEED_EFFECTIVE),
    source: 'seed',
    topicCount: SAGE_KB.length,
  };
}

async function activeKb(): Promise<ActiveKb> {
  try {
    if (!useDb()) {
      if (!demoKb) return seedKb();
      const parsed = parseSageKbMarkdown(demoKb.contentMd);
      if (parsed.entries.length === 0) return seedKb();
      return {
        version: demoKb.version, effective: demoKb.effective,
        entries: parsed.entries, contentMd: demoKb.contentMd,
        source: 'uploaded', topicCount: parsed.entries.length,
      };
    }
    const res = await getPool().query(
      `SELECT version, effective_date, content_md, topic_count
       FROM sage_kb_documents ORDER BY created_at DESC LIMIT 1`,
    );
    const row = res.rows[0];
    if (!row) return seedKb();
    const parsed = parseSageKbMarkdown(String(row.content_md));
    if (parsed.entries.length === 0) return seedKb();
    return {
      version: Number(row.version),
      effective: row.effective_date ? String(row.effective_date).slice(0, 10) : '',
      entries: parsed.entries,
      contentMd: String(row.content_md),
      source: 'uploaded',
      topicCount: Number(row.topic_count) || parsed.entries.length,
    };
  } catch {
    return seedKb();
  }
}

function validateKbUpload(contentMd: unknown): { ok: boolean; errors: string[]; parsed: ReturnType<typeof parseSageKbMarkdown> } {
  const text = typeof contentMd === 'string' ? contentMd : '';
  const parsed = parseSageKbMarkdown(text);
  const errors = [...parsed.errors];
  if (!text.trim()) errors.push('Knowledge base content is empty.');
  if (new TextEncoder().encode(text).length > SAGE_KB_MAX_BYTES) {
    errors.push(`File is larger than ${SAGE_KB_MAX_BYTES / 1024} KB.`);
  }
  return { ok: errors.length === 0 && parsed.entries.length > 0, errors, parsed };
}

/* Admin KB management — standalone only in the UI (embedded hides
   it like User Management/settings); server enforces admin always. */

router.get('/sage/kb', requireAuth, requireAdmin, async (_req: any, res) => {
  if (sendDbUnavailable(res)) return;
  const kb = await activeKb();
  return sendJson(res, 200, {
    success: true,
    data: {
      version: kb.version, effective: kb.effective,
      source: kb.source, topicCount: kb.topicCount,
      topics: kb.entries.map((e) => ({ id: e.id, topic: e.topic })),
    },
  });
});

router.get('/sage/kb/download', requireAuth, requireAdmin, async (_req: any, res) => {
  if (sendDbUnavailable(res)) return;
  const kb = await activeKb();
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="leadflow-kb.md"');
  return res.status(200).send(kb.contentMd);
});

router.post('/sage/kb/preview', requireAuth, requireAdmin, async (req: any, res) => {
  if (sendDbUnavailable(res)) return;
  const { ok, errors, parsed } = validateKbUpload(req.body?.contentMd);
  return sendJson(res, 200, {
    success: true,
    data: {
      ok, errors,
      version: parsed.version, effective: parsed.effective,
      topicCount: parsed.entries.length,
      topics: parsed.entries.map((e) => ({ id: e.id, topic: e.topic })),
    },
  });
});

router.post('/sage/kb', requireAuth, requireAdmin, async (req: any, res) => {
  if (sendDbUnavailable(res)) return;
  if (req.body?.confirm !== true) {
    return sendJson(res, 400, { success: false, message: 'Preview first, then confirm to save the knowledge base.' });
  }
  const { ok, errors, parsed } = validateKbUpload(req.body?.contentMd);
  if (!ok) {
    return sendJson(res, 400, { success: false, message: errors.join(' '), errors });
  }
  const caller = await getCallerDbInfo(req);
  const current = await activeKb();
  const version = parsed.version > 0 ? parsed.version : current.version + 1;
  const effective = parsed.effective || new Date().toISOString().slice(0, 10);
  const contentMd = String(req.body.contentMd);
  if (!useDb()) {
    demoKb = { version, effective, contentMd };
  } else {
    await getPool().query(
      `INSERT INTO sage_kb_documents (version, effective_date, content_md, topic_count, uploaded_by)
       VALUES ($1, $2, $3, $4, $5)`,
      [version, effective, contentMd, parsed.entries.length, caller?.id || null],
    );
  }
  await logAccessChange({
    actorId: caller?.id || null,
    actionCode: 'sage.kb.upload',
    entityType: 'sage_kb',
    metadata: { version, effective, topicCount: parsed.entries.length },
  });
  return sendJson(res, 200, {
    success: true,
    data: { version, effective, topicCount: parsed.entries.length, saved: true },
  });
});

router.delete('/sage/kb', requireAuth, requireAdmin, async (req: any, res) => {
  if (sendDbUnavailable(res)) return;
  if (req.body?.confirm !== true) {
    return sendJson(res, 400, { success: false, message: 'Confirm to delete the uploaded knowledge base.' });
  }
  const caller = await getCallerDbInfo(req);
  let deleted = 0;
  if (!useDb()) {
    deleted = demoKb ? 1 : 0;
    demoKb = null;
  } else {
    const result = await getPool().query(`DELETE FROM sage_kb_documents`);
    deleted = result.rowCount || 0;
  }
  await logAccessChange({
    actorId: caller?.id || null,
    actionCode: 'sage.kb.delete',
    entityType: 'sage_kb',
    metadata: { deleted },
  });
  const kb = await activeKb();
  return sendJson(res, 200, {
    success: true,
    data: { deleted, version: kb.version, source: kb.source, topicCount: kb.topicCount },
  });
});

export default router;
