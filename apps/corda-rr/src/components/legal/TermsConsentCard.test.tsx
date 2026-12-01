import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TermsConsentCard } from '@/components/legal/TermsConsentCard';

const acceptButton = () => screen.getByRole('button', { name: 'Accept and continue' }) as HTMLButtonElement;

describe('TermsConsentCard', () => {
  it("shows the legal text and nothing about the vault's returns", () => {
    render(<TermsConsentCard onAccept={vi.fn()} onDecline={vi.fn()} />);

    expect(screen.getByText(/By proceeding, you confirm/)).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'About EPIC' })).toBeNull();
    expect(screen.queryByText(/p\.a\./)).toBeNull();
  });

  it('needs both boxes ticked before accept', () => {
    const onAccept = vi.fn();
    render(<TermsConsentCard onAccept={onAccept} onDecline={vi.fn()} />);

    expect(acceptButton().disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/Terms of Service/));
    expect(acceptButton().disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/Privacy Notice/));
    expect(acceptButton().disabled).toBe(false);
    fireEvent.click(acceptButton());
    expect(onAccept).toHaveBeenCalledTimes(1);
  });

  it('declines', () => {
    const onDecline = vi.fn();
    render(<TermsConsentCard onAccept={vi.fn()} onDecline={onDecline} />);

    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
    expect(onDecline).toHaveBeenCalledTimes(1);
  });
});
