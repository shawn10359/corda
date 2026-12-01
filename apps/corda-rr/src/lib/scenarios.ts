/**
 * Deterministic scenario picker for the mock data layer.
 *
 * Async functions in `mock-data.ts` read their default outcome from
 * `currentScenarios` so stories can reproduce every UI state without
 * `Math.random()` or live wallets. Stories set the scenario in
 * `beforeEach`.
 *
 * When the data team migrates components to fetch-backed `/api/*`
 * routes, this entire module is deleted and per-story MSW handler
 * overrides take over the same role.
 */

export type SubmitDepositScenario = 'success' | 'fail' | 'slow';
export type SubmitRedemptionScenario = 'success' | 'fail' | 'slow';
export type ConnectWalletScenario = 'success' | 'rejected';
export type CheckKycStatusScenario = 'approved' | 'rejected';

export interface Scenarios {
  submitDeposit: SubmitDepositScenario;
  submitRedemption: SubmitRedemptionScenario;
  connectWallet: ConnectWalletScenario;
  checkKycStatus: CheckKycStatusScenario;
}

const defaults: Scenarios = {
  submitDeposit: 'success',
  submitRedemption: 'success',
  connectWallet: 'success',
  checkKycStatus: 'approved',
};

export const currentScenarios: Scenarios = { ...defaults };

export function setScenarios(overrides: Partial<Scenarios>): void {
  Object.assign(currentScenarios, overrides);
}

export function resetScenarios(): void {
  Object.assign(currentScenarios, defaults);
}
