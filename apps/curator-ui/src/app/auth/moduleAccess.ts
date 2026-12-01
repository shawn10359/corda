import { CAPABILITIES, type Capability, type CuratorSession } from './session';

/** Each module is visible when the session has any capability listed for it.
 * The backend still authorizes each request. */
const MODULE_VIEW_CAPABILITIES: Record<string, Capability[]> = {
  // Vault Info is readable without permission to change its configuration.
  '/curator/config': [CAPABILITIES.vaultRead, CAPABILITIES.vaultConfig],
  '/curator/management': [CAPABILITIES.vaultLifecycle, CAPABILITIES.emergency, CAPABILITIES.settlement],
  '/curator/settlements': [CAPABILITIES.settlement],
  // NAV and Roles report vault state; Investors also covers wallet eligibility.
  '/curator/nav': [CAPABILITIES.vaultRead],
  '/curator/roles': [CAPABILITIES.vaultRead],
  '/curator/investors': [CAPABILITIES.vaultRead, CAPABILITIES.whitelist],
};

export function canSeeModule(session: CuratorSession, to: string): boolean {
  const allowedCapabilities = MODULE_VIEW_CAPABILITIES[to];
  if (!allowedCapabilities) return true;
  return allowedCapabilities.some((capability) => session.capabilities.includes(capability));
}
