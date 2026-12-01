import { useEffect } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GetNotifiedModal } from '@/components/vault/GetNotifiedModal';
import type { NotifyResult } from '@/lib/notify-api';

// Stand-in for Cloudflare's widget: a button that hands the modal a token, and counts its mounts.
let tokenCounter = 0;
const widget = vi.hoisted(() => ({ mounts: 0, siteKeys: [] as string[] }));
vi.mock('@/components/ui/TurnstileWidget', () => ({
  TurnstileWidget: ({ siteKey, onToken }: { siteKey: string; onToken: (token: string | null) => void }) => {
    useEffect(() => {
      widget.mounts += 1;
      widget.siteKeys.push(siteKey);
    }, [siteKey]);
    return (
      <button type='button' onClick={() => onToken(`token-${++tokenCounter}`)}>
        Pass captcha
      </button>
    );
  },
}));

beforeEach(() => {
  widget.mounts = 0;
  widget.siteKeys = [];
});

function renderModal(onSubmit: (email: string, token: string) => Promise<NotifyResult>) {
  const onOpenChange = vi.fn();
  render(<GetNotifiedModal open onOpenChange={onOpenChange} title='Get notified' siteKey='site-key' onSubmit={onSubmit} />);
  return { onOpenChange };
}

const emailInput = () => screen.getByLabelText('Email address') as HTMLInputElement;
const submitButton = () => screen.getByRole('button', { name: /submit/i }) as HTMLButtonElement;

async function fillAndSubmit(email: string) {
  fireEvent.change(emailInput(), { target: { value: email } });
  fireEvent.click(screen.getByRole('button', { name: 'Pass captcha' }));
  await act(async () => {
    fireEvent.click(submitButton());
  });
}

describe('GetNotifiedModal', () => {
  it('keeps Submit disabled until the captcha passes', () => {
    renderModal(vi.fn());
    expect(submitButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Pass captcha' }));
    expect(submitButton().disabled).toBe(false);
  });

  it('rejects an invalid email in the UI without calling the API', async () => {
    const onSubmit = vi.fn();
    renderModal(onSubmit);
    await fillAndSubmit('jane@example');

    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText('Enter a valid email address.')).toBeTruthy();
    expect(emailInput().getAttribute('aria-invalid')).toBe('true');
  });

  it('submits the normalised email with the captcha token and shows success', async () => {
    const onSubmit = vi.fn(async () => ({ ok: true }) as const);
    const { onOpenChange } = renderModal(onSubmit);
    await fillAndSubmit('  Jane@Example.com ');

    expect(onSubmit).toHaveBeenCalledWith('jane@example.com', expect.stringMatching(/^token-/));
    expect(screen.getByText('You are on the list')).toBeTruthy();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it.each([
    ['rate_limited', 'Too many attempts. Please try again later.'],
    ['captcha_failed', 'We could not complete the security check. Please try again.'],
    ['unavailable', 'Notifications are not available yet. Please try again later.'],
    ['network', 'Something went wrong. Please try again.'],
  ] as const)('stays open on %s, keeps the email and asks for a new captcha', async (error, message) => {
    const onSubmit = vi.fn(async () => ({ ok: false, error }) as const);
    const { onOpenChange } = renderModal(onSubmit);
    await fillAndSubmit('jane@example.com');

    expect(screen.getByRole('alert').textContent).toBe(message);
    expect(emailInput().value).toBe('jane@example.com');
    expect(submitButton().disabled).toBe(true);
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('shows a server-side email rejection on the field', async () => {
    renderModal(vi.fn(async () => ({ ok: false, error: 'invalid_email' }) as const));
    await fillAndSubmit('jane@example.com');
    expect(screen.getByText('Enter a valid email address.')).toBeTruthy();
  });

  it('mounts the captcha once per open, with the given site key', () => {
    const { rerender } = render(<GetNotifiedModal open onOpenChange={vi.fn()} siteKey='site-key' onSubmit={vi.fn()} />);
    expect(widget.mounts).toBe(1);
    expect(widget.siteKeys).toEqual(['site-key']);

    rerender(<GetNotifiedModal open={false} onOpenChange={vi.fn()} siteKey='site-key' onSubmit={vi.fn()} />);
    rerender(<GetNotifiedModal open onOpenChange={vi.fn()} siteKey='site-key' onSubmit={vi.fn()} />);
    expect(widget.mounts).toBe(2);
  });

  it('links the consent line to the privacy policy', () => {
    renderModal(vi.fn());
    expect(screen.getByRole('link', { name: 'Privacy Policy' }).getAttribute('href')).toBe('/privacy-policy');
  });
});
