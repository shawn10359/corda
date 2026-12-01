import { useQuery } from '@tanstack/react-query';
import { getActiveSigner } from '@/lib/chain/wallet-bridge';
import { fetchSignatory, freeTextSignatory, type Signatory } from '@/lib/signatory';
import type { KycSubjectType } from '@/lib/kyc';

const NO_SUBJECT = freeTextSignatory(null);

/** null while loading. subject null → free text at once, no fetch. Fetches only once `enabled`
 *  has been true (the modal is open); the result is kept when `enabled` goes false again so a
 *  minimised failure reopens without reloading. A subject change or unmount drops the result. */
export function useSignatory(subject: KycSubjectType | null, enabled: boolean): Signatory | null {
  const { data } = useQuery({
    queryKey: ['signatory', subject],
    queryFn: () => fetchSignatory(subject!, () => getActiveSigner()?.getAccessToken() ?? Promise.resolve(null)),
    enabled: subject !== null && enabled,
    staleTime: Infinity,
    gcTime: 0,
  });

  if (subject === null) return NO_SUBJECT;
  return data ?? null;
}
