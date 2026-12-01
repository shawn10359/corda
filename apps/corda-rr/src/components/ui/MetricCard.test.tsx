// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MetricCard } from '@/components/ui/MetricCard';

afterEach(cleanup);

describe('MetricCard footnote', () => {
  it('renders on the hero variant', () => {
    render(<MetricCard variant='hero' label='Target yield p.a.*' value='10.00' footnote='*Target' />);
    expect(screen.getByText('*Target')).toBeTruthy();
  });

  it('is omitted when not given', () => {
    const { container } = render(<MetricCard variant='hero' label='Target yield' value='10.00' />);
    expect(container.querySelector('p')).toBeNull();
  });
});
