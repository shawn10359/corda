import { PrivyProvider } from '@privy-io/react-auth';
import type { ReactNode } from 'react';

import { privyConfig } from '../integrations/privyConfig';

interface LivePrivyAppProviderProps {
  appId: string;
  clientId: string;
  children: ReactNode;
}

export default function LivePrivyAppProvider({ appId, children, clientId }: LivePrivyAppProviderProps) {
  return (
    <PrivyProvider appId={appId} clientId={clientId || undefined} config={privyConfig}>
      {children}
    </PrivyProvider>
  );
}
