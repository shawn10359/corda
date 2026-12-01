import type { ActivityStatus, StepStatus, VendorStatus } from '../../app/types';

type StatusKind = ActivityStatus | StepStatus | VendorStatus | string;

const normalize = (status: StatusKind) => String(status).toLowerCase().replace(/\s+/g, '-');

const statusClass = (status: StatusKind, tone?: string) => {
  const value = tone || normalize(status);
  if (['complete', 'ok', 'ready', 'active', 'settled', 'ready-to-settle', 'approved', 'ready-to-execute', 'executed'].includes(value)) {
    return 'bg-[#20ad38]';
  }
  if (
    [
      'reviewing',
      'pending',
      'partial',
      'pending-review',
      'open',
      'kyc-refresh',
      'liquidity-check',
      'refresh',
      'awaiting',
      'landing',
      'awaiting-signatures',
      'wallet-assigned',
    ].includes(value)
  ) {
    return 'bg-[#f6a014]';
  }
  if (['stubbed', 'blocked', 'needs-review', 'rejected', 'attestation-expiring', 'waived'].includes(value)) {
    return 'bg-[#ed3d2d]';
  }
  return 'bg-[#9a9a9a]';
};

export default function StatusPill({ status, tone }: { status: StatusKind; tone?: string }) {
  return (
    <span className='inline-flex min-h-8 items-center justify-center gap-2 whitespace-nowrap rounded-full bg-[#eeeeee] px-3.5 text-[13px] font-semibold capitalize text-[#111111]'>
      <span className={`size-2.5 rounded-full ${statusClass(status, tone)}`} aria-hidden='true' />
      {status}
    </span>
  );
}
