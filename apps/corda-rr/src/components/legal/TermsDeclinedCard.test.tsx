import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SUPPORT_CONTACT_EMAIL } from '@/lib/legal-config';
import { TermsDeclinedCard } from '@/components/legal/TermsDeclinedCard';

describe('TermsDeclinedCard', () => {
  it('states why access is restricted and how to regain it', () => {
    render(<TermsDeclinedCard />);

    expect(screen.getByRole('heading', { name: 'Access restricted' })).toBeTruthy();
    expect(screen.getByText(/declined the Corda Terms of Service and Privacy Notice/)).toBeTruthy();
    expect(screen.getByText(/accept them at any time/)).toBeTruthy();
  });

  it('points the help link at the support email by default', () => {
    render(<TermsDeclinedCard />);

    const link = screen.getByRole('link', { name: 'contact us here' });
    expect(link.getAttribute('href')).toBe('mailto:support@corda.xyz');
    expect(SUPPORT_CONTACT_EMAIL).toBe('support@corda.xyz');
  });

  it('uses the supplied contact target when given', () => {
    render(<TermsDeclinedCard contactHref='https://help.corda.test' />);

    expect(screen.getByRole('link', { name: 'contact us here' }).getAttribute('href')).toBe('https://help.corda.test');
  });

  it('calls onBackToHome when the CTA is pressed', () => {
    const onBackToHome = vi.fn();
    render(<TermsDeclinedCard onBackToHome={onBackToHome} />);

    fireEvent.click(screen.getByRole('button', { name: 'Back to Corda.xyz' }));

    expect(onBackToHome).toHaveBeenCalledTimes(1);
  });

  it('renders the CTA without a handler and does not throw on click', () => {
    render(<TermsDeclinedCard />);

    const cta = screen.getByRole('button', { name: 'Back to Corda.xyz' });
    expect(() => fireEvent.click(cta)).not.toThrow();
  });

  it('offers a way back to sign-in only when one is wired up', () => {
    const onSignInAgain = vi.fn();
    const { rerender } = render(<TermsDeclinedCard />);
    expect(screen.queryByRole('button', { name: 'Sign in again' })).toBeNull();

    rerender(<TermsDeclinedCard onSignInAgain={onSignInAgain} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }));

    expect(onSignInAgain).toHaveBeenCalledTimes(1);
  });

  it('locks the sign-in action while a sign-out is in flight', () => {
    render(<TermsDeclinedCard onSignInAgain={vi.fn()} signInAgainLabel='Signing out…' busy />);

    const action = screen.getByRole('button', {
      name: 'Signing out…',
    }) as HTMLButtonElement;
    expect(action.disabled).toBe(true);
  });
});
