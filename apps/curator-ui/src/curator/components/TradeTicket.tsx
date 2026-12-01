import { ArrowDownToLine, ArrowUpFromLine } from 'lucide-react';
import { Form, useNavigation } from 'react-router';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

interface TradeTicketProps {
  title: string;
  intent: string;
  amountName: string;
  asset: string;
  submitLabel: string;
  estimate: string;
  direction: 'in' | 'out';
}

export default function TradeTicket({ title, intent, amountName, asset, submitLabel, estimate, direction }: TradeTicketProps) {
  const navigation = useNavigation();
  const Icon = direction === 'in' ? ArrowDownToLine : ArrowUpFromLine;

  return (
    <section className='grid gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-[0_18px_50px_rgba(15,23,42,0.10)]'>
      <div className='flex items-center gap-3'>
        <div className='grid size-[34px] place-items-center rounded-lg bg-blue-50 text-blue-600'>
          <Icon size={18} aria-hidden='true' />
        </div>
        <div>
          <p className='mb-1 text-[11px] font-black uppercase tracking-[0.08em] text-slate-500'>{asset}</p>
          <h2 className='m-0 text-lg font-extrabold leading-tight text-slate-950'>{title}</h2>
        </div>
      </div>
      <Form method='post' className='grid gap-3'>
        <input type='hidden' name='_intent' value={intent} />
        <Label>
          Amount
          <Input name={amountName} type='number' min='0' step='0.01' placeholder='0.00' />
        </Label>
        <div className='flex justify-between gap-3 text-xs text-slate-500'>
          <span>Estimated route</span>
          <strong className='text-right text-slate-950'>{estimate}</strong>
        </div>
        <Button type='submit' disabled={navigation.state !== 'idle'}>
          {submitLabel}
        </Button>
      </Form>
    </section>
  );
}
