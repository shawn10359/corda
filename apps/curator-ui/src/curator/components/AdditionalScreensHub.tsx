import { Link } from 'react-router';

import { Button } from '@/components/ui/button';
import CuratorPanel from './CuratorPanel';

export default function AdditionalScreensHub() {
  const operationLinks = [
    ['Treasury management', 'Manage flow controls, asset security, emergency response, and RBAC administration.', '/curator/management'],
    ['Vault', 'Review live vault information and operate config after the account exists on chain.', '/curator/config'],
  ];

  return (
    <div className='grid gap-4'>
      <CuratorPanel eyebrow='Curator operations' title='Operational shortcuts' bodyClassName='bg-[#f4f4f0] p-5'>
        <div className='grid gap-4 lg:grid-cols-[0.82fr_1.18fr]'>
          <div className='rounded-[14px] bg-[#171717] p-5 text-white'>
            <p className='m-0 text-[11px] font-black uppercase tracking-[0.12em] text-zinc-500'>Curator operations</p>
            <h3 className='m-0 mt-2 max-w-[320px] text-[30px] font-black leading-[0.96]'>Operate a Corda Vault</h3>
            <p className='m-0 mt-4 max-w-[360px] text-[13px] font-semibold leading-5 text-zinc-500'>
              Jump directly into treasury management and configuration surfaces.
            </p>
            <Button asChild className='mt-5 h-10 rounded-[12px] bg-[#ff5637] text-xs font-black hover:bg-[#ed3d2d]' type='button'>
              <Link to='/curator/management'>Open operations</Link>
            </Button>
          </div>
          <div className='grid gap-3'>
            {operationLinks.map(([title, detail, href], index) => (
              <Link
                key={title}
                to={href}
                className='grid min-h-[76px] gap-1 rounded-[12px] border border-[#deded8] bg-white px-4 py-3 text-[#111111] transition hover:border-[#111111]'
              >
                <span className='flex items-center justify-between gap-3'>
                  <strong className='text-[15px] font-semibold'>{title}</strong>
                  <span className='grid size-7 place-items-center rounded-full bg-[#f0f0ec] text-[11px] font-black'>{index + 1}</span>
                </span>
                <span className='text-[12px] font-semibold leading-5 text-[#777777]'>{detail}</span>
              </Link>
            ))}
          </div>
        </div>
      </CuratorPanel>
    </div>
  );
}
