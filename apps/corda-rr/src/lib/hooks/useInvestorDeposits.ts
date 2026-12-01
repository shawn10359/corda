import { useQuery } from '@tanstack/react-query';
import type { InvestorDepositRow } from '~/routes/api.investor-deposits';
import { identityHeaders } from '@/lib/privy-identity';

export type { InvestorDepositRow };

const REFETCH_MS = 5_000;
const NO_DEPOSITS: InvestorDepositRow[] = [];

export function useInvestorDeposits(investor: string | null): InvestorDepositRow[] {
  const { data } = useQuery({
    queryKey: ['investor-deposits', investor],
    queryFn: ({ signal }) => fetchInvestorDeposits(investor!, signal),
    enabled: investor !== null,
    refetchInterval: REFETCH_MS,
  });
  return data ?? NO_DEPOSITS;
}

async function fetchInvestorDeposits(investor: string, signal: AbortSignal): Promise<InvestorDepositRow[]> {
  const res = await fetch(`/api/investor-deposits?investor=${encodeURIComponent(investor)}`, { signal, headers: await identityHeaders() });
  if (!res.ok) {
    throw new Error(`investor-deposits responded ${res.status}`);
  }
  const data = (await res.json()) as { deposits?: InvestorDepositRow[] } | null;
  return data?.deposits ?? NO_DEPOSITS;
}
