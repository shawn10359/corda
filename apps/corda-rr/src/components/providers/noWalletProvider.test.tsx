import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { NoWalletProvider, useNoWallet } from '@/components/providers/NoWalletProvider';

function Gate() {
  const noWallet = useNoWallet();
  return (
    <button type='button' onClick={() => noWallet?.open()}>
      I don&apos;t have a wallet
    </button>
  );
}

function renderWithProvider() {
  return render(
    <NoWalletProvider>
      <Gate />
    </NoWalletProvider>
  );
}

const dialog = () => screen.queryByText('Getting a wallet');
const ask = () => fireEvent.click(screen.getByText("I don't have a wallet"));

describe('NoWalletProvider', () => {
  /* Opening on its own would block the email login, which needs no wallet. */
  it('shows nothing until it is asked for', () => {
    renderWithProvider();
    expect(dialog()).toBeNull();
  });

  it('opens when the investor says they have no wallet', () => {
    renderWithProvider();
    ask();
    expect(dialog()).not.toBeNull();
  });

  it('reopens after being dismissed', () => {
    renderWithProvider();
    ask();
    fireEvent.click(screen.getByLabelText('Close'));
    expect(dialog()).toBeNull();
    ask();
    expect(dialog()).not.toBeNull();
  });
});
