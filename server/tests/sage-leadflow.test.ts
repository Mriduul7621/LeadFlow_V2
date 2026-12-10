/**
 * sage-leadflow.test.ts — Sage in LeadFlow (Mahadi, 2026-12-10).
 * ------------------------------------------------------------------
 * Pins:
 *  (a) KB coverage: every topic answers in EN + BN, suggested
 *      questions resolve, how-to questions reach the KB (never a
 *      data answer), premium questions guide to the calculator and
 *      invent no number, unknown questions fall back honestly;
 *  (b) data-intent detection (EN / roman Bangla / Bangla script);
 *  (c) HTTP role-scope (demo parity): an employee's answers count
 *      only their own leads, search never leaks another team's
 *      lead, a leader sees their subtree, unauthenticated → 401;
 *  (d) wiring: /sage route + FEATURE_ROUTES EVERYONE, nav item in
 *      all four role workspaces, home tile, embedded mode keeps
 *      Sage (not Hub-owned), router mounted.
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
  SAGE_KB,
  SAGE_SUGGESTIONS,
  detectSageIntent,
  matchSageKb,
  sagePremiumGuide,
} from '../../src/modules/sage/sageEngine';

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf-8');

describe('Sage — knowledge base coverage', () => {
  it('every KB topic has EN + BN answers and keywords', () => {
    assert.ok(SAGE_KB.length >= 25, `KB topics: ${SAGE_KB.length}`);
    const ids = new Set<string>();
    for (const entry of SAGE_KB) {
      assert.ok(!ids.has(entry.id), `duplicate id ${entry.id}`);
      ids.add(entry.id);
      assert.ok(entry.keywords.length >= 2, entry.id);
      assert.ok(entry.answer.en.length > 40, entry.id);
      assert.ok(entry.answer.bn.length > 20, entry.id);
      if (entry.action) assert.ok(entry.action.to.startsWith('/'), entry.id);
    }
  });

  it('required topics are present', () => {
    const ids = new Set(SAGE_KB.map((e) => e.id));
    for (const id of [
      'add-lead', 'lead-statuses', 'followup-queue', 'workbench',
      'task-calendar', 'meetings', 'roadshows', 'corporate-leads',
      'targets-how', 'team-overview', 'leaderboard', 'organogram',
      'policy-lookup', 'bulk-upload', 'notifications',
      'roles-permissions', 'sign-in', 'forgot-password', 'app-update',
      'lead-search-how', 'reassign', 'delete-lead', 'convert-lead',
      'lead-quality', 'activities', 'sales-pipeline', 'ncp-progress',
      'data-sync', 'profile-settings', 'help-support',
    ]) {
      assert.ok(ids.has(id), `missing KB topic ${id}`);
    }
  });

  it('how-to questions reach the KB, not data answers', () => {
    const cases: Array<[string, string]> = [
      ['How do I add a new lead?', 'add-lead'],
      ['notun lead kivabe jog korbo?', 'add-lead'],
      ['How does the Follow-up Queue work?', 'followup-queue'],
      ['What are the lead statuses?', 'lead-statuses'],
      ['corporate lead kivabe add korbo?', 'corporate-leads'],
      ['bulk upload kivabe kore?', 'bulk-upload'],
      ['I forgot my password', 'forgot-password'],
      ['policy number diye ki hobe?', 'policy-lookup'],
      ['app update kivabe korbo?', 'app-update'],
    ];
    for (const [q, id] of cases) {
      const intent = detectSageIntent(q);
      assert.equal(intent.kind, 'kb', q);
      if (intent.kind === 'kb') assert.equal(intent.entry.id, id, q);
    }
  });

  it('premium questions guide to the calculator, never a number', () => {
    for (const q of ['premium koto hobe?', '30 bochor premium koto?', 'kisti koto?']) {
      assert.equal(detectSageIntent(q).kind, 'premium', q);
    }
    const guide = sagePremiumGuide('en').text + sagePremiumGuide('bn').text;
    assert.match(guide, /PremiumPulse/);
    assert.doesNotMatch(guide, /৳\s?\d/);
  });

  it('unknown questions fall back honestly with suggestions', () => {
    assert.equal(detectSageIntent('what is the weather in Dhaka?').kind, 'fallback');
    assert.equal(matchSageKb('zxqw vbnm'), null);
  });

  it('suggested questions all resolve to real intents', async () => {
    // Comparison/export suggestions resolve through sageSkills
    // (Mahadi 2026-12-10) — combined detection, same guarantee.
    const { detectComparison, detectExportFormat } =
      await import('../../src/modules/sage/sageSkills');
    const resolves = (q: string) =>
      detectSageIntent(q).kind !== 'fallback' ||
      detectComparison(q) !== null ||
      detectExportFormat(q) !== null;
    for (const s of SAGE_SUGGESTIONS) {
      assert.ok(resolves(s.en), s.en);
      assert.ok(resolves(s.bn), s.bn);
    }
  });
});

describe('Sage — data intent detection', () => {
  it('detects EN / roman / Bangla data questions', () => {
    const cases: Array<[string, string]> = [
      ['How many leads do I have?', 'my-leads'],
      ['amar koyta lead ache?', 'my-leads'],
      ['আমার কয়টা লিড আছে?', 'my-leads'],
      ['What follow-ups are due today?', 'due-today'],
      ['ajke follow-up ki ache?', 'due-today'],
      ['overdue koyta?', 'overdue'],
      ['What is my target this month?', 'my-target'],
      ['amar target koto?', 'my-target'],
      ['Show my team summary', 'team-summary'],
      ['who are the top performers?', 'top-performers'],
      ['next action ki?', 'next-actions'],
    ];
    for (const [q, intent] of cases) {
      const detected = detectSageIntent(q);
      assert.equal(detected.kind, 'data', q);
      if (detected.kind === 'data') assert.equal(detected.intent, intent, q);
    }
  });

  it('search extracts name / mobile / policy terms', () => {
    const byName = detectSageIntent('Search Rahim Uddin');
    assert.equal(byName.kind, 'data');
    if (byName.kind === 'data') {
      assert.equal(byName.intent, 'lead-search');
      assert.equal(byName.searchTerm, 'Rahim Uddin');
    }
    const byMobile = detectSageIntent('01712345678');
    assert.equal(byMobile.kind, 'data');
    if (byMobile.kind === 'data') assert.equal(byMobile.searchTerm, '01712345678');
  });
});

describe('Sage — HTTP role scope (demo parity)', () => {
  let savedUsers: any[];
  let savedLeads: any[];
  let savedTargets: any[];
  let app: any;

  const tokenFor = (user: any) =>
    jwt.sign(
      { id: user.id, employeeId: user.employeeId, role: user.role, email: user.email },
      JWT_SECRET,
      { expiresIn: '1h' },
    );

  const leader = {
    id: 'sage-leader', employeeId: 'SAGE-L', fullName: 'Leader One', name: 'Leader One',
    email: 'leader@sage.test', role: 'EMPLOYEE', roleCode: 'EMPLOYEE', status: 'Active',
  };
  const agentA = {
    id: 'sage-a', employeeId: 'SAGE-A', fullName: 'Agent A', name: 'Agent A',
    email: 'a@sage.test', role: 'EMPLOYEE', roleCode: 'EMPLOYEE', status: 'Active',
    managerId: 'SAGE-L',
  };
  const agentB = {
    id: 'sage-b', employeeId: 'SAGE-B', fullName: 'Agent B', name: 'Agent B',
    email: 'b@sage.test', role: 'EMPLOYEE', roleCode: 'EMPLOYEE', status: 'Active',
  };

  const lead = (id: string, name: string, assignedTo: string, status: string, next?: string) => ({
    id, prospectName: name, mobile: '01700000000', profession: '', area: '',
    source: 'Test', assignedTo, currentStatus: status, projectedNCP: 0,
    collectedNCP: 0, timestamp: new Date().toISOString(),
    nextFollowUpDate: next,
  });

  before(async () => {
    delete process.env.DATABASE_URL;
    savedUsers = [...((fallbackStore as any).users || [])];
    savedLeads = [...((fallbackStore as any).leads || [])];
    savedTargets = [...((fallbackStore as any).targets || [])];
    (fallbackStore as any).users = [leader, agentA, agentB];
    const tomorrow = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
    const yesterday = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    (fallbackStore as any).leads = [
      lead('sl-1', 'Alpha Customer', 'SAGE-A', 'Interested', tomorrow),
      lead('sl-2', 'Alpha Two', 'SAGE-A', 'New', yesterday),
      lead('sl-3', 'Beta Secret', 'SAGE-B', 'Interested', tomorrow),
      lead('sl-4', 'Beta Two', 'SAGE-B', 'Converted'),
      lead('sl-5', 'Beta Three', 'SAGE-B', 'New'),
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
  });

  const ask = (user: any, question: string) =>
    request(app)
      .post('/api/sage/ask')
      .set('Authorization', `Bearer ${tokenFor(user)}`)
      .send({ question, lang: 'en' });

  it('unauthenticated → 401', async () => {
    const res = await request(app).post('/api/sage/ask').send({ question: 'hi' });
    assert.equal(res.status, 401);
  });

  it('my-leads counts only the caller\'s own leads', async () => {
    const res = await ask(agentA, 'How many leads do I have?');
    assert.equal(res.status, 200);
    assert.match(res.body.data.answer, /2 leads assigned to you/);
    assert.doesNotMatch(res.body.data.answer, /Beta/);
  });

  it('search never leaks another team\'s lead', async () => {
    const res = await ask(agentA, 'Search Beta Secret');
    assert.equal(res.status, 200);
    assert.match(res.body.data.answer, /no lead matching/);
    const own = await ask(agentA, 'Search Alpha Customer');
    assert.match(own.body.data.answer, /Alpha Customer/);
  });

  it('overdue is scoped to the caller', async () => {
    const res = await ask(agentA, 'overdue koyta?');
    assert.match(res.body.data.answer, /1 overdue/);
    assert.match(res.body.data.answer, /Alpha Two/);
    assert.doesNotMatch(res.body.data.answer, /Beta/);
  });

  it('leader team summary includes the subtree, not outsiders', async () => {
    const res = await ask(leader, 'Show my team summary');
    assert.equal(res.status, 200);
    // Leader + Agent A = 2 members, 2 leads in scope (B's 3 excluded).
    assert.match(res.body.data.answer, /2 member\(s\), 2 lead\(s\)/);
  });

  it('KB + premium + fallback answers over HTTP', async () => {
    const kb = await ask(agentA, 'How do I add a new lead?');
    assert.equal(kb.body.data.intent, 'kb');
    assert.equal(kb.body.data.action.to, '/leads/new');
    const premium = await ask(agentA, 'premium koto hobe?');
    assert.equal(premium.body.data.intent, 'premium');
    assert.doesNotMatch(premium.body.data.answer, /৳\s?\d/);
    const fallback = await ask(agentA, 'weather ki ajke?');
    assert.equal(fallback.body.data.intent, 'fallback');
    assert.ok(fallback.body.data.suggestions.length > 0);
  });
});

describe('Sage — wiring', () => {
  it('/sage route + EVERYONE gate + router mounted', () => {
    assert.match(read('src/App.tsx'), /path: '\/sage'/);
    assert.match(read('src/layouts/featureRouteAccess.ts'), /'\/sage': \{ route: '\/sage', path: '\/sage', roles: EVERYONE \}/);
    assert.match(read('server/routes/production.routes.ts'), /router\.use\(sageRouter\)/);
  });

  it('NO nav item, NO home tile — side avatar placement (Mahadi 2026-12-10)', () => {
    const nav = read('src/layouts/enterpriseNav.ts');
    assert.equal((nav.match(/label: 'Sage', path: '\/sage'/g) || []).length, 0);
    assert.doesNotMatch(read('src/modules/workspace/pages/EnterpriseHome.tsx'), /\/sage/);
    assert.match(read('src/layouts/AppLayout.tsx'), /SageFloatingAvatar/);
  });

  it('embedded mode keeps Sage (not Hub-owned)', () => {
    const hubEntry = read('src/modules/auth/services/hubEntry.ts');
    assert.doesNotMatch(hubEntry, /'\/sage'/);
  });
});

describe('Sage — MD knowledge base + memory (Mahadi 2026-12-10)', () => {
  it('seed MD file parses to exactly the seed topics (no drift)', async () => {
    const { parseSageKbMarkdown, SAGE_KB } = await import('../../src/modules/sage/sageEngine');
    const md = read('src/modules/sage/knowledge/leadflow-kb.md');
    const parsed = parseSageKbMarkdown(md);
    assert.deepEqual(parsed.errors, []);
    assert.deepEqual(
      parsed.entries.map((e: any) => e.id),
      SAGE_KB.map((e) => e.id),
    );
    assert.equal(parsed.version, 1);
  });

  it('memory resolves follow-up references, topics switch freely', async () => {
    const { resolveSageContext, updateSageMemory, detectSageIntent } =
      await import('../../src/modules/sage/sageEngine');
    let memory: any = { recentTopics: [] };
    memory = updateSageMemory(memory, detectSageIntent('Search Alpha Customer'));
    assert.equal(memory.lastSearchTerm, 'Alpha Customer');
    const followUp = resolveSageContext('oi lead-tar ki holo?', memory);
    assert.equal(followUp?.kind, 'data');
    if (followUp?.kind === 'data') {
      assert.equal(followUp.intent, 'lead-search');
      assert.equal(followUp.searchTerm, 'Alpha Customer');
    }
    // Topic switch: a fresh target question is not trapped by memory.
    assert.equal(resolveSageContext('amar target koto?', memory), null);
    assert.equal(detectSageIntent('amar target koto?').kind, 'data');
  });
});

describe('Sage — KB admin + multi-topic HTTP (demo parity)', () => {
  let savedUsers: any[];
  let savedLeads: any[];
  let app: any;

  const admin = {
    id: 'sage-admin', employeeId: 'SAGE-ADM', fullName: 'Admin One', name: 'Admin One',
    email: 'admin@sage.test', role: 'ADMIN', roleCode: 'ADMIN', status: 'Active',
  };
  const agent = {
    id: 'sage-agent', employeeId: 'SAGE-AG', fullName: 'Agent One', name: 'Agent One',
    email: 'agent@sage.test', role: 'EMPLOYEE', roleCode: 'EMPLOYEE', status: 'Active',
  };
  const tokenFor = (user: any) =>
    jwt.sign({ id: user.id, employeeId: user.employeeId, role: user.role, email: user.email }, JWT_SECRET, { expiresIn: '1h' });
  const auth = (user: any) => ({ Authorization: `Bearer ${tokenFor(user)}` });

  const newRuleMd = [
    '# LeadFlow Sage Knowledge Base',
    'Version: 2',
    'Effective: 2026-12-10',
    '',
    '## add-lead | Add a lead',
    'Keywords: add lead, new lead',
    'Action: /leads/new | Add a lead | লিড যোগ করুন',
    '### EN',
    'NEW RULE: every new lead must be called within 30 minutes.',
    '### BN',
    'নতুন নিয়ম: প্রতিটি নতুন লিডে ৩০ মিনিটের মধ্যে কল করতে হবে।',
    '',
  ].join('\n');

  before(async () => {
    delete process.env.DATABASE_URL;
    savedUsers = [...((fallbackStore as any).users || [])];
    savedLeads = [...((fallbackStore as any).leads || [])];
    (fallbackStore as any).users = [admin, agent];
    (fallbackStore as any).leads = [{
      id: 'sl-x', prospectName: 'Alpha Customer', mobile: '01700000000',
      profession: '', area: '', source: 'Test', assignedTo: 'SAGE-AG',
      currentStatus: 'Interested', projectedNCP: 0, collectedNCP: 0,
      timestamp: new Date().toISOString(),
    }];
    const mod = await import('../routes/production.routes.js');
    app = express();
    app.use(express.json());
    app.use('/api', mod.default);
  });

  after(async () => {
    // Leave no uploaded KB behind for other suites.
    await request(app).delete('/api/sage/kb').set(auth(admin)).send({ confirm: true });
    (fallbackStore as any).users = savedUsers;
    (fallbackStore as any).leads = savedLeads;
  });

  it('KB management is admin-only (agent → 403 on every endpoint)', async () => {
    assert.equal((await request(app).get('/api/sage/kb').set(auth(agent))).status, 403);
    assert.equal((await request(app).get('/api/sage/kb/download').set(auth(agent))).status, 403);
    assert.equal((await request(app).post('/api/sage/kb/preview').set(auth(agent)).send({ contentMd: newRuleMd })).status, 403);
    assert.equal((await request(app).post('/api/sage/kb').set(auth(agent)).send({ contentMd: newRuleMd, confirm: true })).status, 403);
    assert.equal((await request(app).delete('/api/sage/kb').set(auth(agent)).send({ confirm: true })).status, 403);
  });

  it('download returns the seed MD; preview counts topics; save needs confirm', async () => {
    const download = await request(app).get('/api/sage/kb/download').set(auth(admin));
    assert.equal(download.status, 200);
    assert.match(download.text, /# LeadFlow Sage Knowledge Base/);
    assert.match(download.text, /## add-lead/);

    const preview = await request(app).post('/api/sage/kb/preview').set(auth(admin)).send({ contentMd: newRuleMd });
    assert.equal(preview.body.data.ok, true);
    assert.equal(preview.body.data.topicCount, 1);

    const noConfirm = await request(app).post('/api/sage/kb').set(auth(admin)).send({ contentMd: newRuleMd });
    assert.equal(noConfirm.status, 400);
  });

  it('upload → Sage answers from the NEW rule immediately; delete → seed fallback', async () => {
    const save = await request(app).post('/api/sage/kb').set(auth(admin))
      .send({ contentMd: newRuleMd, confirm: true });
    assert.equal(save.status, 200);
    assert.equal(save.body.data.topicCount, 1);
    assert.equal(save.body.data.version, 2);

    const answer = await request(app).post('/api/sage/ask').set(auth(agent))
      .send({ question: 'How do I add a new lead?', lang: 'en' });
    assert.match(answer.body.data.answer, /NEW RULE: every new lead must be called within 30 minutes/);
    assert.equal(answer.body.data.kbVersion, 2);

    const del = await request(app).delete('/api/sage/kb').set(auth(admin)).send({ confirm: true });
    assert.equal(del.status, 200);
    assert.equal(del.body.data.source, 'seed');

    const seedAnswer = await request(app).post('/api/sage/ask').set(auth(agent))
      .send({ question: 'How do I add a new lead?', lang: 'en' });
    assert.doesNotMatch(seedAnswer.body.data.answer, /NEW RULE/);
    assert.equal(seedAnswer.body.data.kbVersion, 1);
  });

  it('invalid MD is rejected with errors, nothing saved', async () => {
    const bad = await request(app).post('/api/sage/kb').set(auth(admin))
      .send({ contentMd: '# nothing here', confirm: true });
    assert.equal(bad.status, 400);
    const meta = await request(app).get('/api/sage/kb').set(auth(admin));
    assert.equal(meta.body.data.source, 'seed');
  });

  it('multi-topic conversation + memory resolution over HTTP', async () => {
    const ask = (question: string, memory?: any) =>
      request(app).post('/api/sage/ask').set(auth(agent)).send({ question, lang: 'en', memory });

    const leads = await ask('How many leads do I have?');
    assert.match(leads.body.data.answer, /1 lead assigned to you/);
    const target = await ask('amar target koto?', leads.body.data.memory);
    assert.equal(target.body.data.intent, 'my-target');
    const howto = await ask('How does the Follow-up Queue work?', target.body.data.memory);
    assert.equal(howto.body.data.intent, 'kb');
    const search = await ask('Search Alpha Customer', howto.body.data.memory);
    assert.match(search.body.data.answer, /Alpha Customer/);
    const followUp = await ask('oi lead-tar ki holo?', search.body.data.memory);
    assert.equal(followUp.body.data.intent, 'lead-search');
    assert.match(followUp.body.data.answer, /Alpha Customer/);
  });

  it('embedded hiding: KB panel gated on admin + not embedded in source', () => {
    const page = read('src/modules/sage/pages/SagePage.tsx');
    assert.match(page, /isAdmin && !embedded \? <SageKbAdminPanel/);
    assert.match(page, /resolveEmbeddedHubMode\(\)/);
  });
});
