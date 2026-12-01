import SolanaAddressLink from './SolanaAddressLink';

interface TransactionReviewSummaryProps {
  amount: string;
  amountLabel: string;
  destination: string;
  destinationLabel: string;
  details?: Array<{ label: string; value: string }>;
}

export default function TransactionReviewSummary({ amount, amountLabel, destination, destinationLabel, details = [] }: TransactionReviewSummaryProps) {
  return (
    <dl className='m-0 overflow-hidden rounded-[12px] border border-[#e4e4e4] bg-white'>
      <div className='bg-[#fbfbfb] px-5 py-5'>
        <dt className='text-[12px] font-medium text-[#777777]'>{amountLabel}</dt>
        <dd className='m-0 mt-2 break-words text-[30px] font-semibold leading-tight tracking-[-0.03em] text-[#111111] [font-variant-numeric:tabular-nums]'>
          {amount}
        </dd>
      </div>
      <div className='border-t border-[#eeeeee] px-5 py-4'>
        <dt className='text-[12px] font-medium text-[#777777]'>{destinationLabel}</dt>
        <dd className='m-0 mt-2'>
          <SolanaAddressLink address={destination} className='break-all font-mono text-[12px] leading-5 text-[#333333]'>
            {destination || 'Unavailable'}
          </SolanaAddressLink>
        </dd>
      </div>
      {details.map(({ label, value }) => (
        <div key={label} className='border-t border-[#eeeeee] px-5 py-3'>
          <dt className='text-[12px] font-medium text-[#777777]'>{label}</dt>
          <dd className='m-0 mt-1 break-all text-[12px] leading-5 text-[#333333]'>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
