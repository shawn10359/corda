/**
 * The signed-in operator, as the backend reports it.
 *
 * Capabilities rather than roles are what the UI keys off: the role -> capability
 * map lives in the backend config, and duplicating it here would let the two
 * disagree about what a role means. Roles are carried only to show the operator
 * what they are signed in as.
 *
 * None of this is a security boundary. The backend refuses what a session does
 * not cover; hiding a control the operator cannot use is a courtesy, not a lock.
 */
export type CuratorSession = {
  /** Whether this deployment gates anything. False where the backend has no Entra
   * config, in which case it enforces nothing and there is no sign-in to offer. */
  ssoEnabled: boolean;
  authenticated: boolean;
  subject?: string;
  displayName?: string;
  username?: string;
  roles: string[];
  capabilities: Capability[];
};

/** Names returned by `/api/auth/me`, defined by backend `auth/capability.rs`.
 * Entra role assignments live in the backend's `entra.roles` configuration. */
export const CAPABILITIES = {
  vaultRead: 'vault.read',
  vaultConfig: 'vault.config',
  vaultLifecycle: 'vault.lifecycle',
  settlement: 'settlement',
  whitelist: 'whitelist',
  emergency: 'emergency',
} as const;

export type Capability = (typeof CAPABILITIES)[keyof typeof CAPABILITIES];

/** All known capabilities for deployments without SSO. */
export const ALL_CAPABILITIES: Capability[] = Object.values(CAPABILITIES);

const SIGNED_OUT: CuratorSession = {
  ssoEnabled: true,
  authenticated: false,
  roles: [],
  capabilities: [],
};

/**
 * What to render when the backend gates nothing.
 *
 * Every capability, because the backend refuses nothing: withholding a screen the
 * server would happily serve is the failure this exists to prevent. Not a
 * privilege escalation — with no `entra` config there are no privileges to escalate.
 */
const UNGATED: CuratorSession = {
  ssoEnabled: false,
  authenticated: false,
  roles: [],
  capabilities: ALL_CAPABILITIES,
};

/**
 * Same-origin paths. The SPA and the backend share a hostname — the ingress
 * routes `/api` to the backend and everything else to this app — so the session
 * cookie travels on its own and no `credentials` handling is needed.
 */
export const LOGIN_PATH = '/api/auth/login';
export const LOGOUT_PATH = '/api/auth/logout';
const SESSION_PATH = '/api/auth/me';

/** Where to send the browser to sign in, returning to the current page after. */
export function loginUrl(returnTo: string = window.location.pathname + window.location.search): string {
  return `${LOGIN_PATH}?return_to=${encodeURIComponent(returnTo)}`;
}

/**
 * Ask the backend who is signed in.
 *
 * A failure to reach the backend is reported as signed out rather than thrown:
 * the gate then offers a sign-in, which is the useful thing to do either way.
 */
export async function fetchSession(): Promise<CuratorSession> {
  return (await probeSession()) ?? SIGNED_OUT;
}

/**
 * The same question, but able to say "could not ask".
 *
 * `null` means the backend was unreachable, as opposed to answering that nobody
 * is signed in. The distinction only matters when re-checking an operator who is
 * already working: treating a dropped connection as a sign-out would throw them
 * to the login screen mid-task, whereas on first load there is nothing to lose
 * and [`fetchSession`] can fold the two together.
 */
export async function probeSession(): Promise<CuratorSession | null> {
  try {
    const response = await fetch(SESSION_PATH, {
      headers: { accept: 'application/json' },
    });
    if (!response.ok) return SIGNED_OUT;
    const payload = (await response.json()) as Partial<CuratorSession>;
    // Absent means an older backend that predates the flag; those deployments had
    // no SSO either, so treating it as disabled matches them.
    if (payload.ssoEnabled !== true) return UNGATED;
    return {
      ssoEnabled: true,
      authenticated: payload.authenticated === true,
      subject: payload.subject,
      displayName: payload.displayName,
      username: payload.username,
      roles: payload.roles ?? [],
      capabilities: payload.capabilities ?? [],
    };
  } catch {
    return null;
  }
}

export function hasCapability(session: CuratorSession, capability: Capability): boolean {
  return session.capabilities.includes(capability);
}

/**
 * Signed in but granted nothing — the operator authenticated against Entra but
 * is in none of the groups assigned to an app role. Distinguished from signed out
 * because the remedy is different: someone has to add them to a group.
 */
export function hasNoAccess(session: CuratorSession): boolean {
  return session.authenticated && session.capabilities.length === 0;
}

/** Whether the operator has to sign in before anything renders. */
export function needsSignIn(session: CuratorSession): boolean {
  return session.ssoEnabled && !session.authenticated;
}
