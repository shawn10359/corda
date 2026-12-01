/** Shares one TanStack Query cache across the app, so hooks that read the same data share its requests. */

import { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

export function QueryProvider({ children }: { children: ReactNode }) {
  // Defined in the component not the module to prevent the client being
  // shared between users on the server.
  const [client] = useState(() => new QueryClient());
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
