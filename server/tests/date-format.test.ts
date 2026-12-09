import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ddMmYyyyToIsoDate,
  ddMmYyyyToIsoDateTime,
  formatDateDdMmYyyy,
  formatDateTimeDdMmYyyy,
  formatDateWithWeekday,
  isoDateTimeToDdMmYyyy,
  isoDateToDdMmYyyy,
} from '../../src/modules/shared/utils/dateFormat.js';

/**
 * Mahadi, 2026-12-09: every date in LeadFlow displays/enters as
 * dd/mm/yyyy (EN + BN); storage/APIs stay ISO.
 */
describe('dateFormat — dd/mm/yyyy everywhere', () => {
  it('formats instants day-first, zero-padded, in Asia/Dhaka', () => {
    // 18:30 UTC on 4 Nov is 00:30 on 5 Nov in Dhaka.
    assert.equal(formatDateDdMmYyyy('2026-11-04T18:30:00Z'), '05/11/2026');
    assert.equal(formatDateDdMmYyyy('2026-12-09T04:00:00Z'), '09/12/2026');
    // A bare ISO calendar day never shifts.
    assert.equal(formatDateDdMmYyyy('2026-01-02'), '02/01/2026');
    assert.equal(formatDateDdMmYyyy(null), '—');
    assert.equal(formatDateDdMmYyyy('not a date', ''), '');
  });

  it('weekday and date-time variants stay dd/mm/yyyy', () => {
    assert.equal(formatDateWithWeekday('2026-12-09T04:00:00Z'), 'Wed, 09/12/2026');
    assert.equal(formatDateTimeDdMmYyyy('2026-12-09T04:05:00Z'), '09/12/2026, 10:05');
  });

  it('ISO <-> dd/mm/yyyy round-trips for date fields', () => {
    assert.equal(isoDateToDdMmYyyy('2026-12-09'), '09/12/2026');
    assert.equal(ddMmYyyyToIsoDate('09/12/2026'), '2026-12-09');
    assert.equal(ddMmYyyyToIsoDate('9/12/2026'), '2026-12-09');
    assert.equal(ddMmYyyyToIsoDate('09-12-2026'), '2026-12-09');
    // Not real calendar dates never parse.
    assert.equal(ddMmYyyyToIsoDate('31/02/2026'), '');
    assert.equal(ddMmYyyyToIsoDate('12/13/2026'), '');
    assert.equal(ddMmYyyyToIsoDate('2026-12-09'), '');
    assert.equal(ddMmYyyyToIsoDate(''), '');
  });

  it('datetime field text round-trips', () => {
    assert.equal(isoDateTimeToDdMmYyyy('2026-12-09T15:30'), '09/12/2026 15:30');
    assert.equal(ddMmYyyyToIsoDateTime('09/12/2026 15:30'), '2026-12-09T15:30');
    assert.equal(ddMmYyyyToIsoDateTime('09/12/2026'), '2026-12-09T00:00');
    assert.equal(ddMmYyyyToIsoDateTime('09/12/2026 25:30'), '');
  });

  it('no page renders a locale-dependent or month-name date', () => {
    const files = [
      'src/modules/leads/pages/AllLeads.tsx',
      'src/modules/leads/pages/Lead360.tsx',
      'src/modules/dashboard/pages/NcpProgress.tsx',
      'src/modules/roadshows/pages/RoadshowPage.tsx',
      'src/modules/settings/pages/Settings.tsx',
      'src/modules/team/pages/TeamKpiDrilldown.tsx',
      'src/modules/workbench/pages/DailyWorkbench.tsx',
      'src/modules/admin/pages/AuditLogPage.tsx',
      'server/services/MeetingNotificationService.ts',
      'server/services/OverdueEscalationService.ts',
      'server/services/TeamKpiExportService.ts',
    ];
    for (const file of files) {
      const source = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
      assert.doesNotMatch(source, /toLocaleDateString\(\)/, `${file}: bare toLocaleDateString is locale-dependent`);
      assert.doesNotMatch(source, /month: 'short'|month: 'long'|dateStyle/, `${file}: month-name dates are not dd/mm/yyyy`);
    }
  });

  it('date entry goes through DateField (dd/mm/yyyy), not native locale inputs', () => {
    const files = [
      'src/modules/auth/pages/TaskCalendar.tsx',
      'src/modules/dashboard/components/AgentPerformance.tsx',
      'src/modules/dashboard/pages/NcpProgress.tsx',
      'src/modules/leads/pages/LeadList.tsx',
      'src/modules/leads/pages/Lead360.tsx',
      'src/modules/leads/pages/LeadUpdate.tsx',
      'src/modules/leads/pages/FollowUpStrategy.tsx',
      'src/modules/roadshows/pages/RoadshowPage.tsx',
      'src/modules/settings/pages/Settings.tsx',
      'src/modules/shared/components/AdvancedFilterPanel.tsx',
      'src/modules/workbench/pages/DailyWorkbench.tsx',
    ];
    for (const file of files) {
      const source = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
      assert.doesNotMatch(source, /type="date"|type="datetime-local"/, `${file}: native date input renders in device locale`);
      assert.match(source, /<DateField/, `${file}: uses DateField`);
    }
  });
});
