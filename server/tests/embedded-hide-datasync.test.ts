/**
 * embedded-hide-datasync.test.ts — Data Sync lives in Agent Hub
 * (Mahadi, 2026-12-10): Hub-entered (embedded) LeadFlow shows no
 * sync page/options — nav + Administration directory entries hidden,
 * direct URLs redirect home, in-page sync sections/buttons hidden.
 * Standalone LeadFlow keeps Data Sync exactly as-is; background
 * auto-sync behaviour unchanged (UI surfaces only).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  hubOwnedRouteRedirect,
  isHubOwnedPath,
  visibleNavItems,
} from '../../src/modules/auth/services/hubEntry';

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8');

describe('embedded Data Sync hiding', () => {
  it('Administration directory: System (sync) + User Management hide embedded, standalone unchanged', () => {
    const items = [
      { path: '/users', label: 'User Management' },
      { path: '/team', label: 'Team' },
      { path: '/leads/upload', label: 'Lead Upload' },
      { path: '/leads/all', label: 'Lead Pool' },
      { path: '/leads/delete-requests', label: 'Delete Requests' },
      { path: '/settings/system', label: 'System' },
      { path: '/settings/performance-diagnostics', label: 'Performance Diagnostics' },
    ];
    assert.deepEqual(
      visibleNavItems(items, true).map(i => i.path),
      ['/team', '/leads/upload', '/leads/all', '/leads/delete-requests'],
    );
    assert.deepEqual(visibleNavItems(items, false), items);
    const more = read('src/modules/navigation/pages/MorePages.tsx');
    assert.ok(more.includes('visibleNavItems(items, embeddedHub)'));
    assert.ok(more.includes("const embeddedHub = resolveEmbeddedHubMode();"));
    // Standalone directory copy untouched.
    assert.ok(more.includes('System settings are grouped separately from your personal profile.'));
    assert.ok(more.includes("description: 'Strategy, forms, workflow, sync and system tools'"));
  });

  it('direct URL to sync-hosting pages redirects home embedded, renders standalone', () => {
    // Settings "Network & Sync" lives on /settings/system; directory
    // sync lives on /users. Both are Hub-owned paths.
    for (const path of ['/settings/system', '/settings', '/users', '/users/team']) {
      assert.equal(isHubOwnedPath(path), true, path);
      assert.equal(hubOwnedRouteRedirect(path, true), '/', path);
      assert.equal(hubOwnedRouteRedirect(path, false), null, path);
    }
    // Non-sync pages stay reachable embedded.
    for (const path of ['/administration', '/leads/upload', '/team', '/workbench']) {
      assert.equal(hubOwnedRouteRedirect(path, true), null, path);
    }
  });

  it('Settings Network & Sync section never allowed embedded, standalone unchanged', () => {
    const settings = read('src/modules/settings/pages/Settings.tsx');
    assert.ok(settings.includes(
      "allowed: !resolveEmbeddedHubMode() && (isSystemAdmin || canAccess('settings_control', 'view_sync'))",
    ));
    // Standalone sync surface itself untouched.
    assert.ok(settings.includes("label: 'Network & Sync'"));
    assert.ok(settings.includes('Run Cloud Synchronization Protocol'));
  });

  it('User Management directory sync card hidden embedded, standalone unchanged', () => {
    const um = read('src/modules/users/pages/UserManagement.tsx');
    assert.ok(um.includes('{!resolveEmbeddedHubMode() && ('));
    assert.ok(um.includes("'Sync from Directory'"));
    assert.ok(um.includes('Employee Directory'));
  });

  it('Lead Upload Database Sync card hidden embedded, standalone unchanged', () => {
    const upload = read('src/modules/leads/pages/LeadUpload.tsx');
    assert.ok(upload.includes('{!resolveEmbeddedHubMode() && ('));
    assert.ok(upload.includes('Database Sync'));
    assert.ok(upload.includes('How import works'));
  });

  it('background sync untouched: follow-up outbox Sync now stays (not Data Sync)', () => {
    const outbox = read('src/modules/workbench/components/OutboxIndicator.tsx');
    assert.ok(outbox.includes('Sync now'));
    assert.ok(!outbox.includes('resolveEmbeddedHubMode'));
    const main = read('src/main.tsx');
    assert.ok(main.includes('installFollowUpOutboxSync()'));
  });
});
