import { Moon, Sun } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useTheme, type Theme } from '@/components/providers/ThemeProvider';

export interface ModeToggleViewProps {
  value: Theme;
  onChange: (next: Theme) => void;
  className?: string;
}

/** Controlled presentation. Use directly in stories or anywhere outside the ThemeProvider. */
export function ModeToggleView({ value, onChange, className }: ModeToggleViewProps) {
  return (
    <div
      role='radiogroup'
      aria-label='Theme'
      className={cn('inline-flex items-center p-0.5 rounded-round border border-lines-base bg-surface-popup', className)}
    >
      <ModeButton active={value === 'light'} label='Light mode' onClick={() => onChange('light')}>
        <Sun className='w-4 h-4' />
      </ModeButton>
      <ModeButton active={value === 'dark'} label='Dark mode' onClick={() => onChange('dark')}>
        <Moon className='w-4 h-4' />
      </ModeButton>
    </div>
  );
}

/** Context-wired toggle. Requires <ThemeProvider> ancestor. */
export function ModeToggle({ className }: { className?: string }) {
  const { theme, setTheme } = useTheme();
  return <ModeToggleView value={theme} onChange={setTheme} className={className} />;
}

function ModeButton({ active, label, onClick, children }: { active: boolean; label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type='button'
      role='radio'
      aria-checked={active}
      aria-label={label}
      onClick={onClick}
      className={cn(
        'inline-flex items-center justify-center w-7 h-7 rounded-round transition-colors duration-150',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-orange',
        active ? 'bg-control-toggle-active text-text-primary' : 'text-text-tertiary hover:text-text-secondary'
      )}
    >
      {children}
    </button>
  );
}
