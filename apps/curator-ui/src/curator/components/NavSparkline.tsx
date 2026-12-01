import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

import type { InvestorState } from '../../app/types';

export default function NavSparkline({ investor }: { investor: InvestorState }) {
  return (
    <section className='min-h-[274px] rounded-lg border border-slate-200 bg-white p-4 shadow-[0_18px_50px_rgba(15,23,42,0.10)]'>
      <div className='mb-3 flex items-start justify-between gap-3'>
        <div>
          <p className='mb-1 text-[11px] font-black uppercase tracking-[0.08em] text-slate-500'>Performance</p>
          <h2 className='m-0 text-lg font-extrabold leading-tight text-slate-950'>NAV history</h2>
        </div>
      </div>
      <div className='h-[210px]'>
        <ResponsiveContainer width='100%' height='100%'>
          <AreaChart data={investor.navSeries} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id='navFill' x1='0' y1='0' x2='0' y2='1'>
                <stop offset='5%' stopColor='#2084ff' stopOpacity={0.38} />
                <stop offset='95%' stopColor='#2084ff' stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <XAxis dataKey='label' axisLine={false} tickLine={false} tick={{ fill: '#697384', fontSize: 11 }} />
            <YAxis hide domain={['dataMin - 0.01', 'dataMax + 0.01']} />
            <Tooltip
              cursor={{ stroke: '#c7d2e4', strokeDasharray: '3 3' }}
              contentStyle={{ border: '1px solid #d8dee8', borderRadius: 8, boxShadow: '0 14px 30px rgba(15, 23, 42, 0.12)' }}
              formatter={(value) => [`$${Number(value).toFixed(4)}`, 'NAV']}
            />
            <Area type='monotone' dataKey='value' stroke='#2084ff' strokeWidth={2} fill='url(#navFill)' />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}
