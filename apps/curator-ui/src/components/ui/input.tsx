import * as React from 'react';

import { cn } from '@/lib/utils';

const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(({ className, type, ...props }, ref) => (
  <input
    type={type}
    className={cn(
      'flex h-11 w-full rounded-[8px] border border-[#dddddd] bg-[#fbfbfb] px-4 py-2 text-sm font-semibold text-[#111111] outline-none transition-colors file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-[#9a9a9a] focus:border-[#ff5637] focus:ring-2 focus:ring-[#ff5637]/20 disabled:cursor-not-allowed disabled:opacity-50',
      className
    )}
    ref={ref}
    {...props}
  />
));
Input.displayName = 'Input';

export { Input };
