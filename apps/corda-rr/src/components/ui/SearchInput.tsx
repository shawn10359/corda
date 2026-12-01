import { Search } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface SearchInputProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  ariaLabel?: string;
}

export function SearchInput({ value, onChange, placeholder = 'Search', className, ariaLabel = 'Search' }: SearchInputProps) {
  return (
    <div
      className={cn(
        'relative flex items-center bg-white dark:bg-surface-primary-panel border border-border-med dark:border-lines-base rounded-md h-9 px-3',
        'focus-within:border-text-charcoal transition-colors',
        className
      )}
    >
      <Search className='w-3.5 h-3.5 text-text-light-gray dark:text-text-tertiary shrink-0' aria-hidden='true' />
      <input
        type='search'
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel}
        className={cn(
          'flex-1 ml-2 bg-transparent border-none outline-none',
          'font-display text-label-md text-text-black dark:text-text-primary placeholder:text-text-light-gray dark:placeholder:text-text-tertiary'
        )}
      />
    </div>
  );
}
