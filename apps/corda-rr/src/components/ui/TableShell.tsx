import { cn } from '@/lib/utils';

export interface TableShellProps {
  /** Title shown in the dark header bar. Pass null/undefined to omit the entire title bar. */
  title?: string | null;
  /** Right-aligned content in the dark header (e.g. filter TogglePills) */
  headerSlot?: React.ReactNode;
  /** Optional toolbar row rendered on warm-white below the dark header */
  toolbarSlot?: React.ReactNode;
  /** Optional drawer rendered between toolbar and body (e.g. filter drawer) */
  filterDrawer?: React.ReactNode;
  /** Optional footer rendered inside the card below rows (e.g. "View all") */
  footerSlot?: React.ReactNode;
  /** Column headers + rows */
  children: React.ReactNode;
  className?: string;
}

export function TableShell({ title, headerSlot, toolbarSlot, filterDrawer, footerSlot, children, className }: TableShellProps) {
  const hasToolbar = toolbarSlot != null;
  const hasHeader = title != null || headerSlot != null;

  return (
    <div
      className={cn(
        'rounded-md overflow-hidden',
        // Raised-card pattern: slightly lighter than page in both themes.
        // Light: white on cream. Dark: surface-sublabel (#333) on surface-base (#272626).
        'border border-border-med bg-white',
        'dark:border-lines-base dark:bg-surface-primary-panel',
        className
      )}
    >
      {/* Header bar — omitted when no title and no header slot. */}
      {hasHeader ? (
        <div className={cn('px-6 py-4 flex items-center justify-between gap-4', 'bg-text-charcoal dark:bg-surface-table-header')}>
          {title ? <h4 className='font-display text-label-sm text-white'>{title}</h4> : <span />}
          {headerSlot}
        </div>
      ) : null}

      {/* Optional toolbar row */}
      {hasToolbar && (
        <div className={cn('px-6 py-3 border-b', 'bg-surface-warm-white border-border-subtle', 'dark:bg-surface-sublabel dark:border-lines-base')}>
          {toolbarSlot}
        </div>
      )}

      {/* Optional drawer between toolbar and body */}
      {filterDrawer}

      {/* Body */}
      <div className='bg-white dark:bg-surface-base'>{children}</div>

      {/* Optional footer inside the card */}
      {footerSlot && <div className={cn('border-t bg-white border-border-subtle', 'dark:bg-surface-base dark:border-lines-base')}>{footerSlot}</div>}
    </div>
  );
}
