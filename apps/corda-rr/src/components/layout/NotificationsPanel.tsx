import { ArrowLeftRight, CheckCircle2, ChevronRight, Clock, XCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { RightPanel } from '@/components/layout/RightPanel';

export type NotificationTone = 'status-changed' | 'success' | 'failed' | 'pending';

export interface NotificationItem {
  id: string;
  tone: NotificationTone;
  title: string;
  /** Pre-formatted timestamp string, e.g. "12 minutes ago". */
  timestamp?: string;
  detailHref?: string;
  onViewDetails?: () => void;
}

export interface NotificationsPanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  notifications: NotificationItem[];
  /** Called when the "Clear All" link is clicked. */
  onClearAll?: () => void;
}

export function NotificationsPanel({ open, onOpenChange, notifications, onClearAll }: NotificationsPanelProps) {
  return (
    <RightPanel open={open} onOpenChange={onOpenChange} title='Notifications' closeLabel='Close notifications'>
      <div className='px-6 py-2 flex justify-end'>
        <button type='button' onClick={onClearAll} className='font-display text-label-sm text-text-secondary hover:text-text-primary underline'>
          Clear All
        </button>
      </div>

      <div className='flex-1 overflow-y-auto px-4 py-2 flex flex-col'>
        {notifications.length === 0 ? (
          <p className='px-2 py-8 font-display text-body-md text-text-gray dark:text-text-secondary text-center'>You&rsquo;re all caught up.</p>
        ) : (
          notifications.map((n) => <NotificationRow key={n.id} item={n} />)
        )}
      </div>
    </RightPanel>
  );
}

function NotificationRow({ item }: { item: NotificationItem }) {
  const Icon = ICONS[item.tone];
  const tint = TINTS[item.tone];

  const ViewDetails = item.detailHref ? (
    <a
      href={item.detailHref}
      className='font-display text-label-sm text-text-gray dark:text-text-secondary hover:text-text-black dark:hover:text-text-primary underline'
    >
      View Details
    </a>
  ) : item.onViewDetails ? (
    <button
      type='button'
      onClick={item.onViewDetails}
      className='font-display text-label-sm text-text-gray dark:text-text-secondary hover:text-text-black dark:hover:text-text-primary underline'
    >
      View Details
    </button>
  ) : null;

  return (
    <div className='flex items-center gap-3 rounded-md px-3 py-3 hover:bg-surface-sublabel transition-colors'>
      <span className={cn('w-8 h-8 rounded-full flex items-center justify-center shrink-0', tint)}>
        <Icon className='w-4 h-4 text-white' aria-hidden='true' />
      </span>
      <div className='flex-1 min-w-0'>
        <p className='font-display font-medium text-label-md text-text-black dark:text-text-primary truncate'>{item.title}</p>
        {item.timestamp ? <p className='font-display text-body-sm text-text-gray dark:text-text-secondary'>{item.timestamp}</p> : null}
      </div>
      {ViewDetails}
      <ChevronRight className='w-4 h-4 text-text-tertiary shrink-0' />
    </div>
  );
}

const ICONS = {
  'status-changed': ArrowLeftRight,
  success: CheckCircle2,
  failed: XCircle,
  pending: Clock,
};

const TINTS: Record<NotificationTone, string> = {
  'status-changed': 'bg-brand-orange',
  success: 'bg-status-success',
  failed: 'bg-semantic-error',
  pending: 'bg-status-warning',
};
