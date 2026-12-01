// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { FeaturedVaultCard } from '@/components/vault/FeaturedVaultCard';

afterEach(cleanup);

const baseProps = {
  name: 'Corda Equity Premium Income',
  manager: 'Autocallable notes',
  status: 'Open for Deposits' as const,
  info: [{ label: 'Access', value: 'Reg S' }],
  cta: { label: 'Explore This Investment' },
  footerNote: 'Minimum deposit: 1000 USDC',
};

describe('FeaturedVaultCard', () => {
  it('shows the footnote under the footer note', () => {
    render(<FeaturedVaultCard {...baseProps} footnote='*gross of fees' />);
    const footer = screen.getByText('Minimum deposit: 1000 USDC');
    const footnote = screen.getByText('*gross of fees');
    expect(footer.compareDocumentPosition(footnote) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows no footnote when none is given', () => {
    const { container } = render(<FeaturedVaultCard {...baseProps} />);
    expect(container.textContent).not.toContain('gross of fees');
  });
});
