import { AnchorProvider, Idl, Program, setProvider, web3 } from '@anchor-lang/core';

export function providerFromEnv() {
  const base = AnchorProvider.env();

  // Anchor/web3 default commitment can be surprisingly slow in local tests because many helpers
  // (airdrops, SPL Token utilities, etc.) wait for higher commitment by default.
  const endpoint = base.connection.rpcEndpoint;
  const isLocal = endpoint.includes('127.0.0.1') || endpoint.includes('localhost') || endpoint.includes('0.0.0.0');

  if (!isLocal) {
    setProvider(base);
    return base;
  }

  // Default to "confirmed" (faster than "finalized", less flaky than "processed").
  const commitment = (process.env.ANCHOR_TEST_COMMITMENT ?? 'confirmed') as web3.Commitment;

  const connection = new web3.Connection(endpoint, {
    commitment,
    // Keep this bounded so a single stuck confirmation doesn't stall the whole suite.
    confirmTransactionInitialTimeout: 30_000,
  });

  const provider = new AnchorProvider(connection, base.wallet, {
    ...base.opts,
    commitment,
    preflightCommitment: commitment,
  });

  setProvider(provider);
  return provider;
}

export function programFromIdl<IDL extends Idl>(idl: IDL, provider: AnchorProvider) {
  return new Program<IDL>(idl, provider);
}
