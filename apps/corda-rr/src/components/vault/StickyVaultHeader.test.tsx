// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { StickyVaultHeader } from '@/components/vault/StickyVaultHeader';

afterEach(cleanup);

describe('StickyVaultHeader', () => {
  it('shows the footnote under the stats', () => {
    render(
      <MemoryRouter>
        <StickyVaultHeader
          vaultName='EPIC'
          stats={[{ label: 'Target yield', value: '~10% p.a.*' }]}
          footnote='*Gross of fees; not guaranteed; capital at risk.'
          positionValue='$0.00'
        />
      </MemoryRouter>
    );
    expect(screen.getByText('~10% p.a.*')).toBeTruthy();
    expect(screen.getByText('*Gross of fees; not guaranteed; capital at risk.')).toBeTruthy();
  });
});
