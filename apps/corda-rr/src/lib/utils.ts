import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * Merge Tailwind classes with clsx. This is the standard shadcn/ui
 * pattern for conditional class composition.
 *
 * Usage:
 *   cn("px-4 py-2", isActive && "bg-brand-orange", className)
 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function pickFirstDefined<T>(...args: (T | null | undefined)[]): T | null {
  return args.find((value) => value != null) ?? null;
}
