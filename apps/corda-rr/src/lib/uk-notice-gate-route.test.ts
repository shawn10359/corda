import { describe, expect, it } from 'vitest';
import { action, loader } from '~/routes/uk-notice-gate';

const GATE = 'https://app.example/uk-notice-gate';

function get(query: string, country?: string): Request {
  return new Request(`${GATE}${query}`, { headers: country ? { 'CF-IPCountry': country } : {} });
}

function post(redirectTo?: string): Request {
  const query = redirectTo === undefined ? '' : `?redirectTo=${encodeURIComponent(redirectTo)}`;
  return new Request(`${GATE}${query}`, { method: 'POST', body: new URLSearchParams(), headers: { 'CF-IPCountry': 'GB' } });
}

/// The Location of a redirect the loader throws, or null when it renders the gate instead.
async function loaderRedirect(request: Request): Promise<string | null> {
  try {
    await loader({ request } as never);
    return null;
  } catch (thrown) {
    return (thrown as Response).headers.get('Location');
  }
}

describe('gate loader', () => {
  it('shows the notice to a UK visitor who has not read it', async () => {
    const data = await loader({ request: get('?redirectTo=%2Fvault', 'GB') } as never);
    expect(data.content).toContain('NOTICE TO RESIDENTS OF THE UNITED KINGDOM');
  });

  it('sends a non-UK visitor straight on to where they were going', async () => {
    expect(await loaderRedirect(get('?redirectTo=%2Fvault', 'US'))).toBe('/vault');
  });

  it.each(['', '?redirectTo=%2F%2Finvalid.example', '?redirectTo=%2Fuk-notice-gate'])(
    'sends a non-UK visitor arriving with %j to / rather than back to the gate',
    async (query) => {
      expect(await loaderRedirect(get(query, 'US'))).toBe('/');
    }
  );
});

describe('gate action', () => {
  it('sets the read cookie and returns the visitor to their page', async () => {
    const response = await action({ request: post('/vault?tab=x') } as never);
    expect(response.headers.get('Location')).toBe('/vault?tab=x');
    expect(response.headers.get('Set-Cookie')).toMatch(/^corda_uk_notice_read=1;/);
  });

  it.each([undefined, '', '//invalid.example', '/uk-notice-gate'])(
    'sends a visitor whose gate URL carries %j to / rather than back to the gate',
    async (redirectTo) => {
      const response = await action({ request: post(redirectTo) } as never);
      expect(response.status).toBe(302);
      expect(response.headers.get('Location')).toBe('/');
    }
  );

  it('ignores a redirectTo in the body, reading only the gate URL', async () => {
    const body = new URLSearchParams({ redirectTo: '/portfolio' });
    const request = new Request(`${GATE}?redirectTo=%2Fvault`, { method: 'POST', body, headers: { 'CF-IPCountry': 'GB' } });
    const response = await action({ request } as never);
    expect(response.headers.get('Location')).toBe('/vault');
  });
});
