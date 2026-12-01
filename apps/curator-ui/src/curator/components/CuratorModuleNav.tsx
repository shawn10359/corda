import { Blocks, FileStack, Gauge, KeyRound, Landmark, Layers3, SlidersHorizontal, Users } from 'lucide-react';
import { NavLink } from 'react-router';

import { cn } from '@/lib/utils';
import { useSession } from '../../app/auth/SessionContext';
import { canSeeModule } from '../../app/auth/moduleAccess';

const modules = [
  { to: '/curator', label: 'Overview', icon: Blocks },
  { to: '/curator/config', label: 'Vault Info', icon: Landmark },
  { to: '/curator/management', label: 'Operate', icon: SlidersHorizontal },
  { to: '/curator/nav', label: 'NAV', icon: Gauge },
  { to: '/curator/settlements', label: 'SPC', icon: Layers3 },
  { to: '/curator/investors', label: 'Invest', icon: Users },
  { to: '/curator/roles', label: 'Roles', icon: KeyRound },
  { to: '/curator/additional', label: 'More', icon: FileStack },
];

const topModules = [
  { to: '/curator', label: 'Overview', icon: Blocks },
  { to: '/curator/config', label: 'Vault Info', icon: Landmark },
  { to: '/curator/management', label: 'Treasury management', icon: SlidersHorizontal },
  { to: '/curator/nav', label: 'NAV', icon: Gauge },
  { to: '/curator/settlements', label: 'SPC', icon: Layers3 },
  { to: '/curator/investors', label: 'Investors', icon: Users },
  { to: '/curator/roles', label: 'Roles', icon: KeyRound },
];

export default function CuratorModuleNav({ variant = 'bar' }: { variant?: 'bar' | 'rail' | 'top' }) {
  const session = useSession();
  const visible = modules.filter((module) => canSeeModule(session, module.to));
  const visibleTop = topModules.filter((module) => canSeeModule(session, module.to));

  if (variant === 'top') {
    return (
      <nav className='flex min-w-0 flex-1 snap-x flex-nowrap items-center gap-1 overflow-x-auto px-3 py-3 sm:px-4 lg:px-6' aria-label='Curator modules'>
        {visibleTop.map((module) => (
          <NavLink
            key={module.to}
            to={module.to}
            end={module.to === '/curator'}
            className={({ isActive }) =>
              cn(
                'inline-flex h-8 shrink-0 snap-start items-center rounded-full px-3 text-[13px] font-semibold text-[#9e9e9e] transition hover:text-white sm:px-4 sm:text-[14px]',
                isActive && 'bg-[#ff5637] text-white shadow-none hover:bg-[#ff5637] hover:text-white'
              )
            }
          >
            {module.label}
          </NavLink>
        ))}
      </nav>
    );
  }

  if (variant === 'rail') {
    return (
      <nav
        className='grid auto-cols-[minmax(118px,1fr)] grid-flow-col gap-1 overflow-x-auto pb-1 lg:auto-cols-auto lg:grid-flow-row lg:overflow-visible lg:pb-0'
        aria-label='Curator modules'
      >
        {visible.map((module) => (
          <NavLink
            key={module.to}
            to={module.to}
            end={module.to === '/curator'}
            className={({ isActive }) =>
              cn(
                'grid min-h-10 grid-cols-[18px_minmax(0,1fr)] items-center gap-2 rounded-[12px] border border-transparent px-2.5 text-xs font-black text-slate-300 transition hover:border-white/10 hover:bg-white/[0.06] hover:text-white',
                isActive && 'border-white/10 bg-white text-[#111111] hover:bg-white hover:text-[#111111]'
              )
            }
          >
            <module.icon size={15} aria-hidden='true' />
            <span className='truncate'>{module.label}</span>
          </NavLink>
        ))}
      </nav>
    );
  }

  return (
    <nav className='flex flex-wrap gap-2 rounded-[12px] border border-slate-200 bg-white p-2 shadow-none' aria-label='Curator modules'>
      {visible.map((module) => (
        <NavLink
          key={module.to}
          to={module.to}
          end={module.to === '/curator'}
          className={({ isActive }) =>
            cn(
              'inline-flex min-h-10 shrink-0 items-center gap-2 rounded-[12px] px-3 text-xs font-black text-slate-600 transition hover:bg-slate-100 hover:text-slate-950',
              isActive && 'bg-[#090B0F] text-white hover:bg-[#090B0F] hover:text-white'
            )
          }
        >
          <module.icon size={16} aria-hidden='true' />
          {module.label}
        </NavLink>
      ))}
    </nav>
  );
}
