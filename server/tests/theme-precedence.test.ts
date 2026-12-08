/**
 * theme-precedence.test.ts — Mahadi 2026-12-09: dark stays,
 * DEFAULT LIGHT; precedence saved user selection > device
 * prefers-color-scheme > light.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveTheme } from '../../src/design/theme';

describe('theme precedence', () => {
  it('saved user selection wins over device', () => {
    assert.equal(resolveTheme('dark', false), 'dark');
    assert.equal(resolveTheme('light', true), 'light');
  });
  it('device preference applies with no saved choice', () => {
    assert.equal(resolveTheme(null, true), 'dark');
    assert.equal(resolveTheme(undefined, false), 'light');
  });
  it('defaults to light and ignores junk saved values', () => {
    assert.equal(resolveTheme(null, false), 'light');
    assert.equal(resolveTheme('blue', false), 'light');
    assert.equal(resolveTheme('blue', true), 'dark');
  });
});
