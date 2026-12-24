/**
 * signout-agenthub-login.test.ts — explicit sign-out lands on the
 * Agent Hub login (Mahadi, 2026-12-25): standalone AND embedded
 * LeadFlow sign-out go to https://agenthub-sli.vercel.app (the Hub
 * root is its login), never the LeadFlow /login. Embedded first
 * postMessages the parent Hub (exact origin) so the Hub session
 * ends too, with top-level navigation as the fallback.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  AGENT_HUB_LOGIN_URL,
  AGENT_HUB_ORIGIN,
  HUB_SIGN_OUT_FALLBACK_MS,
  HUB_SIGN_OUT_MESSAGE_TYPE,
  redirectToAgentHubLogin,
  type SignOutWindowLike,
} from '../../src/modules/auth/services/hubEntry';

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8');

function fakeWindow() {
  const assigned: string[] = [];
  const win: SignOutWindowLike = {
    location: { assign: (url: string) => { assigned.push(url); } },
  };
  return { win, assigned };
}

describe('sign-out → Agent Hub login', () => {
  it('target is the Agent Hub root/login, exact origin for postMessage', () => {
    assert.equal(AGENT_HUB_LOGIN_URL, 'https://agenthub-sli.vercel.app/');
    assert.equal(AGENT_HUB_ORIGIN, 'https://agenthub-sli.vercel.app');
    assert.equal(HUB_SIGN_OUT_MESSAGE_TYPE, 'leadflow:sign-out');
  });

  it('standalone sign-out navigates straight to the Agent Hub login', () => {
    const { win, assigned } = fakeWindow();
    win.parent = win;
    win.top = win;
    const route = redirectToAgentHubLogin(win, () => assert.fail('no fallback timer standalone'));
    assert.equal(route, 'self');
    assert.deepEqual(assigned, ['https://agenthub-sli.vercel.app/']);
  });

  it('embedded sign-out postMessages the parent Hub, then top-nav fallback', () => {
    const messages: Array<{ message: unknown; origin: string }> = [];
    const parentAssigned: string[] = [];
    const topAssigned: string[] = [];
    const { win, assigned } = fakeWindow();
    win.parent = {
      location: { assign: (url: string) => { parentAssigned.push(url); } },
      postMessage: (message: unknown, origin: string) => { messages.push({ message, origin }); },
    };
    win.top = { location: { assign: (url: string) => { topAssigned.push(url); } } };

    let fallback: (() => void) | null = null;
    let fallbackMs = -1;
    const route = redirectToAgentHubLogin(win, (fn, ms) => { fallback = fn; fallbackMs = ms; });

    assert.equal(route, 'postMessage+top-fallback');
    assert.deepEqual(messages, [{
      message: {
        type: 'leadflow:sign-out',
        source: 'leadflow',
        redirect: 'https://agenthub-sli.vercel.app/',
      },
      origin: 'https://agenthub-sli.vercel.app',
    }]);
    // No navigation until the parent has had its grace period.
    assert.deepEqual(assigned, []);
    assert.deepEqual(topAssigned, []);
    assert.equal(fallbackMs, HUB_SIGN_OUT_FALLBACK_MS);

    fallback!();
    assert.deepEqual(topAssigned, ['https://agenthub-sli.vercel.app/']);
    assert.deepEqual(assigned, [], 'fallback breaks out to top, not the iframe');
    assert.deepEqual(parentAssigned, []);
  });

  it('embedded fallback still leaves if top navigation throws', () => {
    const { win, assigned } = fakeWindow();
    win.parent = { location: { assign: () => {} }, postMessage: () => { throw new Error('blocked'); } };
    win.top = { location: { assign: () => { throw new Error('blocked'); } } };
    let fallback: (() => void) | null = null;
    redirectToAgentHubLogin(win, fn => { fallback = fn; });
    fallback!();
    assert.deepEqual(assigned, ['https://agenthub-sli.vercel.app/']);
  });

  it('both explicit sign-out sites use the Hub-login redirect, never /login', () => {
    const layout = read('src/layouts/AppLayout.tsx');
    // User-menu Logout (handleLogout) + forced-password-change Log out.
    assert.equal(layout.split('redirectToAgentHubLogin()').length - 1, 2);
    assert.ok(layout.includes('void unregisterPush(); logout(); redirectToAgentHubLogin();'),
      'forced-change log out: unregister + logout + Hub login');
    const handleLogout = layout.slice(layout.indexOf('const handleLogout'));
    const handlerBody = handleLogout.slice(0, handleLogout.indexOf('\n  };'));
    assert.ok(handlerBody.includes('redirectToAgentHubLogin()'));
    assert.ok(!handlerBody.includes("navigate('/login')"), 'sign-out never lands on LeadFlow login');
    assert.ok(!handlerBody.includes('window.location.assign'), 'embedded goes through postMessage/top helper');
  });
});
