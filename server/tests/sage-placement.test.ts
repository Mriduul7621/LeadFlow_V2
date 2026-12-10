/**
 * sage-placement.test.ts — Sage placement = Agent Hub style
 * (Mahadi, 2026-12-10): side avatar, never a tile, never a nav
 * entry; chat UX parity (language-first, categories hidden until
 * chosen, bold renders bold, composer +/mic/arrow plain icons);
 * attachment honesty; self-reload on new version.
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
  SAGE_CATEGORIES,
  checkSageAttachment,
  sageAttachmentAck,
  sageBoldSegments,
} from '../../src/modules/sage/sageChatUx';
import {
  entryAssetFromHtml,
  shouldReloadForUpdate,
} from '../../src/utils/chunkRecovery';
import { buildEnterpriseNavGroups } from '../../src/layouts/enterpriseNav';

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf-8');

describe('Sage placement — side avatar, no tile, no nav', () => {
  it('no Sage item in any role nav (all four workspaces)', () => {
    for (const role of ['admin', 'manager', 'teamLead', 'agent'] as const) {
      const groups = buildEnterpriseNavGroups({
        canOpen: () => true,
        canAccess: () => true,
        grantsSettled: true,
        role,
      } as any);
      const labels = groups.flatMap((g) => g.items.map((i) => i.label));
      assert.ok(!labels.includes('Sage'), `${role} nav must not carry Sage`);
      const paths = groups.flatMap((g) => g.items.map((i) => i.path));
      assert.ok(!paths.includes('/sage'), `${role} nav must not link /sage`);
    }
  });

  it('home tile fully deleted', () => {
    const home = read('src/modules/workspace/pages/EnterpriseHome.tsx');
    assert.doesNotMatch(home, /\/sage|Sage|Sparkles/);
  });

  it('floating avatar mounted by AppLayout, hidden on /sage, LH character asset', () => {
    const layout = read('src/layouts/AppLayout.tsx');
    assert.match(layout, /SageFloatingAvatar/);
    const avatar = read('src/modules/sage/components/SageFloatingAvatar.tsx');
    assert.match(avatar, /to="\/sage"/);
    assert.match(avatar, /SAGE_AVATAR_DATA_URI/);
    assert.match(avatar, /location\.pathname === '\/sage'/);
    const asset = read('src/modules/sage/sageAvatar.ts');
    assert.match(asset, /data:image\/webp;base64,/);
    assert.match(asset, /beige fluffy character with graduation cap/);
  });

  it('avatar CSS sits above bottom nav, safe-area aware, below drawer/update overlay', () => {
    const css = read('src/index.css');
    const block = css.slice(css.indexOf('.lf-sage-avatar-btn'));
    assert.match(block, /position: fixed/);
    assert.match(block, /z-index: 12/);
    assert.match(block, /env\(safe-area-inset-bottom\)/);
    assert.match(block, /bottom: calc\(62px \+ 14px \+ env\(safe-area-inset-bottom\)\)/);
  });

  it('/sage route + EVERYONE gate stay (embedded + standalone)', () => {
    assert.match(read('src/App.tsx'), /path: '\/sage'/);
    assert.match(read('src/layouts/featureRouteAccess.ts'), /'\/sage': \{ route: '\/sage', path: '\/sage', roles: EVERYONE \}/);
    assert.doesNotMatch(read('src/modules/auth/services/hubEntry.ts'), /'\/sage'/);
  });
});

describe('Sage chat UX — Hub parity', () => {
  it('bold renders bold, star marks never show', () => {
    assert.deepEqual(sageBoldSegments('You have **5 leads** today'), [
      { text: 'You have ', bold: false },
      { text: '5 leads', bold: true },
      { text: ' today', bold: false },
    ]);
    const lone = sageBoldSegments('hello **world');
    assert.ok(!lone.some((s) => s.text.includes('*')));
    assert.deepEqual(sageBoldSegments('plain'), [{ text: 'plain', bold: false }]);
    const page = read('src/modules/sage/pages/SagePage.tsx');
    assert.match(page, /sageBoldSegments\(message\.text\)/);
    assert.match(page, /<strong key=\{i\}>/);
  });

  it('language selection first, options hide after choosing, categories guided', () => {
    const page = read('src/modules/sage/pages/SagePage.tsx');
    assert.match(page, /Choose your language/);
    assert.match(page, /chatLang === null \?/);
    assert.match(page, /SAGE_CATEGORIES\.map/);
    assert.ok(SAGE_CATEGORIES.length >= 4);
    for (const category of SAGE_CATEGORIES) {
      assert.ok(category.label.en && category.label.bn);
      assert.ok(category.questions.length >= 2);
      for (const q of category.questions) assert.ok(q.en && q.bn);
    }
  });

  it('composer: left +, right mic + arrow, plain icons, no send button/circle', () => {
    const page = read('src/modules/sage/pages/SagePage.tsx');
    assert.match(page, /<Plus className="h-6 w-6"/);
    assert.match(page, /<Mic className="h-6 w-6"/);
    assert.match(page, /<ArrowUp className="h-6 w-6"/);
    assert.doesNotMatch(page, /<Send\b|\bSend,/);
    assert.match(page, /accept=\{SAGE_ATTACHMENT_ACCEPT\}/);
    const css = read('src/index.css');
    assert.match(css, /\.lf-sage-icon-btn \{[^}]*background: none/);
    assert.match(css, /\.lf-sage-icon-btn \{[^}]*color: #111111/);
    assert.match(css, /\[data-theme='dark'\] \.lf-sage-icon-btn \{ color: #FFFFFF; \}/);
  });

  it('attachment validation + honest acknowledgement', () => {
    assert.equal(checkSageAttachment({ type: 'image/png', size: 1000 }).ok, true);
    assert.equal(checkSageAttachment({ type: 'video/mp4', size: 1000 }).kind, 'video');
    assert.equal(checkSageAttachment({ type: 'application/pdf', size: 1000 }).ok, false);
    assert.equal(checkSageAttachment({ type: 'image/png', size: 7 * 1024 * 1024 }).ok, false);
    assert.match(sageAttachmentAck('en', 'clip.mp4', 'video'), /cannot watch videos/);
    assert.match(sageAttachmentAck('bn', 'photo.jpg', 'image'), /ছবিটি পেয়েছি/);
  });

  it('back navigation returns to previous page', () => {
    assert.match(read('src/modules/sage/pages/SagePage.tsx'), /navigate\(-1\)/);
  });
});

describe('Update visibility — self-reload on new version', () => {
  it('entry asset parsing + reload decision', () => {
    assert.equal(
      entryAssetFromHtml('<script type="module" src="/assets/index-AbC123.js"></script>'),
      '/assets/index-AbC123.js',
    );
    assert.equal(entryAssetFromHtml('<html></html>'), null);
    assert.equal(shouldReloadForUpdate('/assets/index-a.js', '/assets/index-b.js', null), true);
    assert.equal(shouldReloadForUpdate('/assets/index-a.js', '/assets/index-a.js', null), false);
    assert.equal(shouldReloadForUpdate('/assets/index-a.js', '/assets/index-b.js', '/assets/index-b.js'), false);
    assert.equal(shouldReloadForUpdate(null, '/assets/index-b.js', null), false);
  });

  it('installed at boot, focus/visibility checked, no-store fetch', () => {
    assert.match(read('src/main.tsx'), /installUpdateVisibility\(\)/);
    const util = read('src/utils/chunkRecovery.ts');
    assert.match(util, /cache: 'no-store'/);
    assert.match(util, /visibilitychange/);
    assert.match(util, /window\.location\.reload\(\)/);
  });
});

describe('Sage attachment — HTTP honesty (no Gemini key)', () => {
  let app: any;
  let savedUsers: any[];
  let savedLeads: any[];
  const savedKey = process.env.GEMINI_API_KEY;
  const agent = {
    id: 'sagep-a', employeeId: 'SAGEP-A', fullName: 'Agent P', name: 'Agent P',
    email: 'p@sagep.test', role: 'EMPLOYEE', roleCode: 'EMPLOYEE', status: 'Active',
  };
  const token = jwt.sign(
    { id: agent.id, employeeId: agent.employeeId, role: agent.role, email: agent.email },
    JWT_SECRET, { expiresIn: '1h' },
  );

  before(async () => {
    delete process.env.DATABASE_URL;
    delete process.env.GEMINI_API_KEY;
    savedUsers = [...((fallbackStore as any).users || [])];
    savedLeads = [...((fallbackStore as any).leads || [])];
    (fallbackStore as any).users = [agent];
    (fallbackStore as any).leads = [];
    const mod = await import('../routes/production.routes.js');
    app = express();
    app.use(express.json({ limit: '10mb' }));
    app.use('/api', mod.default);
  });

  after(() => {
    (fallbackStore as any).users = savedUsers;
    (fallbackStore as any).leads = savedLeads;
    if (savedKey) process.env['GEMINI' + '_API_KEY'] = savedKey;
  });

  const ask = (body: any) => request(app)
    .post('/api/sage/ask')
    .set('Authorization', `Bearer ${token}`)
    .send(body);

  it('video attachment → honest ack, no fake watching claim', async () => {
    const res = await ask({
      question: 'Please look at this file', lang: 'en',
      attachment: { name: 'visit.mp4', mimeType: 'video/mp4', kind: 'video' },
    });
    assert.equal(res.status, 200);
    assert.match(res.body.data.answer, /cannot watch videos/);
    assert.match(res.body.data.answer, /visit\.mp4/);
  });

  it('image without Gemini → honest ack, no fake vision claim', async () => {
    const res = await ask({
      question: 'Please look at this file', lang: 'en',
      attachment: { name: 'card.jpg', mimeType: 'image/jpeg', kind: 'image', dataBase64: 'aGVsbG8=' },
    });
    assert.equal(res.status, 200);
    assert.match(res.body.data.answer, /could not read it/);
  });

  it('real question + attachment keeps the real answer', async () => {
    const res = await ask({
      question: 'How many leads do I have?', lang: 'en',
      attachment: { name: 'card.jpg', mimeType: 'image/jpeg', kind: 'image', dataBase64: 'aGVsbG8=' },
    });
    assert.equal(res.status, 200);
    assert.match(res.body.data.answer, /could not read it/);
    assert.match(res.body.data.answer, /lead/i);
  });

  it('non-image/video attachment rejected', async () => {
    const res = await ask({
      question: 'hi', lang: 'en',
      attachment: { name: 'doc.pdf', mimeType: 'application/pdf', kind: 'image' },
    });
    assert.equal(res.status, 400);
  });
});
