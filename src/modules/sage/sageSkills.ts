/**
 * sageSkills.ts — Sage expert skills (Mahadi, 2026-12-10).
 * ------------------------------------------------------------------
 * Pure detection + formatting for the three skills added on top of
 * the deterministic Sage brain:
 *   1. Comparison — this month vs last month, status distribution,
 *      top-two members. Numbers always come from the server's
 *      role-scoped queries; this module only detects + formats.
 *   2. Export — the user names a format (Excel / PDF / Image) and
 *      Sage delivers that format for the report it produced.
 *   3. Multi-question — one message, several questions, answered
 *      part by part.
 * Gemini composition lives server-side (SageGeminiService) and is
 * grounded on the deterministic answer produced here — it may
 * rephrase and explain, never invent a number.
 */
import { normalizeSageText, type SageAnswer, type SageLang } from './sageEngine.js';

export type SageExportFormat = 'xlsx' | 'pdf' | 'png';
export type SageComparisonKind = 'months' | 'status' | 'members';
export type SageReportDataset =
  | 'my-leads' | 'due-today' | 'overdue' | 'next-actions'
  | 'team-summary' | 'top-performers'
  | 'compare-months' | 'compare-status' | 'compare-members';

export interface SageReport {
  dataset: SageReportDataset;
  title: string;
  columns: string[];
  rows: Array<Array<string | number>>;
}

const L = (lang: SageLang, en: string, bn: string) => (lang === 'bn' ? bn : en);
const money = (n: number) => `৳${Math.round(n).toLocaleString('en-IN')}`;

/* ---------------- export format detection ---------------- */

export function detectExportFormat(question: string): SageExportFormat | null {
  const text = normalizeSageText(question);
  if (/\b(excel|xlsx|spreadsheet)\b/.test(text) || text.includes('এক্সেল')) return 'xlsx';
  if (/\bpdf\b/.test(text) || text.includes('পিডিএফ')) return 'pdf';
  if (/\b(image|png|picture|photo|chobi|chhobi)\b/.test(text) || text.includes('ছবি')) return 'png';
  return null;
}

/** Words that mean "give me a file" even without naming a dataset. */
export function wantsExport(question: string): boolean {
  const text = normalizeSageText(question);
  return detectExportFormat(question) !== null &&
    /\b(download|export|dao|den|din|pathao|send|give|chai|lagbe|file)\b/.test(text) || detectExportFormat(question) !== null;
}

/* ---------------- comparison detection ---------------- */

export function detectComparison(question: string): SageComparisonKind | null {
  const text = normalizeSageText(question);
  const compareWord = /\b(compare|comparison|vs|versus|tulona|tulona koro|parthokko|difference)\b/.test(text)
    || text.includes('তুলনা') || text.includes('পার্থক্য');
  if (!compareWord) {
    // Natural phrasings without the word "compare".
    if (/(this month|ei mash|ei mashe|এই মাস).*(last month|goto mash|গত মাস)|(last month|goto mash|গত মাস).*(this month|ei mash|এই মাস)/.test(text)) {
      return 'months';
    }
    return null;
  }
  if (/(status|stage|স্ট্যাটাস)/.test(text)) return 'status';
  if (/(member|performer|person|ke beshi|কার|সদস্য)/.test(text)) return 'members';
  return 'months';
}

/* ---------------- multi-question split ---------------- */

/**
 * Split one message into up to 3 questions. Splits on "?" and ";"
 * and on " and " / " ar " / " এবং " only when both sides look like
 * real questions (length guard), so "leads and follow-ups" inside a
 * single question is not torn apart blindly — the route still
 * answers a part with fallback only if it truly matches nothing,
 * and drops fallback parts when another part answered.
 */
export function splitSageQuestions(question: string): string[] {
  const raw = String(question || '').trim();
  if (!raw) return [];
  let parts = raw.split(/[?;।\n]+/).map((p) => p.trim()).filter((p) => p.length >= 3);
  if (parts.length <= 1) {
    const joined = parts[0] || raw;
    const split = joined.split(/\s+(?:and|ar|ebong|এবং|আর)\s+/i).map((p) => p.trim()).filter(Boolean);
    if (split.length >= 2 && split.every((p) => p.split(/\s+/).length >= 3)) {
      parts = split;
    } else {
      parts = [joined];
    }
  }
  return parts.slice(0, 3);
}

/** Advice/explain phrasing → Gemini may compose around the facts. */
export function wantsAdvice(question: string): boolean {
  const text = normalizeSageText(question);
  return /\b(why|keno|kivabe valo|ki korbo|ki kora uchit|advice|suggest|suggestion|plan|tips|help me|bujhai|explain|poramorsho)\b/.test(text)
    || text.includes('কেন') || text.includes('কি করবো') || text.includes('পরামর্শ') || text.includes('বুঝিয়ে');
}

/* ---------------- comparison formatting ---------------- */

export interface MonthCompareRow {
  label: string;
  leadsCreated: number;
  converted: number;
  premium: number;
}

function deltaText(lang: SageLang, current: number, previous: number): string {
  const diff = current - previous;
  if (diff === 0) return L(lang, 'same as last month', 'গত মাসের সমান');
  const arrow = diff > 0 ? '▲' : '▼';
  const pct = previous > 0 ? ` (${Math.abs(Math.round((diff / previous) * 1000) / 10)}%)` : '';
  return `${arrow} ${Math.abs(diff)}${pct} ${L(lang, diff > 0 ? 'more than last month' : 'less than last month', diff > 0 ? 'গত মাসের চেয়ে বেশি' : 'গত মাসের চেয়ে কম')}`;
}

export function formatMonthComparison(
  lang: SageLang,
  current: MonthCompareRow,
  previous: MonthCompareRow,
): { answer: SageAnswer; report: SageReport } {
  const title = L(lang, `${current.label} vs ${previous.label}`, `${current.label} বনাম ${previous.label}`);
  const lines = [
    `${title}:`,
    `• ${L(lang, 'New leads', 'নতুন লিড')}: ${current.leadsCreated} (${previous.label}: ${previous.leadsCreated}) — ${deltaText(lang, current.leadsCreated, previous.leadsCreated)}`,
    `• ${L(lang, 'Converted', 'Convert')}: ${current.converted} (${previous.label}: ${previous.converted}) — ${deltaText(lang, current.converted, previous.converted)}`,
    `• ${L(lang, 'Collected premium', 'সংগৃহীত প্রিমিয়াম')}: ${money(current.premium)} (${previous.label}: ${money(previous.premium)})`,
  ];
  const insight = current.converted > previous.converted
    ? L(lang, 'Conversion is moving up — keep the follow-up discipline.', 'Convert বাড়ছে — ফলো-আপের শৃঙ্খলা ধরে রাখুন।')
    : current.converted < previous.converted
      ? L(lang, 'Conversion is behind last month — clear overdue follow-ups first.', 'Convert গত মাসের চেয়ে পিছিয়ে — আগে ওভারডিউ ফলো-আপ শেষ করুন।')
      : L(lang, 'Conversion is level with last month — one more push takes the lead.', 'Convert গত মাসের সমান — আরেকটু চেষ্টায় এগিয়ে যাবেন।');
  return {
    answer: { text: `${lines.join('\n')}\n${insight}` },
    report: {
      dataset: 'compare-months',
      title,
      columns: [L(lang, 'Measure', 'বিষয়'), current.label, previous.label],
      rows: [
        [L(lang, 'New leads', 'নতুন লিড'), current.leadsCreated, previous.leadsCreated],
        [L(lang, 'Converted', 'Convert'), current.converted, previous.converted],
        [L(lang, 'Collected premium (BDT)', 'সংগৃহীত প্রিমিয়াম (টাকা)'), Math.round(current.premium), Math.round(previous.premium)],
      ],
    },
  };
}

export function formatStatusComparison(
  lang: SageLang,
  byStatus: Array<{ status: string; count: number }>,
): { answer: SageAnswer; report: SageReport } {
  const total = byStatus.reduce((s, r) => s + r.count, 0);
  const title = L(lang, 'Your leads by status', 'স্ট্যাটাস অনুযায়ী আপনার লিড');
  if (total === 0) {
    return {
      answer: { text: L(lang, 'You have no leads assigned yet, so there is nothing to compare.', 'আপনার নামে এখনো লিড নেই, তুলনা করার কিছু নেই।') },
      report: { dataset: 'compare-status', title, columns: ['Status', 'Leads', 'Share'], rows: [] },
    };
  }
  const lines = byStatus.map((r) =>
    `• ${r.status}: ${r.count} (${Math.round((r.count / total) * 1000) / 10}%)`);
  const top = byStatus[0];
  return {
    answer: {
      text: `${title} (${total}):\n${lines.join('\n')}\n${L(lang, `Most of your leads are in "${top.status}" — move those to the next step.`, `সবচেয়ে বেশি লিড "${top.status}"-এ আছে — এগুলো পরের ধাপে নিন।`)}`,
    },
    report: {
      dataset: 'compare-status',
      title,
      columns: ['Status', 'Leads', 'Share %'],
      rows: byStatus.map((r) => [r.status, r.count, Math.round((r.count / total) * 1000) / 10]),
    },
  };
}

export function formatMemberComparison(
  lang: SageLang,
  periodLabel: string,
  rows: Array<{ name: string; converted: number; premium: number }>,
): { answer: SageAnswer; report: SageReport } {
  const title = L(lang, `Top members compared (${periodLabel})`, `সেরা সদস্যদের তুলনা (${periodLabel})`);
  if (rows.length === 0) {
    return {
      answer: { text: L(lang, `No conversions in your scope for ${periodLabel} yet — nothing to compare.`, `${periodLabel}-এ আপনার স্কোপে Convert হয়নি — তুলনা করার কিছু নেই।`) },
      report: { dataset: 'compare-members', title, columns: ['Name', 'Converted', 'Premium (BDT)'], rows: [] },
    };
  }
  const lines = rows.map((r, i) => `${i + 1}. ${r.name} — ${r.converted} converted · ${money(r.premium)}`);
  const lead = rows.length >= 2
    ? L(lang, `${rows[0].name} leads ${rows[1].name} by ${money(rows[0].premium - rows[1].premium)} premium.`,
        `${rows[0].name}, ${rows[1].name}-এর চেয়ে ${money(rows[0].premium - rows[1].premium)} প্রিমিয়ামে এগিয়ে।`)
    : '';
  return {
    answer: { text: `${title}:\n${lines.join('\n')}${lead ? `\n${lead}` : ''}` },
    report: {
      dataset: 'compare-members',
      title,
      columns: ['Name', 'Converted', 'Premium (BDT)'],
      rows: rows.map((r) => [r.name, r.converted, Math.round(r.premium)]),
    },
  };
}

export const SAGE_EXPORT_FORMAT_LABEL: Record<SageExportFormat, string> = {
  xlsx: 'Excel', pdf: 'PDF', png: 'Image',
};
