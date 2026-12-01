import { lazy, Suspense } from 'react';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import { getPrivyRuntimeConfig, loadPrivyRuntimeConfig } from '../integrations/privy';
import type { PublicPrivyRuntimeConfig } from '../integrations/privy';

interface PrivyAppProviderProps {
  children: ReactNode;
}

const LivePrivyAppProvider = lazy(() => import('./LivePrivyAppProvider'));

export default function PrivyAppProvider({ children }: PrivyAppProviderProps) {
  const [runtimeConfig, setRuntimeConfig] = useState<PublicPrivyRuntimeConfig | null>(() => getPrivyRuntimeConfig());
  const [runtimeChecked, setRuntimeChecked] = useState(false);

  useEffect(() => {
    let active = true;
    loadPrivyRuntimeConfig().then((config) => {
      if (!active) return;
      setRuntimeConfig(config);
      setRuntimeChecked(true);
    });

    return () => {
      active = false;
    };
  }, []);

  if (!runtimeChecked) {
    return <div className='min-h-screen bg-[#eeeeee]' />;
  }

  if (!runtimeConfig?.appId) {
    return <>{children}</>;
  }

  return (
    <Suspense fallback={<div className='min-h-screen bg-[#eeeeee]' />}>
      <LivePrivyAppProvider key={runtimeConfig.appId} appId={runtimeConfig.appId} clientId={runtimeConfig.clientId}>
        {children}
      </LivePrivyAppProvider>
    </Suspense>
  );
}
