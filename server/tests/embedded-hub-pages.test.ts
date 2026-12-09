/**
 * embedded-hub-pages.test.ts — Hub-controlled pages in embedded
 * mode (Mahadi, 2026-12-10): profile / settings / User
 * Management leave the nav in embedded mode and direct URL access
 * redirects home (never a blank/"controlled by Hub" page); an
 * embedded sign-in failure routes back to Agent Hub home with at
 * most a brief notice; "Back to Agent Hub" lands directly on Hub
 * home. Standalone behaviour unchanged.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  AGENT_HUB_HOME_URL,
  clearHubEmbeddedSession,
  embeddedAuthFailureTarget,
  hubOwnedRouteRedirect,
  isHubOwnedPath,
  markHubEmbeddedSession,
  resolveEmbeddedHubMode,
  visibleNavItems,
  type SessionStorageLike,
} from '../../src/modules/auth/services/hubEntry';

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8');

function memoryStorage(): SessionStorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
  };
}

describe('embedded Hub-controlled pages', () => {
  it('embedded mode is the session marker, standalone direct open is not embedded', () => {
    const storage = memoryStorage();
    assert.equal(resolveEmbeddedHubMode(storage), false);
    markHubEmbeddedSession(storage);
    assert.equal(resolveEmbeddedHubMode(storage), true);
    clearHubEmbeddedSession(storage);
    assert.equal(resolveEmbeddedHubMode(storage), false);
  });

  it('nav hides profile/settings/User Management embedded, standalone unchanged', () => {
    const items = [
      { path: '/', label: 'Overview' },
      { path: '/leads', label: 'Leads' },
      { path: '/settings', label: 'Profile & Settings' },
      { path: '/settings/system', label: 'System Settings' },
      { path: '/users', label: 'User Management' },
      { path: '/users/team', label: 'Team Users' },
      { path: '/team', label: 'Team' },
    ];
    assert.deepEqual(
      visibleNavItems(items, true).map(i => i.path),
      ['/', '/leads', '/team'],
    );
    assert.deepEqual(visibleNavItems(items, false), items);
  });

  it('direct URL to Hub-owned pages redirects home embedded, renders standalone', () => {
    for (const path of ['/settings', '/settings/system', '/settings/performance-diagnostics', '/users', '/users/team']) {
      assert.equal(isHubOwnedPath(path), true, path);
      assert.equal(hubOwnedRouteRedirect(path, true), '/', path);
      assert.equal(hubOwnedRouteRedirect(path, false), null, path);
    }
    for (const path of ['/', '/leads', '/team', '/workbench', '/targets']) {
      assert.equal(hubOwnedRouteRedirect(path, true), null, path);
    }
  });

  it('embedded auth failure routes to Agent Hub home, standalone keeps login', () => {
    assert.equal(embeddedAuthFailureTarget(true), 'https://agenthub-sli.vercel.app/');
    assert.equal(embeddedAuthFailureTarget(false), null);
    assert.equal(AGENT_HUB_HOME_URL, 'https://agenthub-sli.vercel.app/');
  });

  it('shell wiring: Back to Agent Hub = Hub home, no placeholder text', () => {
    const layout = read('src/layouts/AppLayout.tsx');
    assert.ok(layout.includes('Back to Agent Hub'));
    assert.ok(layout.includes('href={AGENT_HUB_HOME_URL}'));
    assert.ok(layout.includes('resolveEmbeddedHubMode()'));
    assert.ok(!/controlled by (the )?Hub/i.test(layout), 'no controlled-by-Hub placeholder');
    const hubEntry = read('src/modules/auth/services/hubEntry.ts');
    assert.ok(hubEntry.includes("'https://agenthub-sli.vercel.app/'"));
  });

  it('route guard wiring: hub-owned redirect + embedded session return', () => {
    const guard = read('src/modules/auth/components/ProtectedRoute.tsx');
    assert.ok(guard.includes('hubOwnedRouteRedirect(location.pathname, embeddedHub)'));
    assert.ok(guard.includes('embeddedAuthFailureTarget(embeddedHub)'));
    assert.ok(guard.includes('window.location.assign(hubReturnTarget)'));
    assert.ok(guard.includes('Returning to Agent Hub…'));
    // Standalone unauthenticated still lands on the LeadFlow login.
    assert.ok(guard.includes('<Navigate to="/login" replace />'));
  });

  it('hub sign-in failure: brief notice + Back to Agent Hub, no stranded form', () => {
    const login = read('src/modules/auth/pages/Login.tsx');
    assert.ok(login.includes('Hub sign-in failed.'));
    assert.ok(login.includes('Back to Agent Hub'));
    assert.ok(login.includes('href={AGENT_HUB_HOME_URL}'));
    assert.ok(login.includes('window.location.assign(AGENT_HUB_HOME_URL)'));
    assert.ok(!login.includes('Please sign in with your LeadFlow credentials'),
      'embedded failure never instructs LeadFlow credential sign-in');
    // Standalone credential form + forgot link untouched.
    assert.ok(login.includes('id="credential-form"'));
    assert.ok(login.includes('Forgot password?'));
  });

  it('in-page Hub-owned links hide embedded', () => {
    const home = read('src/modules/workspace/pages/TeamOverviewHome.tsx');
    assert.ok(home.includes("scope === 'admin' && !resolveEmbeddedHubMode()"));
    const team = read('src/modules/team/pages/TeamOverview.tsx');
    assert.ok(team.includes('canAddUser && !resolveEmbeddedHubMode()'));
    const more = read('src/modules/navigation/pages/MorePages.tsx');
    assert.ok(more.includes('resolveEmbeddedHubMode()'));
    assert.ok(more.includes('AGENT_HUB_HOME_URL'));
  });
});
