import { useState } from 'react';
import { RouterProvider } from 'react-router';

import { getCuratorRouter } from './app/router';
import PrivyAppProvider from './app/providers/PrivyAppProvider';
import AuthGate from './app/auth/AuthGate';

export default function App() {
  return (
    <AuthGate>
      <PrivyAppProvider>
        <CuratorRouter />
      </PrivyAppProvider>
    </AuthGate>
  );
}

function CuratorRouter() {
  const [router] = useState(getCuratorRouter);
  return <RouterProvider router={router} />;
}
