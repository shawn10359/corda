/**
 * Retry-after-failure for the deposit flow (CONVENTIONS rule #8), driven
 * through the sidebar so the modal, the toast and the state the sidebar
 * keeps between them are exercised together.
 *
 * A failed or cancelled deposit, once its modal is closed, must not come
 * back when the investor starts again: Deposit, the toast's retry and a
 * dismissed toast all lead to a fresh Step 1 (PROT-3896). A wallet
 * rejection is a cancellation, not a failure (PROT-3897).
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DepositSidebar } from '@/components/vault/DepositSidebar';
import { VaultProvider } from '@/components/providers/VaultProvider';
import { VAULT, submitDeposit } from '@/lib/mock-data';
import { APPROVAL_TIMED_OUT_TITLE, USER_CANCELLED_MESSAGE, approvalTimedOutMessage } from '@/lib/transaction-error';

// No investor profile here, so there is no KYC subject: free text, as the real hook gives.
vi.mock('@/components/vault/transaction-flow/useSignatory', async () => {
  const { freeTextSignatory } = await import('@/lib/signatory');
  return { useSignatory: () => freeTextSignatory(null) };
});

vi.mock('@/components/providers/useWalletBalances', () => ({
  useWalletBalances: () => ({ usdc: 12480.5, vtoken: 12480.5 }),
}));

vi.mock('@/lib/mock-data', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mock-data')>()),
  submitDeposit: vi.fn(),
}));

const mockedSubmit = submitDeposit as unknown as ReturnType<typeof vi.fn>;

function walletRejection() {
  return Object.assign(new Error('User rejected the request.'), { code: 4001 });
}

function renderSidebar() {
  render(
    <MemoryRouter>
      <VaultProvider vault={{ ...VAULT, vtokenPrice: 1.2, usdcUsdPrice: 1 }}>
        <DepositSidebar />
      </VaultProvider>
    </MemoryRouter>
  );
  fireEvent.change(screen.getByLabelText('Enter USDC Amount'), {
    target: { value: '1000' },
  });
}

// The mode toggle is also labelled "Deposit"; the submit button comes last.
function clickDeposit() {
  const buttons = screen.getAllByRole('button', { name: 'Deposit' });
  fireEvent.click(buttons[buttons.length - 1]);
}

async function confirmDeposit() {
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.change(screen.getByLabelText('Full legal name'), {
    target: { value: 'Alice Investor' },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Deposit' }));
  });
}

async function failDeposit(error: Error) {
  mockedSubmit.mockRejectedValueOnce(error);
  clickDeposit();
  await confirmDeposit();
}

// The shape web3.js's SendTransactionError gives the vault rejecting an expired attestation.
function attestationExpired() {
  const log = 'Program log: AnchorError occurred. Error Code: AttestationExpired. Error Number: 6025. ' + 'Error Message: Attestation has expired.';
  return Object.assign(
    new Error(
      'Simulation failed. \nMessage: Transaction simulation failed: Error processing Instruction 2: ' + `custom program error: 0x1789. \nLogs: \n["${log}"].`
    ),
    {
      transactionMessage: 'Transaction simulation failed: Error processing Instruction 2: custom program error: 0x1789',
      transactionLogs: [log],
    }
  );
}

const idempotencyKeyOfCall = (call: number) => mockedSubmit.mock.calls[call][1].idempotencyKey as string;

const isOnReviewStep = () =>
  screen.queryByText('Review Your Deposit') !== null &&
  (screen.getByRole('checkbox') as HTMLInputElement).checked === false &&
  (screen.getByLabelText('Full legal name') as HTMLInputElement).value === '';

describe('deposit retry after a failure or cancellation', () => {
  beforeEach(() => {
    mockedSubmit.mockReset();
  });

  it('shows a wallet rejection as cancelled, not failed', async () => {
    renderSidebar();
    await failDeposit(walletRejection());

    expect(screen.getByText('Transaction Cancelled')).toBeTruthy();
    expect(screen.getByText(USER_CANCELLED_MESSAGE)).toBeTruthy();
    expect(screen.queryByText('Transaction Failed')).toBeNull();
    expect(screen.getByRole('button', { name: 'Try Again' })).toBeTruthy();

    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[1]);

    expect(screen.getByText('Transaction Cancelled')).toBeTruthy();
    // The toast says the same thing as the modal it replaced.
    expect(screen.getByText(USER_CANCELLED_MESSAGE, { exact: false })).toBeTruthy();
    expect(screen.getByText('Try again.')).toBeTruthy();
  });

  it('keeps the failed treatment for errors other than a rejection', async () => {
    renderSidebar();
    await failDeposit(new Error('Transaction rejected by RPC'));

    expect(screen.getByText('Transaction Failed')).toBeTruthy();
    expect(screen.getByText('Transaction rejected by RPC')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
  });

  it('shows an expired attestation as an approval timeout in the modal and the toast', async () => {
    renderSidebar();
    await failDeposit(attestationExpired());

    expect(screen.getByText(APPROVAL_TIMED_OUT_TITLE)).toBeTruthy();
    expect(screen.getByText(approvalTimedOutMessage('deposit'))).toBeTruthy();
    expect(screen.queryByText('Transaction Failed')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.getByText(APPROVAL_TIMED_OUT_TITLE)).toBeTruthy();
    expect(screen.getByText(approvalTimedOutMessage('deposit'), { exact: false })).toBeTruthy();
  });

  it('starts a fresh deposit from Deposit after the modal is closed with Cancel', async () => {
    renderSidebar();
    await failDeposit(new Error('network error'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    clickDeposit();

    expect(isOnReviewStep()).toBe(true);
    expect(screen.queryByText('Transaction Failed')).toBeNull();
  });

  it('starts a fresh deposit from Deposit after the modal is closed with the X', async () => {
    renderSidebar();
    await failDeposit(new Error('network error'));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    // The X used to close without telling the flow, so no toast appeared.
    expect(screen.getByText('Transaction Failed')).toBeTruthy();

    clickDeposit();

    expect(isOnReviewStep()).toBe(true);
  });

  it("restarts at Step 1 from the toast's Try again", async () => {
    renderSidebar();
    await failDeposit(walletRejection());
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[1]);

    fireEvent.click(screen.getByText('Try again.'));

    expect(isOnReviewStep()).toBe(true);
  });

  it('starts a fresh deposit after the toast is dismissed', async () => {
    renderSidebar();
    await failDeposit(new Error('network error'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByLabelText('Dismiss'));

    expect(screen.queryByText('Transaction Failed')).toBeNull();

    clickDeposit();

    expect(isOnReviewStep()).toBe(true);
  });

  it('reopens the failure from the toast and retries it with the same idempotency key', async () => {
    renderSidebar();
    await failDeposit(new Error('network error'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    fireEvent.click(screen.getByText('Transaction Failed'));
    expect(screen.getByRole('button', { name: 'Try Again' })).toBeTruthy();

    mockedSubmit.mockReturnValueOnce(new Promise(() => {}));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    });

    expect(mockedSubmit).toHaveBeenCalledTimes(2);
    expect(idempotencyKeyOfCall(1)).toBe(idempotencyKeyOfCall(0));
  });

  it('gives a new deposit after a failure its own idempotency key', async () => {
    renderSidebar();
    await failDeposit(new Error('network error'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    mockedSubmit.mockReturnValueOnce(new Promise(() => {}));
    clickDeposit();
    await confirmDeposit();

    expect(mockedSubmit).toHaveBeenCalledTimes(2);
    expect(idempotencyKeyOfCall(1)).not.toBe(idempotencyKeyOfCall(0));
  });
});
