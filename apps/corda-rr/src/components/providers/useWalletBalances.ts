import { useQuery } from '@tanstack/react-query';
import { useOptionalWallet } from '@/components/providers/WalletProvider';

export interface WalletBalances {
  usdc: number;
  vtoken: number;
}

const REFETCH_MS = 10_000;
const ZERO_BALANCES: WalletBalances = { usdc: 0, vtoken: 0 };

export function useWalletBalances(): WalletBalances {
  const wallet = useOptionalWallet();
  const publicKey = wallet?.publicKey ?? null;
  const { data } = useQuery({
    queryKey: ['wallet-balances', publicKey],
    queryFn: ({ signal }) => fetchWalletBalances(publicKey!, signal),
    enabled: publicKey !== null,
    refetchInterval: REFETCH_MS,
  });
  return data ?? ZERO_BALANCES;
}

async function fetchWalletBalances(owner: string, signal: AbortSignal): Promise<WalletBalances> {
  const res = await fetch(`/api/wallet-balances?owner=${encodeURIComponent(owner)}`, { signal });
  if (!res.ok) {
    throw new Error(`wallet-balances responded ${res.status}`);
  }
  const data = (await res.json()) as { usdc?: unknown; vtoken?: unknown } | null;
  if (typeof data?.usdc !== 'number') {
    throw new Error('wallet-balances response has no usdc balance');
  }
  return { usdc: data.usdc, vtoken: typeof data.vtoken === 'number' ? data.vtoken : 0 };
}
