/**
 * sage-gemini-export.test.ts — Sage Gemini + comparison + export
 * skills (Mahadi, 2026-12-10).
 * Pins: Gemini absent/error → deterministic fallback (mocked, no
 * live calls), grounding prompt rules, rate limit, key never in
 * client source, comparison detection + math, export file
 * generation (xlsx/pdf valid + branded + scoped), multi-question
 * part-by-part answers, format-named export delivery.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';

import { fallbackStore } from '../fallbackStore.js';
import { JWT_SECRET } from '../routes/production/shared.js';
import {
  detectComparison,
  detectExportFormat,
  formatMonthComparison,
  splitSageQuestions,
} from '../../src/modules/sage/sageSkills';
import {
  buildSageGeminiPrompt,
  composeWithGemini,
  resetSageGeminiRateLimitForTests,
  sageGeminiRateAllowed,
  SAGE_GEMINI_RATE_LIMIT,
} from '../services/SageGeminiService.js';
import { buildSageExcel, buildSagePdf } from '../services/SageExportService.js';

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf-8');

describe('Sage skills — detection', () => {
  it('export format detection EN/roman/BN', () => {
    assert.equal(detectExportFormat('Overdue list Excel dao'), 'xlsx');
    assert.equal(detectExportFormat('team summary pdf dao'), 'pdf');
    assert.equal(detectExportFormat('amar lead image dao'), 'png');
    assert.equal(detectExportFormat('chobi dao'), 'png');
    assert.equal(detectExportFormat('how many leads do I have?'), null);
  });

  it('comparison detection', () => {
    assert.equal(detectComparison('Compare this month with last month'), 'months');
    assert.equal(detectComparison('ei mash ar goto mash tulona koro'), 'months');
    assert.equal(detectComparison('status onujayi compare koro'), 'status');
    assert.equal(detectComparison('member compare koro'), 'members');
    assert.equal(detectComparison('how many leads?'), null);
  });

  it('multi-question split', () => {
    assert.deepEqual(
      splitSageQuestions('How many leads do I have? What is my target?'),
      ['How many leads do I have', 'What is my target'],
    );
    assert.equal(splitSageQuestions('How many leads do I have?').length, 1);
  });

  it('month comparison math + insight', () => {
    const { answer, report } = formatMonthComparison('en',
      { label: 'December 2026', leadsCreated: 10, converted: 4, premium: 40000 },
      { label: 'November 2026', leadsCreated: 8, converted: 2, premium: 20000 });
    assert.match(answer.text, /New leads: 10 \(November 2026: 8\)/);
    assert.match(answer.text, /Converted: 4/);
    assert.match(answer.text, /moving up/);
    assert.deepEqual(report.rows[1], ['Converted', 4, 2]);
  });
});

describe('Sage Gemini — grounding + fallback (mocked)', () => {
  it('prompt carries hard grounding rules + exact facts', () => {
    const prompt = buildSageGeminiPrompt({
      question: 'amar obostha ki?', lang: 'en',
      groundedAnswer: 'You have 2 leads assigned to you.',
      kbContext: 'Follow-up Queue: groups leads.',
    });
    assert.match(prompt, /Never invent a number/);
    assert.match(prompt, /You have 2 leads/);
    assert.match(prompt, /never calculate/i);
  });

  it('no key → null (deterministic fallback)', async () => {
    const out = await composeWithGemini(
      { question: 'hi', lang: 'en', groundedAnswer: 'facts', kbContext: '' },
      { apiKey: '' },
    );
    assert.equal(out, null);
  });

  it('API error / quota → null, never throws', async () => {
    const failing = (async () => ({ ok: false, status: 429, json: async () => ({}) })) as any;
    const out = await composeWithGemini(
      { question: 'hi', lang: 'en', groundedAnswer: 'facts', kbContext: '' },
      { apiKey: 'test-key', fetchFn: failing },
    );
    assert.equal(out, null);
    const throwing = (async () => { throw new Error('network'); }) as any;
    assert.equal(await composeWithGemini(
      { question: 'hi', lang: 'en', groundedAnswer: 'facts', kbContext: '' },
      { apiKey: 'test-key', fetchFn: throwing },
    ), null);
  });

  it('mocked success returns composed text, key in header only', async () => {
    let seenUrl = '';
    let seenHeaders: any = null;
    const ok = (async (url: string, init: any) => {
      seenUrl = url;
      seenHeaders = init.headers;
      return {
        ok: true,
        json: async () => ({ candidates: [{ content: { parts: [{ text: 'Warm composed answer.' }] } }] }),
      };
    }) as any;
    const out = await composeWithGemini(
      { question: 'hi', lang: 'en', groundedAnswer: 'facts', kbContext: '' },
      { apiKey: 'test-key', fetchFn: ok },
    );
    assert.equal(out, 'Warm composed answer.');
    assert.match(seenUrl, /generativelanguage\.googleapis\.com/);
    assert.equal(seenHeaders['x-goog-api-key'], 'test-key');
    assert.doesNotMatch(seenUrl, /test-key/);
  });

  it('per-user rate limit', () => {
    resetSageGeminiRateLimitForTests();
    for (let i = 0; i < SAGE_GEMINI_RATE_LIMIT; i += 1) {
      assert.equal(sageGeminiRateAllowed('user-1'), true);
    }
    assert.equal(sageGeminiRateAllowed('user-1'), false);
    assert.equal(sageGeminiRateAllowed('user-2'), true);
    resetSageGeminiRateLimitForTests();
  });

  it('GEMINI_API_KEY never referenced in client source', () => {
    const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
    const offenders = walk(path.join(process.cwd(), 'src'))
      .filter((f) => /\.(ts|tsx)$/.test(f))
      .filter((f) => fs.readFileSync(f, 'utf8').includes('GEMINI_API_KEY'));
    assert.deepEqual(offenders, []);
  });
});

describe('Sage export — file generation', () => {
  const report = {
    dataset: 'overdue' as const,
    title: 'Overdue follow-ups',
    columns: ['Name', 'Mobile', 'Status', 'Next date'],
    rows: [['Alpha Customer', '01700000000', 'Interested', '09/12/2026']],
  };

  it('xlsx is a valid branded workbook', async () => {
    const buffer = await buildSageExcel(report);
    assert.equal(buffer.subarray(0, 2).toString(), 'PK'); // zip signature
    const ExcelJS = (await import('exceljs')).default as any;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const sheet = wb.worksheets[0];
    assert.match(String(sheet.getCell('A1').value), /Shanta Life/);
    assert.equal(sheet.getCell('A2').value, 'Overdue follow-ups');
    assert.equal(sheet.getRow(6).values[1], 'Alpha Customer');
  });

  it('pdf is a valid branded document', () => {
    const buffer = buildSagePdf(report);
    const text = buffer.toString('latin1');
    assert.ok(text.startsWith('%PDF-1.4'));
    assert.match(text, /Shanta Life/);
    assert.match(text, /Alpha Customer/);
    assert.match(text, /%%EOF$/);
  });
});

describe('Sage skills — HTTP (demo parity, scoped)', () => {
  let app: any;
  let savedUsers: any[];
  let savedLeads: any[];
  let savedTargets: any[];
  const savedKey = process.env.GEMINI_API_KEY;

  const agentA = {
    id: 'sageg-a', employeeId: 'SAGEG-A', fullName: 'Agent A', name: 'Agent A',
    email: 'a@sageg.test', role: 'EMPLOYEE', roleCode: 'EMPLOYEE', status: 'Active',
  };
  const agentB = {
    id: 'sageg-b', employeeId: 'SAGEG-B', fullName: 'Agent B', name: 'Agent B',
    email: 'b@sageg.test', role: 'EMPLOYEE', roleCode: 'EMPLOYEE', status: 'Active',
  };
  const tokenFor = (user: any) => jwt.sign(
    { id: user.id, employeeId: user.employeeId, role: user.role, email: user.email },
    JWT_SECRET, { expiresIn: '1h' },
  );

  before(async () => {
    delete process.env.DATABASE_URL;
    delete process.env.GEMINI_API_KEY; // deterministic fallback path
    savedUsers = [...((fallbackStore as any).users || [])];
    savedLeads = [...((fallbackStore as any).leads || [])];
    savedTargets = [...((fallbackStore as any).targets || [])];
    (fallbackStore as any).users = [agentA, agentB];
    const now = new Date();
    const yesterday = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const lead = (id: string, name: string, assignedTo: string, status: string, extra: any = {}) => ({
      id, prospectName: name, mobile: '01700000000', profession: '', area: '',
      source: 'Test', assignedTo, currentStatus: status, projectedNCP: 0,
      collectedNCP: 0, timestamp: now.toISOString(), createdAt: now.toISOString(), ...extra,
    });
    (fallbackStore as any).leads = [
      lead('sg-1', 'Alpha Overdue', 'SAGEG-A', 'Interested', { nextFollowUpDate: yesterday }),
      lead('sg-2', 'Alpha Won', 'SAGEG-A', 'Converted', { collectedNCP: 15000 }),
      lead('sg-3', 'Beta Secret', 'SAGEG-B', 'Interested', { nextFollowUpDate: yesterday }),
    ];
    (fallbackStore as any).targets = [];
    const mod = await import('../routes/production.routes.js');
    app = express();
    app.use(express.json());
    app.use('/api', mod.default);
  });

  after(() => {
    (fallbackStore as any).users = savedUsers;
    (fallbackStore as any).leads = savedLeads;
    (fallbackStore as any).targets = savedTargets;
    if (savedKey) process.env.GEMINI_API_KEY = savedKey;
  });

  const ask = (user: any, question: string) => request(app)
    .post('/api/sage/ask')
    .set('Authorization', `Bearer ${tokenFor(user)}`)
    .send({ question, lang: 'en' });

  it('comparison answer is scoped + carries report', async () => {
    const res = await ask(agentA, 'Compare this month with last month');
    assert.equal(res.status, 200);
    assert.equal(res.body.data.intent, 'compare-months');
    assert.match(res.body.data.answer, /Converted: 1/);
    assert.equal(res.body.data.report.dataset, 'compare-months');
    assert.doesNotMatch(res.body.data.answer, /Beta/);
  });

  it('multi-question answered part by part', async () => {
    const res = await ask(agentA, 'How many leads do I have? What is my target?');
    assert.equal(res.status, 200);
    assert.match(res.body.data.answer, /2 leads assigned to you/);
    assert.match(res.body.data.answer, /target/i);
    assert.equal(res.body.data.intent, 'my-leads+my-target');
  });

  it('named format delivers export descriptor, scoped rows only', async () => {
    const res = await ask(agentA, 'Overdue list Excel dao');
    assert.equal(res.status, 200);
    assert.equal(res.body.data.exportFormat, 'xlsx');
    assert.equal(res.body.data.report.dataset, 'overdue');
    const flat = JSON.stringify(res.body.data.report.rows);
    assert.match(flat, /Alpha Overdue/);
    assert.doesNotMatch(flat, /Beta/);
  });

  it('export endpoint: xlsx + pdf files, scoped, auth enforced', async () => {
    const xlsx = await request(app)
      .post('/api/sage/export')
      .set('Authorization', `Bearer ${tokenFor(agentA)}`)
      .send({ dataset: 'overdue', format: 'xlsx', lang: 'en' })
      .buffer(true)
      .parse((res: any, cb: any) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    assert.equal(xlsx.status, 200);
    assert.match(String(xlsx.headers['content-disposition']), /sage-overdue-.*\.xlsx/);
    assert.equal((xlsx.body as Buffer).subarray(0, 2).toString(), 'PK');

    const pdf = await request(app)
      .post('/api/sage/export')
      .set('Authorization', `Bearer ${tokenFor(agentA)}`)
      .send({ dataset: 'compare-months', format: 'pdf', lang: 'en' })
      .buffer(true)
      .parse((res: any, cb: any) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    assert.equal(pdf.status, 200);
    assert.ok((pdf.body as Buffer).toString('latin1').startsWith('%PDF'));

    const anon = await request(app).post('/api/sage/export').send({ dataset: 'overdue', format: 'xlsx' });
    assert.equal(anon.status, 401);
    const bad = await request(app)
      .post('/api/sage/export')
      .set('Authorization', `Bearer ${tokenFor(agentA)}`)
      .send({ dataset: 'all-users', format: 'xlsx' });
    assert.equal(bad.status, 400);
  });

  it('no Gemini key → deterministic answer, source pinned', async () => {
    const res = await ask(agentA, 'weather ki ajke, ki korbo bolo to?');
    assert.equal(res.status, 200);
    assert.equal(res.body.data.source, 'deterministic');
    assert.ok(res.body.data.answer.length > 10);
  });

  it('premium still guides, never a number, even with export words', async () => {
    const res = await ask(agentA, 'premium koto hobe pdf dao');
    assert.equal(res.body.data.intent, 'premium');
    assert.doesNotMatch(res.body.data.answer, /৳\s?\d/);
  });
});

describe('Sage skills — wiring', () => {
  it('page has Excel/PDF/Image buttons + canvas image export', () => {
    const page = read('src/modules/sage/pages/SagePage.tsx');
    assert.match(page, /downloadReportImage/);
    assert.match(page, /\/api\/sage\/export/);
    assert.match(page, / Excel\n/);
    assert.match(page, / PDF\n/);
    assert.match(page, / Image\n/);
  });
});
