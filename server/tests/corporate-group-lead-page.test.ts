/**
 * corporate-group-lead-page.test.ts
 * ------------------------------------------------------------------
 * Page-level test for CorporateGroupLead (migration 065) — the audit
 * (2026-12-04) found the page had NO page-level test: the server
 * maths is pinned in corporate-group-leads.test.ts, but nothing
 * pinned that the PAGE renders those numbers in the right places.
 *
 * Two layers, the repo's established page-test style:
 *  1. SSR render (renderToStaticMarkup + MemoryRouter) — the shell
 *     renders: timeframe selector with all four periods and the
 *     loading state (data arrives via useEffect, which SSR skips).
 *  2. Source guards — the KPI cards read the summary's kpis, the
 *     Total Premium card opens the policies popup, the per-company
 *     and per-agent tables iterate the summary rows, the company
 *     row click filters the list, and the popup renders the
 *     converted policies (policy no / client / product / mode /
 *     sum assured / premium) behind the Total Premium number.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import CorporateGroupLead from '../../src/modules/leads/pages/CorporateGroupLead';

const repoRoot = path.resolve(import.meta.dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

describe('CorporateGroupLead page — SSR shell', () => {
  it('renders the timeframe selector with all four periods', () => {
    const html = renderToStaticMarkup(
      React.createElement(MemoryRouter, null, React.createElement(CorporateGroupLead)),
    );
    for (const label of ['This month', 'Last month', 'Last 3 months', 'This year']) {
      assert.ok(html.includes(label), `period "${label}" renders`);
    }
    assert.ok(html.includes('aria-label="Timeframe"'), 'the selector is labelled for assistive tech');
  });

  it('renders the loading state before data arrives (no fake zeros)', () => {
    const html = renderToStaticMarkup(
      React.createElement(MemoryRouter, null, React.createElement(CorporateGroupLead)),
    );
    assert.ok(html.includes('aria-label="Loading corporate leads"'), 'loading skeleton renders');
    assert.ok(!html.includes('Total Premium'), 'KPI cards wait for real data — no placeholder numbers');
  });
});

describe('CorporateGroupLead page — data paths (source guards)', () => {
  const page = read('src/modules/leads/pages/CorporateGroupLead.tsx');

  it('loads the summary and the corporate lead list together, scoped by company filter', () => {
    assert.ok(page.includes('leadService.getCorporateSummary(period)'), 'summary loads for the selected period');
    assert.ok(
      page.includes('leadService.getCorporateLeads(companyCode || undefined)'),
      'the list narrows by the selected company code',
    );
  });

  it('KPI cards render the summary kpis with their date bases labelled', () => {
    assert.ok(page.includes('summary.kpis.totalLeads'), 'Total Leads KPI');
    assert.ok(page.includes('summary.kpis.conversionRatio'), 'Conversion Ratio KPI');
    assert.ok(page.includes('summary.kpis.converted'), 'converted count under the ratio');
    assert.ok(page.includes('fmtMoney(summary.kpis.totalPremium)'), 'Total Premium KPI');
    assert.ok(page.includes('Created in {summary.period.label.toLowerCase()}'), 'leads-by-created basis is labelled');
  });

  it('the Total Premium card opens the converted-policies popup', () => {
    assert.ok(page.includes('onClick={() => setShowPolicies(true)}'), 'premium card is the popup trigger');
    assert.ok(page.includes('aria-label="Converted policies"'), 'popup is a labelled dialog');
    assert.ok(page.includes('summary.policies.map('), 'popup iterates the converted policies');
    for (const field of ['policy.policyNo', 'policy.clientName', 'policy.product', 'policy.payMode', 'policy.sumAssured', 'policy.premium']) {
      assert.ok(page.includes(field), `popup renders ${field}`);
    }
    assert.ok(
      page.includes('No policies converted in this period yet.'),
      'empty popup is honest, not a fabricated row',
    );
  });

  it('per-company table renders leads / converted / ratio / premium and filters on click', () => {
    assert.ok(page.includes('summary.byCompany.map('), 'company rows iterate the summary');
    for (const field of ['row.leads', 'row.converted', 'row.conversionRatio', 'row.premium']) {
      assert.ok(page.includes(field), `company row renders ${field}`);
    }
    assert.ok(page.includes('onClick={() => setCompanyCode(row.code)}'), 'company click filters the list');
    assert.ok(page.includes('aria-label="Remove company filter"'), 'the active filter chip can be removed');
  });

  it('per-agent coverage renders companies visited / leads / converted', () => {
    assert.ok(page.includes('summary.byAgent.map('), 'agent rows iterate the summary');
    for (const field of ['row.companies', 'row.leads', 'row.converted']) {
      assert.ok(page.includes(field), `agent row renders ${field}`);
    }
  });

  it('the lead list shows the company column and opens Lead360 on row click', () => {
    assert.ok(page.includes('lead.corporateClientName'), 'company name renders in the list');
    assert.ok(page.includes('lead.corporateClientCode'), 'company code renders in the list');
    assert.ok(page.includes('navigate(`/leads/${lead.id}`)'), 'row click opens the lead');
  });
});
