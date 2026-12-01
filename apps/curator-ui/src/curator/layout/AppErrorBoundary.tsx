import { AlertTriangle } from 'lucide-react';
import { isRouteErrorResponse, useRouteError } from 'react-router';

import { Button } from '@/components/ui/button';

export default function AppErrorBoundary() {
  const error = useRouteError();
  const title = isRouteErrorResponse(error) ? `${error.status} ${error.statusText}` : 'Application error';
  const detail = error instanceof Error ? error.message : 'The route failed to render.';

  return (
    <main className='grid min-h-screen place-items-center bg-[#EEF1F5] p-5'>
      <div className='w-full max-w-md rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_50px_rgba(15,23,42,0.10)]'>
        <AlertTriangle className='text-rose-600' aria-hidden='true' />
        <h1 className='mt-4 text-2xl font-black text-slate-950'>{title}</h1>
        <p className='mt-2 text-sm text-slate-500'>{detail}</p>
        <Button className='mt-5' onClick={() => window.location.reload()}>
          Try again
        </Button>
      </div>
    </main>
  );
}
