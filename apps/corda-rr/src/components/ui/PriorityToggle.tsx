import { TogglePills } from '@/components/ui/TogglePills';

export type TransactionPriority = 'normal';

const PRIORITY_OPTIONS = [{ label: 'Normal', value: 'normal' }] as const;

export interface PriorityToggleProps {
  value: TransactionPriority;
  onChange: (value: TransactionPriority) => void;
  size?: 'xs' | 'sm' | 'md';
  className?: string;
}

export function PriorityToggle({ value, onChange, size = 'sm', className }: PriorityToggleProps) {
  return <TogglePills options={PRIORITY_OPTIONS} value={value} onChange={(v) => onChange(v as TransactionPriority)} size={size} className={className} />;
}
