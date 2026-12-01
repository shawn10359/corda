/**
 * The deposit review step must not let a deposit through until the investor
 * has acknowledged the offering documents. One checkbox covers all of them,
 * and its label must name each one. This asserts the rendered gate, not just
 * the hook state behind it.
 */

import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SUBSCRIPTION_SIGNING_SENTENCE } from '@/lib/legal-documents';
import { DepositFlowModal } from '@/components/vault/DepositFlowModal';

// No investor profile here, so there is no KYC subject: free text, as the real hook gives.
vi.mock('@/components/vault/transaction-flow/useSignatory', async () => {
  const { freeTextSignatory } = await import('@/lib/signatory');
  return { useSignatory: () => freeTextSignatory(null) };
});

function renderReview() {
  return render(
    <DepositFlowModal
      open
      onOpenChange={() => {}}
      amount={1000}
      estimatedVTokens={926.7}
      priority='normal'
      walletAddress='7Np41oeYqPefeNQEHSv1UDhYrehxin3NStELsSKCT4K2'
      onComplete={() => {}}
    />
  );
}

// This project has no jest-dom matchers, so assert DOM properties directly.
const confirmButton = () => screen.getByRole('button', { name: 'Confirm Deposit' }) as HTMLButtonElement;

describe('deposit offering-document acknowledgements', () => {
  it('names every required document in one checkbox label', () => {
    renderReview();

    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes).toHaveLength(1);
    expect(boxes[0].checked).toBe(false);

    expect(screen.getByRole('link', { name: 'Offering Memorandum' }).getAttribute('href')).toBe('/offering-memorandum');
    expect(screen.getByRole('link', { name: 'Pricing Supplement' }).getAttribute('href')).toBe('/pricing-supplement');
    expect(screen.getByRole('link', { name: 'Subscription Agreement' }).getAttribute('href')).toBe('/subscription-agreement');
    expect(screen.getByRole('link', { name: 'Tokenized Loan Note' }).getAttribute('href')).toBe('/tokenized-loan-note');

    expect(boxes[0].labels?.[0]?.textContent).toBe(
      'I have read and accept the Offering Memorandum, Pricing Supplement, Subscription Agreement and Tokenized Loan Note.'
    );
  });

  it('gates Confirm on the single checkbox and the typed name', () => {
    renderReview();
    const box = screen.getByRole('checkbox');
    const name = screen.getByLabelText('Full legal name');

    expect(confirmButton().disabled).toBe(true);

    fireEvent.click(box);
    expect(confirmButton().disabled).toBe(true);

    fireEvent.change(name, { target: { value: 'Jane Public' } });
    expect(confirmButton().disabled).toBe(false);

    // Unticking re-gates the deposit.
    fireEvent.click(box);
    expect(confirmButton().disabled).toBe(true);

    fireEvent.click(box);
    expect(confirmButton().disabled).toBe(false);

    fireEvent.change(name, { target: { value: '' } });
    expect(confirmButton().disabled).toBe(true);
  });

  it('renders the signing sentence and the name field once', () => {
    renderReview();

    expect(screen.getByText(SUBSCRIPTION_SIGNING_SENTENCE)).toBeTruthy();
    const inputs = screen.getAllByRole('textbox') as HTMLInputElement[];
    expect(inputs).toHaveLength(1);
    expect(inputs[0].maxLength).toBe(256);
    expect(inputs[0].getAttribute('aria-label')).toBe('Full legal name');
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
  });

  it('does not tick the checkbox when a document link is opened', () => {
    renderReview();
    const box = screen.getByRole('checkbox') as HTMLInputElement;

    fireEvent.click(screen.getByRole('link', { name: 'Offering Memorandum' }));

    expect(box.checked).toBe(false);
    expect(confirmButton().disabled).toBe(true);
  });
});
