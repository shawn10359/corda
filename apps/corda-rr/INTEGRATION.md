# Integration Guide

How to replace mock data with real implementations. Written for the Corda dev team.

## Find all integration points

```bash
grep -rn "TODO: Replace" src/ app/
```

Most mocks live in `src/lib/mock-data.ts` (and the synthetic KYC ref in [`app/routes/api.kyc.start.ts`](app/routes/api.kyc.start.ts)). Preserve function signatures and return types — components and resource routes will continue working unchanged.

## Integration points

### 1. Invite code validation
**Mock:** `validateInviteCode(token: string): Promise<boolean>`
**Replace with:** API call to your invite code endpoint.

### 2. Wallet connection
**Mock:** `connectWallet(wallet: Wallet): Promise<WalletInfo>`
**Replace with:** Privy SDK integration (confirmed as planned integration).

### 3. USDC balance
**Mock:** `MOCK_USDC_BALANCE` constant
**Replace with:** On-chain read of connected wallet's USDC token account.

### 4. Vault data
**Mock:** `VAULT` constant
**Replace with:** On-chain read or backend API for vault state.

### 5. Deposit transaction
**Mock:** `submitDeposit(amount, opts?: { idempotencyKey?, scenario? }): Promise<{ txHash, vtokens }>`
**Replace with:** Real Solana transaction via the vault program. Forward `opts.idempotencyKey` to the backend as the `Idempotency-Key` header.

### 6. Transaction history
**Mock:** `MOCK_TRANSACTIONS` constant
**Replace with:** Indexer or backend API query.

### 7. Leaderboard
**Mock:** `MOCK_LEADERBOARD` constant
**Replace with:** Paginated API call.

## Planned integrations (separate scope)

- **Privy** — wallet connection, embedded wallets, auth/sessions
- **Intercom** — customer support chat widget
- Additional integrations TBD

## Testing after integration

1. `npm run typecheck` — fix any type errors
2. `npm run dev` — click through affected flows
3. `npm run build` — verify production build (client + SSR server bundle)
4. `npm run test` — Vitest

## Environment variables

Use `.env.local` for local dev (already gitignored). Add the same variables to Vercel project settings.

- `PUBLIC_*` — exposed to the client bundle via Vite's `envPrefix` in [`vite.config.ts`](vite.config.ts). Read with `import.meta.env.PUBLIC_X` (never `process.env.X` — that crashes hydration). Use for public RPC endpoints, public API URLs, dev-panel toggles, Sentry DSN. Never put a secret behind this prefix.
- Unprefixed — server-only (API secrets, signing keys). Read with `process.env.X` in loaders / actions only.
