/* ══════════════════════════════════════════════════════════════
   SOLANA RPC CONNECTION (read-only)
   ------------------------------------------------------------
   Used from React Router loaders (server) for chain reads. We do
   NOT construct an Anchor Program here: account decoding is done
   with a manual fixed-offset decoder (see vault-reads.ts), which
   keeps the SSR bundle small and avoids Buffer/polyfill issues
   that the full Anchor Program/Provider pull in.

   Writes are client-side only (the wallet signs in the browser),
   so no signing identity is created here.
   ══════════════════════════════════════════════════════════════ */

import { Connection } from '@solana/web3.js';

/**
 * Server-side RPC URL. Unprefixed env (process.env) so the
 * endpoint/key stays out of the client bundle. Throws when unset.
 */
export function getRpcUrl(): string {
  const serverUrl = typeof process !== 'undefined' ? process.env?.SOLANA_RPC_URL : undefined;
  const trimmed = (serverUrl ?? '').trim();
  if (!trimmed) {
    throw new Error('SOLANA_RPC_URL is not set, so there is no endpoint to read the chain at');
  }
  return trimmed;
}

let cached: Connection | null = null;

/** Memoized read-only connection. Safe to call per request. */
export function getConnection(): Connection {
  if (cached) return cached;
  cached = new Connection(getRpcUrl(), 'confirmed');
  return cached;
}
