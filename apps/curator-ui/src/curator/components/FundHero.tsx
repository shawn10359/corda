import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

import { toUsd } from '../../app/productData';
import type { Fund } from '../../app/types';
import StatusPill from './StatusPill';

const navSeries = [
  { label: 'Jan', value: 1.0 },
  { label: 'Feb', value: 1.0085 },
  { label: 'Mar', value: 1.0168 },
  { label: 'Apr', value: 1.028 },
  { label: 'May', value: 1.0432 },
  { label: 'Jun', value: 1.0528 },
  { label: 'Jul', value: 1.0614 },
];

const allocations = [
  { label: 'Private credit', value: 38, color: '#ff5637' },
  { label: 'Treasury collateral', value: 24, color: '#8bc9ee' },
  { label: 'Cash buffer', value: 16, color: '#0f0f0f' },
  { label: 'Invoice finance', value: 22, color: '#d8d8d2' },
];

export default function FundHero({ fund }: { fund: Fund }) {
  const stats = [
    ['Total NAV', fund.nav === null ? '—' : `$${fund.nav.toFixed(4)}`],
    ['Investors', '1,229'],
    ['Supply', '1,032,213'],
    ['AUM', toUsd(fund.aum)],
    ['Liquidity', toUsd(fund.availableLiquidity)],
  ];

  return (
    <section className='overflow-hidden rounded-[12px] border border-[#bababa] bg-[#eeeeea] shadow-[0_1px_0_rgba(0,0,0,0.04)]'>
      <div className='bg-[#0b0b0b] p-5 text-white'>
        <div className='flex flex-col gap-4 md:flex-row md:items-center md:justify-between'>
          <div className='flex min-w-0 items-center gap-3'>
            <div className='grid size-14 place-items-center rounded-[12px] bg-[#ff5637] text-xl font-black'>c</div>
            <div className='min-w-0'>
              <p className='m-0 text-[10px] font-black uppercase tracking-[0.08em] text-zinc-500'>
                {fund.network} / {fund.ticker}
              </p>
              <h2 className='m-0 truncate text-2xl font-black leading-tight'>{fund.name}</h2>
            </div>
            <StatusPill status={fund.status} />
          </div>
          <div className='flex flex-wrap gap-2'>
            <span className='inline-flex h-8 items-center rounded-[12px] border border-white/10 px-3 font-mono text-xs text-zinc-300'>
              {fund.subscriptionCutoff}
            </span>
          </div>
        </div>
      </div>

      <div className='grid gap-4 p-5'>
        <div className='grid gap-3 sm:grid-cols-2 xl:grid-cols-5'>
          {stats.map(([label, value]) => (
            <article key={label} className='min-h-[82px] rounded-[12px] border border-[#d6d6d0] bg-[#f7f7f3] p-4'>
              <span className='block text-[10px] font-black uppercase tracking-[0.08em] text-zinc-500'>{label}</span>
              <strong className='mt-2 block text-lg font-black leading-none text-[#111111]'>{value}</strong>
            </article>
          ))}
        </div>

        <article className='rounded-[12px] border border-[#d6d6d0] bg-white p-5'>
          <div className='mb-2 flex items-center justify-between gap-3'>
            <div>
              <p className='m-0 text-[10px] font-black uppercase tracking-[0.08em] text-zinc-500'>Vault performance</p>
              <strong className='text-sm font-black text-[#111111]'>NAV trend</strong>
            </div>
            <div className='flex rounded-[12px] border border-[#deded8] bg-[#eeeeea] p-0.5 text-[10px] font-black text-zinc-500'>
              <span className='rounded-[12px] bg-[#111111] px-2 py-1 text-white'>1Y</span>
              <span className='px-2 py-1'>All</span>
            </div>
          </div>
          <div className='relative h-[300px] overflow-hidden rounded-[12px] bg-[linear-gradient(to_bottom,transparent_0,transparent_31px,#f1f1ec_32px)] bg-[length:100%_32px]'>
            <svg className='pointer-events-none absolute inset-0 h-full w-full' viewBox='0 0 720 224' preserveAspectRatio='none' aria-hidden='true'>
              <path
                d='M0 168 C80 154 120 166 176 132 C232 98 278 112 336 92 C412 66 470 76 540 45 C610 16 666 22 720 7 L720 224 L0 224 Z'
                fill='#8bc9ee'
                opacity='0.42'
              />
              <path
                d='M0 168 C80 154 120 166 176 132 C232 98 278 112 336 92 C412 66 470 76 540 45 C610 16 666 22 720 7'
                fill='none'
                stroke='#8bc9ee'
                strokeWidth='3'
              />
            </svg>
            <ResponsiveContainer width='100%' height='100%'>
              <AreaChart data={navSeries} margin={{ top: 10, right: 12, bottom: 0, left: 0 }}>
                <defs>
                  <linearGradient id='curatorOverviewFill' x1='0' y1='0' x2='0' y2='1'>
                    <stop offset='5%' stopColor='#8bc9ee' stopOpacity={0.7} />
                    <stop offset='95%' stopColor='#8bc9ee' stopOpacity={0.04} />
                  </linearGradient>
                </defs>
                <XAxis dataKey='label' axisLine={false} tickLine={false} tick={{ fill: '#777771', fontSize: 11 }} />
                <YAxis hide domain={['dataMin - 0.01', 'dataMax + 0.01']} />
                <Tooltip
                  cursor={{ stroke: '#111111', strokeDasharray: '3 3' }}
                  contentStyle={{ border: '1px solid #111111', borderRadius: 2, boxShadow: 'none', fontSize: 12 }}
                  formatter={(value) => [`$${Number(value).toFixed(4)}`, 'NAV']}
                />
                <Area type='monotone' dataKey='value' stroke='#8bc9ee' strokeWidth={2} fill='url(#curatorOverviewFill)' />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </article>

        <article className='rounded-[12px] border border-[#d6d6d0] bg-white p-5'>
          <p className='m-0 text-[10px] font-black uppercase tracking-[0.08em] text-zinc-500'>Allocations</p>
          <strong className='mt-1 block text-lg font-black text-[#111111]'>{toUsd(fund.aum)}</strong>
          <div className='mt-4 flex h-8 overflow-hidden rounded-[12px] border border-[#111111]/10'>
            {allocations.map((allocation) => (
              <span
                key={allocation.label}
                className='h-full'
                style={{ width: `${allocation.value}%`, backgroundColor: allocation.color }}
                aria-label={`${allocation.label} ${allocation.value}%`}
              />
            ))}
          </div>
          <div className='mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4'>
            {allocations.map((allocation) => (
              <div key={allocation.label} className='flex items-center justify-between gap-2 text-xs'>
                <span className='flex min-w-0 items-center gap-2 font-semibold text-zinc-600'>
                  <span className='size-2 shrink-0 rounded-[1px]' style={{ backgroundColor: allocation.color }} />
                  <span className='truncate'>{allocation.label}</span>
                </span>
                <strong className='font-mono text-[#111111]'>{allocation.value}%</strong>
              </div>
            ))}
          </div>
        </article>
      </div>
    </section>
  );
}
