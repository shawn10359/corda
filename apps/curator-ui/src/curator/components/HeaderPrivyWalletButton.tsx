import { lazy, Suspense } from 'react';
import { Loader2, WalletCards } from 'lucide-react';

import type { Session } from '../../app/types';
import { isPrivyConfigured } from '../../app/integrations/privy';

interface HeaderPrivyWalletButtonProps {
  session?: Session;
}

const LiveHeaderPrivyWalletButton = lazy(() => import('./LiveHeaderPrivyWalletButton'));

function StubHeaderWalletButton() {
  return (
    <span
      className='inline-flex h-8 items-center gap-2 rounded-full border border-amber-300/30 bg-amber-400/10 px-4 text-[12px] font-semibold text-amber-50'
      title='Set CURATOR_PRIVY_APP_ID on the backend or PUBLIC_PRIVY_APP_ID at build time to enable live Privy wallet connection'
    >
      <WalletCards size={15} aria-hidden='true' />
      Privy unavailable
    </span>
  );
}

export default function HeaderPrivyWalletButton({ session }: HeaderPrivyWalletButtonProps) {
  if (!isPrivyConfigured()) {
    return <StubHeaderWalletButton />;
  }

  return (
    <Suspense
      fallback={
        <button type='button' disabled className='inline-flex h-8 items-center gap-2 rounded-full bg-[#333333] px-4 text-[12px] font-semibold text-[#fbfbfb]'>
          <Loader2 className='animate-spin' size={14} aria-hidden='true' />
          Wallet
        </button>
      }
    >
      <LiveHeaderPrivyWalletButton session={session} />
    </Suspense>
  );
}
