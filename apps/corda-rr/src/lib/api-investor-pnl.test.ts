/* ══════════════════════════════════════════════════════════════
   /api/investor-pnl — access control
   ------------------------------------------------------------
   A wallet's PnL history is its owner's business alone. The route
   gates on `requireWalletOwner`, exactly as `api.investor-deposits`
   and `api.investor-redemptions` do; these cases pin that gate so it
   can't be dropped by a later refactor.

   The route lives under `app/`, which `vitest.config.ts` doesn't
   collect — hence the cross-boundary import, the same one the
   investor hooks in `src/lib/hooks/` already make.
   ══════════════════════════════════════════════════════════════ */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const requireWalletOwner = vi.fn();
const fetchVaultChainState = vi.fn();
const fetchInvestorPnlDaily = vi.fn();

/** Mirrors the real class closely enough for `instanceof` in the route. */
class PrivySessionError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string
  ) {
    super(message);
    this.name = 'PrivySessionError';
  }
}

vi.mock('@/lib/privy-session.server', () => ({
  PrivySessionError,
  requireWalletOwner: (...args: unknown[]) => requireWalletOwner(...args),
}));

vi.mock('@/lib/chain/vault-reads', () => ({
  fetchVaultChainState: () => fetchVaultChainState(),
}));

vi.mock('@/lib/indexer/pnl', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/indexer/pnl')>()),
  fetchInvestorPnlDaily: (...args: unknown[]) => fetchInvestorPnlDaily(...args),
}));

const { loader } = await import('~/routes/api.investor-pnl');

const INVESTOR = '9xQeWvG816bUx9EPa2rQ7yGQxnUQ9Vy2mJ3mMHY5s4oB';
const MINT = 'So11111111111111111111111111111111111111112';

/** The route only ever reads `request.url` and its headers. */
function call(query: string) {
  const request = new Request(`https://app.example/api/investor-pnl${query}`);
  return loader({ request } as Parameters<typeof loader>[0]);
}

beforeEach(() => {
  vi.clearAllMocks();
  requireWalletOwner.mockResolvedValue('did:privy:abc');
  fetchVaultChainState.mockResolvedValue({ vtokenMint: MINT });
  fetchInvestorPnlDaily.mockResolvedValue(null);
});

describe('/api/investor-pnl access control', () => {
  it('rejects a missing investor before touching the session', async () => {
    const res = await call('');
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ error: 'missing_investor' });
    expect(requireWalletOwner).not.toHaveBeenCalled();
  });

  it('checks the session owns the wallet it was asked about', async () => {
    await call(`?investor=${INVESTOR}`);
    expect(requireWalletOwner).toHaveBeenCalledWith(expect.any(Request), INVESTOR);
  });

  it("answers 403 for a wallet the session doesn't own", async () => {
    requireWalletOwner.mockRejectedValue(new PrivySessionError('not_your_wallet', 403, 'nope'));
    const res = await call(`?investor=${INVESTOR}`);
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({ error: 'not_your_wallet' });
  });

  it('answers 401 when there is no session at all', async () => {
    requireWalletOwner.mockRejectedValue(new PrivySessionError('missing_session', 401, 'no token'));
    const res = await call(`?investor=${INVESTOR}`);
    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toMatchObject({ error: 'missing_session' });
  });

  it('reads nothing for a caller it rejected', async () => {
    requireWalletOwner.mockRejectedValue(new PrivySessionError('not_your_wallet', 403, 'nope'));
    await call(`?investor=${INVESTOR}`);
    expect(fetchVaultChainState).not.toHaveBeenCalled();
    expect(fetchInvestorPnlDaily).not.toHaveBeenCalled();
  });

  it('lets an owner through and scopes the fetch to the resolved mint', async () => {
    const res = await call(`?investor=${INVESTOR}`);
    expect(res.status).toBe(200);
    expect(fetchInvestorPnlDaily).toHaveBeenCalledWith(INVESTOR, MINT);
    await expect(res.json()).resolves.toMatchObject({
      investor: INVESTOR,
      mint: MINT,
      windows: null,
      series: null,
    });
  });

  it("rethrows anything that isn't a session failure", async () => {
    requireWalletOwner.mockRejectedValue(new Error('privy is down'));
    await expect(call(`?investor=${INVESTOR}`)).rejects.toThrow('privy is down');
  });
});
