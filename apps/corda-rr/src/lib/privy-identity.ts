import { getAccessToken } from '@privy-io/react-auth';

/**
 * The Authorization header for a request that returns the caller's own data.
 *
 * The access token, not the identity token: Privy only issues identity tokens when they are enabled
 * for the app, and they are not on any environment today.
 *
 * Empty when there is no session: the server answers 401 and the caller retries after sign-in.
 */
export async function identityHeaders(): Promise<HeadersInit | undefined> {
  const token = await getAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : undefined;
}
