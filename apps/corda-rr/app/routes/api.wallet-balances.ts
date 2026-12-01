import type { Route } from './+types/api.wallet-balances';
import { PublicKey } from '@solana/web3.js';
import { address } from '@solana/kit';
import { findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { getConnection } from '@/lib/chain/connection';
import { fetchVaultChainState } from '@/lib/chain/vault-reads';

/**
 * Live SPL token balances for a connected wallet: USDC (the
 * deposit currency) and vToken (the vault share token). Returns
 * 0 for a token whose ATA doesn't exist yet (e.g. vToken before
 * the first settlement) — that's the correct on-chain answer.
 *
 * 503 when the vault state is unavailable (RPC unset, vault
 * undeployed) — the client hook then falls back to mocks.
 */
export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const ownerStr = (url.searchParams.get('owner') ?? '').trim();
  if (!ownerStr) {
    return Response.json({ error: 'missing_owner' }, { status: 400 });
  }
  let owner: PublicKey;
  try {
    owner = new PublicKey(ownerStr);
  } catch {
    return Response.json({ error: 'bad_owner' }, { status: 400 });
  }

  const chain = await fetchVaultChainState();
  if (!chain) {
    return Response.json({ error: 'vault_unavailable' }, { status: 503 });
  }

  const connection = getConnection();
  const [[usdcAta], [vtokenAta]] = await Promise.all(
    [chain.stablecoinMint, chain.vtokenMint].map((mint) =>
      findAssociatedTokenPda({
        owner: address(owner.toBase58()),
        tokenProgram: TOKEN_PROGRAM_ADDRESS,
        mint: address(mint),
      })
    )
  );

  const [usdcBal, vtokenBal] = await Promise.all([
    connection.getTokenAccountBalance(new PublicKey(usdcAta)).catch(() => null),
    connection.getTokenAccountBalance(new PublicKey(vtokenAta)).catch(() => null),
  ]);

  return Response.json({
    usdc: usdcBal?.value.uiAmount ?? 0,
    vtoken: vtokenBal?.value.uiAmount ?? 0,
  });
}
