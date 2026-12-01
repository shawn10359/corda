import { Bell } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface NotificationPrefsProps {
  notifications: boolean;
  onToggle: () => void;
}

export function NotificationPrefs({ notifications, onToggle }: NotificationPrefsProps) {
  return (
    <div className='space-y-2'>
      <p className='font-display font-medium text-body-md text-text-black dark:text-text-primary'>Push Notification Preferences</p>
      <div className='bg-surface-warm-white dark:bg-surface-sublabel rounded-lg p-4 flex items-center justify-between'>
        <div className='flex items-center gap-3'>
          <Bell className='w-5 h-5 text-brand-orange shrink-0' />
          <div>
            <p className='font-display font-medium text-label-md text-text-black dark:text-text-primary'>Notifications</p>
            <p className='font-display text-label-sm text-text-gray dark:text-text-secondary'>Receive alerts when status changes</p>
          </div>
        </div>
        <button
          onClick={onToggle}
          className={cn('w-10 h-[22px] rounded-round relative transition-colors', notifications ? 'bg-brand-orange' : 'bg-text-light-gray')}
          role='switch'
          aria-checked={notifications}
        >
          <span
            className={cn('absolute top-[3px] w-4 h-4 rounded-full bg-white shadow-sm transition-transform', notifications ? 'left-[21px]' : 'left-[3px]')}
          />
        </button>
      </div>
    </div>
  );
}
