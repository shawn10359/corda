import { Cable, CircleDot, ShieldCheck, WalletCards } from 'lucide-react';

import type { Integration } from '../../app/types';
import StatusPill from './StatusPill';

const icons = {
  privy: WalletCards,
  sumsub: ShieldCheck,
  gateway: Cable,
  indexer: CircleDot,
};

export default function IntegrationStrip({ integrations }: { integrations: Integration[] }) {
  return (
    <section className='my-3 grid gap-2 sm:grid-cols-2 2xl:grid-cols-4' aria-label='Integration status'>
      {integrations.map((integration) => {
        const Icon = icons[integration.id as keyof typeof icons] || Cable;
        return (
          <article
            key={integration.id}
            className='grid min-h-14 grid-cols-[30px_minmax(0,1fr)_auto] items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 shadow-sm'
          >
            <div className='grid size-[30px] shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-700'>
              <Icon size={16} aria-hidden='true' />
            </div>
            <div className='min-w-0'>
              <strong className='block truncate text-sm text-slate-950'>{integration.label}</strong>
              <p className='m-0 hidden truncate text-xs text-slate-500 xl:block'>{integration.purpose}</p>
            </div>
            <StatusPill status={integration.status} />
          </article>
        );
      })}
    </section>
  );
}
