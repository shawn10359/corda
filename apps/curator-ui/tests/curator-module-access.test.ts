/**
 * Which curator modules a session may open.
 *
 * The nav hides what an operator cannot use, but the paths are typeable, so the
 * section route asks the same question before it renders. An unmapped path is
 * treated as open, which makes a missing entry the way a page leaks — hence the
 * test that every module in the nav has one.
 */
import { describe, expect, it } from 'vitest';

import { canSeeModule } from '../src/app/auth/moduleAccess';
import { ALL_CAPABILITIES, CAPABILITIES, type Capability, type CuratorSession } from '../src/app/auth/session';

const MODULES = ['/curator/config', '/curator/management', '/curator/nav', '/curator/settlements', '/curator/investors', '/curator/roles'];

function session(capabilities: Capability[]): CuratorSession {
  return { ssoEnabled: true, authenticated: true, roles: [], capabilities };
}

describe('canSeeModule', () => {
  it('opens every module to a session holding all capabilities', () => {
    const operator = session(ALL_CAPABILITIES);
    for (const module of MODULES) {
      expect(canSeeModule(operator, module)).toBe(true);
    }
  });

  it('closes every module to a session holding none', () => {
    const stranger = session([]);
    for (const module of MODULES) {
      expect(canSeeModule(stranger, module)).toBe(false);
    }
  });

  it('gives a viewer the read-only modules and nothing that acts', () => {
    const viewer = session([CAPABILITIES.vaultRead]);
    expect(canSeeModule(viewer, '/curator/config')).toBe(true);
    expect(canSeeModule(viewer, '/curator/nav')).toBe(true);
    expect(canSeeModule(viewer, '/curator/roles')).toBe(true);
    expect(canSeeModule(viewer, '/curator/settlements')).toBe(false);
    expect(canSeeModule(viewer, '/curator/management')).toBe(false);
  });

  it('opens settlements to the settlement capability alone', () => {
    expect(canSeeModule(session([CAPABILITIES.settlement]), '/curator/settlements')).toBe(true);
    expect(canSeeModule(session([CAPABILITIES.whitelist]), '/curator/settlements')).toBe(false);
  });

  it('opens investors to whitelist without vault read', () => {
    expect(canSeeModule(session([CAPABILITIES.whitelist]), '/curator/investors')).toBe(true);
  });

  it('treats an unmapped path as open, so every nav module needs an entry', () => {
    // The failure this guards: a new section ships with no entry and is visible
    // to every role, silently.
    expect(canSeeModule(session([]), '/curator/something-new')).toBe(true);
  });
});
