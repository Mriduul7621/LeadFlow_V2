/**
 * dateFormat — the ONE date display/input format for LeadFlow
 * (Mahadi, 2026-12-09): dd/mm/yyyy everywhere a date is shown or
 * entered, EN and BN alike. Internal storage and APIs stay ISO
 * (yyyy-mm-dd / ISO instants); only the surface changes.
 *
 * All formatting is in Asia/Dhaka business time, zero-padded,
 * locale-independent (a phone set to en-US must never flip a date
 * to mm/dd/yyyy).
 */

const DHAKA = 'Asia/Dhaka';

const partsFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: DHAKA,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const weekdayFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: DHAKA,
  weekday: 'short',
});

function toDate(value: string | number | Date | null | undefined): Date | null {
  if (value === null || value === undefined || value === '') return null;
  // A bare yyyy-mm-dd is a Dhaka calendar day, not a UTC instant:
  // anchor it at Dhaka noon so the displayed day never shifts.
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [y, m, d] = value.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d, 6, 0, 0));
  }
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function dhakaParts(date: Date): { dd: string; mm: string; yyyy: string; hh: string; min: string } {
  const parts = partsFormatter.formatToParts(date);
  const pick = (type: string): string => parts.find(p => p.type === type)?.value ?? '';
  return {
    dd: pick('day'),
    mm: pick('month'),
    yyyy: pick('year'),
    hh: pick('hour'),
    min: pick('minute'),
  };
}

/** dd/mm/yyyy in Asia/Dhaka. Empty/invalid → fallback (default '—'). */
export function formatDateDdMmYyyy(
  value: string | number | Date | null | undefined,
  fallback = '—',
): string {
  const date = toDate(value);
  if (!date) return fallback;
  const { dd, mm, yyyy } = dhakaParts(date);
  return `${dd}/${mm}/${yyyy}`;
}

/** "Wed, dd/mm/yyyy" in Asia/Dhaka. */
export function formatDateWithWeekday(
  value: string | number | Date | null | undefined,
  fallback = '—',
): string {
  const date = toDate(value);
  if (!date) return fallback;
  return `${weekdayFormatter.format(date)}, ${formatDateDdMmYyyy(date)}`;
}

/** "dd/mm/yyyy, HH:mm" (24-hour Dhaka time). */
export function formatDateTimeDdMmYyyy(
  value: string | number | Date | null | undefined,
  fallback = '—',
): string {
  const date = toDate(value);
  if (!date) return fallback;
  const { dd, mm, yyyy, hh, min } = dhakaParts(date);
  return `${dd}/${mm}/${yyyy}, ${hh}:${min}`;
}

/** ISO yyyy-mm-dd → dd/mm/yyyy (for date-field display). */
export function isoDateToDdMmYyyy(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

/**
 * Parse a typed dd/mm/yyyy (also accepts d/m/yyyy and dd-mm-yyyy)
 * into ISO yyyy-mm-dd. Returns '' when the text is not a real
 * calendar date.
 */
export function ddMmYyyyToIsoDate(text: string): string {
  const match = text.trim().match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (!match) return '';
  const d = Number(match[1]);
  const m = Number(match[2]);
  const y = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > 31) return '';
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** yyyy-mm-ddTHH:mm (datetime-local value) → "dd/mm/yyyy HH:mm". */
export function isoDateTimeToDdMmYyyy(value: string): string {
  const match = value.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
  if (!match) return '';
  return `${isoDateToDdMmYyyy(match[1])} ${match[2]}`;
}

/**
 * Parse a typed "dd/mm/yyyy HH:mm" (time optional, 24-hour) into a
 * datetime-local value yyyy-mm-ddTHH:mm. '' when not a real date.
 */
export function ddMmYyyyToIsoDateTime(text: string): string {
  const match = text.trim().match(/^(\d{1,2}[/-]\d{1,2}[/-]\d{4})(?:[ ,]+(\d{1,2}):(\d{2}))?$/);
  if (!match) return '';
  const iso = ddMmYyyyToIsoDate(match[1]);
  if (!iso) return '';
  const hh = match[2] === undefined ? 0 : Number(match[2]);
  const min = match[3] === undefined ? 0 : Number(match[3]);
  if (hh > 23 || min > 59) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${iso}T${pad(hh)}:${pad(min)}`;
}
