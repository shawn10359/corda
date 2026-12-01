# Handoff — Corda Investor UI

A frontend prototype for the Corda Protocol investor portal. This document
is the bridge between the prototype phase and the production-integration
phase. Read this before touching anything.

---

## TL;DR

- **Stack:** React Router v7 (framework mode, Vite) + TypeScript strict + Tailwind + Radix. Deployed on Vercel via `@vercel/react-router`.
- **State:** All UI flows for deposit, redemption, portfolio, vault, and
  invite-gate are implemented end-to-end against **mocked data and mocked
  async functions** — no backend, no chain calls, no real wallet adapter.
- **What ships when you wire real backends:** the UI itself. No component
  changes should be required when swapping the mocks for real APIs and
  wallet adapters — the mock module exposes the exact shapes consumers
  expect.
- **Verification before merging real-money flows:** see [Pre-merge checklist](#pre-merge-checklist).

---

## Architecture in one paragraph

Every page (`app/routes/<name>.tsx`) reads from a single mock module
(`src/lib/mock-data.ts`) and renders shared components from
`src/components/ui/` (the registry — primitives) and feature folders
under `src/components/{vault,portfolio,layout}/` (compositions). All
styling is Tailwind classes sourced from tokens in `tailwind.config.ts`.
The component registry uses CVA for variants and `cn()` for conditional
classes; complex interactions are built on Radix primitives. Money
formatting is centralised in `src/lib/format.ts` and enforced by rule.
Access control is enforced at login by Privy's allowlist. Geo-restriction
is enforced at the Cloudflare edge, ahead of the app. The app's one geo
check is the UK financial-promotion notice: the root middleware reads the
`CF-IPCountry` header Cloudflare adds and sends a UK visitor to
`/uk-notice-gate` before anything else, once per browser session.

---

## Where mocks live and how to swap them

All mock data and async functions are in **`src/lib/mock-data.ts`**, each
with a `// TODO: Replace` comment. There is **no other mock data anywhere
in the codebase** — this is the only file dev needs to touch when
integrating real backends.

### Constants (replace with API/RPC reads)

| Export | Purpose |
|---|---|
| `VAULT` | Static vault metadata (name, APY, TVL, lockDate, etc.) → real API |
| `MOCK_APY` | Current / 7d / 30d APY → real API or computed |
| `MOCK_TVL` | Total value locked → on-chain read |
| `MOCK_USDC_BALANCE` | User's USDC balance → wallet adapter |
| `MOCK_VTOKEN_BALANCE` | User's vToken holdings → on-chain read |
| `MOCK_INSTANT_REDEMPTION_CAPACITY` | Available instant-redeem pool → contract read |
| `MOCK_POSITION` | User's deposit position (value, vTokens, PnL) → on-chain read |
| `MOCK_TRANSACTIONS` | Vault activity feed → indexer / API |
| `MOCK_PORTFOLIO_TRANSACTIONS` | User transaction history → indexer / API |
| `MOCK_LEADERBOARD` | Leaderboard entries → API |
| `MOCK_DOCUMENTS` | Vault document list → CMS / API |
| `MOCK_CHART_DATA` | Vault performance time series → API |
| `MOCK_PORTFOLIO_CHART` | User portfolio time series → API |
| `MOCK_PORTFOLIO` | Portfolio metric aggregates → API |
| `MOCK_PENDING_ACTIVITY` | In-flight transactions → wallet/indexer |
| `MOCK_CYCLES` | Past epochs for the Performance tab → API |
| `WALLETS` | Detected wallet list → wallet-adapter `useWallets()` |
| `SECURITY_PARTNERS` / `VAULT_DETAILS` | Static marketing content → CMS |

Strategy: replace each `export const X = {...}` with a hook
(`useVault()`, `usePosition()`) that returns the same shape. Consumers
should not need to change.

### Async functions (replace with network calls)

| Export | Replace with |
|---|---|
| `submitDeposit(amount)` | Real on-chain deposit via wallet adapter + program call. **Must** accept and forward an `idempotencyKey` (CONVENTIONS.md fintech rule #3). |
| `submitRedemption(amount, method)` | Real on-chain redemption call. Same idempotency requirement. |
| `connectWallet(walletName)` | Real wallet-adapter `connect()`. |
| `validateInviteCode(code)` | Real invite validation against the auth API. |
| `checkKycStatus()` | Real KYC provider status check. |
| `estimateRedemptionFees(amount, method)` | Real fee estimator (RPC simulation or fee oracle). |

Each async mock honours a deterministic scenario module
(`src/lib/scenarios.ts`, set per-story in `beforeEach`) — this exists so
stories can force success / failure / pending paths during the prototype
phase. The scenario layer can be removed once real backends return real
states, or kept and rerouted to a staging environment.

### Resource routes in `app/routes/api.*.ts`

The API routes (`/api/auth/*`, `/api/kyc/*`, `/api/session`) exist as
**thin React Router resource routes** that read/write signed session
cookies via [`app/lib/cookie-headers.ts`](app/lib/cookie-headers.ts).
GETs are `loader` exports, POSTs are `action` exports. They delegate
to the mock validators above. When backends are real, replace the
mock-call body in each handler with the real provider call.

---

## Money formatting — single source of truth

`src/lib/format.ts` exports the only sanctioned helpers for displaying
numbers. **CONVENTIONS.md fintech rule #1** requires asymmetric rounding
(DOWN for balances, UP for fees) and 2-decimal precision for USDC. All
component code routes through these helpers.

| Helper | Use for |
|---|---|
| `formatUsdcBalance(v)` | `$1,234.56` — what the user HAS. Rounds DOWN. |
| `formatUsdcOwed(v)` | `$1,234.57` — what the user PAYS. Rounds UP. |
| `formatUsdcAmount(v)` | `1,234.56` (no `$`) — inline in `${x} USDC`. Rounds DOWN. |
| `formatUsdcOwedAmount(v)` | `1,234.57` (no `$`) — inline in fee labels. Rounds UP. |
| `formatNumber(v, decimals)` | Generic — vToken counts, etc. |
| `formatVTokenPrice(v)` | `1.079` — 3-decimal vToken price. |
| `formatUsdCompact(v)` | `$13.6M` — TVL **only**, never user balances. |
| `formatPercent(v, opts)` | `+14.50%`. |
| `floorUsdc(v)` | Returns rounded number for input `value` props. |

Drift detection: any future use of `.toFixed()` or `.toLocaleString()`
on a money value that bypasses these helpers should fail code review.
Search before merge:

```bash
grep -rn "toFixed\|toLocaleString" src/ \
  --include="*.tsx" --include="*.ts" \
  | grep -v ".stories." | grep -v "src/lib/format.ts"
```

Expected hits today: input field `.toFixed(2)` after `floorUsdc(...)`,
CSV exports, and `Date.toLocaleString` calls. Anything else is a violation.

---

## Component registry

Shared components live in **`src/components/ui/`** and are re-exported
from `src/components/ui/index.ts`. Before adding a new `<button>`,
`<input>`, modal, or table primitive, check the registry — the rule is
*compose, don't fork*.

| Component | Purpose |
|---|---|
| `SplitButton` | All primary CTAs. Three variants: `split` (label + orange icon), `solid` (dark text-only), `outlined` (white border). |
| `StatusBanner` | Error / success / pending / info messages. |
| `MetricCard` | APY / TVL / vToken price tiles. |
| `Card` | All card containers. |
| `Tabs` | All tab navigation (Radix-backed). |
| `InputField` (alias of `TokenInput`) | USDC amount inputs with idle / valid / invalid states. |
| `TokenInput` | Token-specific amount input with balance + Max button. |
| `PriorityToggle` | Tx priority Normal/High toggle (wraps `TogglePills`). |
| `EstimateBox` | "You'll receive (est.)" key/value preview. |
| `TogglePills` | Generic 2+ option pill toggle. |
| `QuickDetailChip` | Small info badges. |
| `Spinner`, `StripeBar`, `Pagination`, `SearchInput`, `DropdownButton`, `Chart`, `TableShell`, `FooterBar` | As named. |

---

## Critical safety mechanisms (do NOT regress)

These are the load-bearing pieces. The smoke tests in
[`useDepositFlow.test.ts`](src/components/vault/transaction-flow/useDepositFlow.test.ts)
and [`useRedemptionFlow.test.ts`](src/components/vault/transaction-flow/useRedemptionFlow.test.ts)
are the first line of defence — keep them green.

1. **Double-submit guard** (`inFlightRef` in
   [`useDepositFlow.ts`](src/components/vault/transaction-flow/useDepositFlow.ts)
   and
   [`useRedemptionFlow.ts`](src/components/vault/transaction-flow/useRedemptionFlow.ts)).
   Without this, a fast double-click on Confirm can fire two real
   transactions. State alone is not safe — the closure captures stale
   values across renders, hence the ref. CONVENTIONS rule #2.

2. **Idempotency keys** (`idempotencyKeyRef` in the same hooks plus
   `acceptTermsKeyRef` / `startKycKeyRef` in
   [`EntryGate.tsx`](src/components/vault/EntryGate.tsx)). Generated
   once on first submit, reused on retry, cleared on success. Backend
   dedup-on-key is the remaining work. CONVENTIONS rule #3.

3. **Money rounding direction**. Balances round DOWN, fees round UP.
   Ignoring this loses real money for the protocol or the user.

4. **Error boundary** — the `ErrorBoundary` export in
   [`app/root.tsx`](app/root.tsx) covers route errors and 404s
   (the splat route at [`app/routes/$.tsx`](app/routes/$.tsx)
   throws a `Response` with `status: 404`). Non-404 errors are
   forwarded to Sentry via `Sentry.captureException` (no-op when
   `PUBLIC_SENTRY_DSN` is unset). Never expose stack traces to the UI.

---

## Verification gates

All four must pass before any PR merges. They run in CI (or should):

```bash
npm run typecheck    # TypeScript strict; zero errors
npm run lint          # ESLint; zero warnings
npm run test          # Vitest; all tests pass
npm run build         # React Router prod build (client + server bundle); clean
```

Also expected to return zero hits:

```bash
# No hardcoded hex colors outside theme.ts / tailwind.config.ts
grep -rn "#[0-9A-Fa-f]\{6\}" src/components/ app/ \
  --include="*.tsx" | grep -v ".stories." | grep -v "theme.ts"

# No real wallet libraries (the UI is mock-only at the protocol level)
node -e "const p=require('./package.json'); \
  const banned=['ethers','viem','wagmi','web3','@rainbow-me/rainbowkit','@walletconnect/client','@web3-react/core']; \
  console.log(banned.filter(b=>p.dependencies?.[b]||p.devDependencies?.[b]))"
```

---

## Pre-merge checklist

Before any PR involving the deposit / redemption / wallet-connect flows
ships to production:

- [ ] `npm run typecheck && npm run lint && npm run test && npm run build` all pass
- [ ] The hex-color grep above returns zero
- [ ] **Manual smoke test of the deposit flow**: open `/vault`, enter an
      amount, click Review → Confirm Deposit. **Double-click Confirm fast
      and verify only one network call fires** (DevTools Network tab).
- [ ] **Manual smoke test of the redemption flow** end-to-end (instant + scheduled paths)
- [ ] **Failure / retry path**: trigger a forced failure by setting the
      scenario in `src/lib/scenarios.ts`,
      hit Retry, verify the flow recovers
- [ ] `/security-review` run on the branch — every CRITICAL and HIGH
      finding addressed
- [ ] `/ultrareview` run on the branch — multi-agent independent review pass
<!-- Storybook config currently removed — restore + re-enable build check
     when @storybook/react-vite is wired back in. -->
- [ ] Mobile / responsive check at 375px, 768px, 1024px, 1440px
- [ ] Keyboard-only navigation through the deposit flow works
- [ ] Visual check of the four metric cards on `/portfolio` and the
      "Your Position" / "Your deposit" cards on `/vault` — confirm 2-decimal display

---

## Outstanding work (not done in this prototype)

These are deferred to integration. Each is referenced in `CONVENTIONS.md`'s
fintech rules but is not implementable until production decisions are made.

| Item | Blocks on |
|---|---|
| Backend dedup on `Idempotency-Key` (rule #3) | Backend deciding the dedup store + window. Client side is wired. |
| Sentry DSN + structured-event format (rule #5) | DSN provisioning + agreement on the `{ event, userId?, params, timestamp }` shape and PII scrubbing list |
| `dangerouslySetInnerHTML` audit (rule #9) | Currently zero usages — keep it that way |
| Content Security Policy headers | Decision on which 3rd parties (KYC iframe, analytics) to whitelist |
| Real wallet adapter | Choice of Phantom / Solflare / Privy / WalletConnect (all four are designed for via the mock `connectWallet` shape) |
| Real KYC provider | Choice of Persona / Sumsub / Onfido / etc. |
| Storybook restoration | Re-add `.storybook/` config using `@storybook/react-vite` and a `MemoryRouter` decorator; swap the 2 lingering `next/image` imports in transaction-flow `*.stories.tsx` files at that point. Then choose Chromatic / Vercel Storybook for hosting. |
| Test coverage beyond smoke tests | Component tests for every CVA variant — see rule #8. Currently the deposit and redemption double-submit guards are tested. |
| `npm audit` review | A few moderate-severity warnings reported at install — most likely dev-deps. Worth a 10-min triage before production. |

---

## File map (where to look first)

| What | Where |
|---|---|
| Rules and conventions (read first) | [CONVENTIONS.md](CONVENTIONS.md) |
| All mocks (one file, every TODO) | [src/lib/mock-data.ts](src/lib/mock-data.ts) |
| Money formatting | [src/lib/format.ts](src/lib/format.ts) |
| Theme tokens (Tailwind) | [tailwind.config.ts](tailwind.config.ts) |
| Theme tokens (raw strings for SVG/Recharts) | [src/lib/theme.ts](src/lib/theme.ts) |
| Component registry | [src/components/ui/index.ts](src/components/ui/index.ts) |
| Deposit flow state machine | [src/components/vault/transaction-flow/useDepositFlow.ts](src/components/vault/transaction-flow/useDepositFlow.ts) |
| Redemption flow state machine | [src/components/vault/transaction-flow/useRedemptionFlow.ts](src/components/vault/transaction-flow/useRedemptionFlow.ts) |
| Error boundary + 404 | [app/root.tsx](app/root.tsx), [app/routes/$.tsx](app/routes/$.tsx) |
| Smoke tests | [src/components/vault/transaction-flow/useDepositFlow.test.ts](src/components/vault/transaction-flow/useDepositFlow.test.ts), [src/components/vault/transaction-flow/useRedemptionFlow.test.ts](src/components/vault/transaction-flow/useRedemptionFlow.test.ts) |
| Session / cookie logic | [src/lib/session.ts](src/lib/session.ts), [src/lib/session-cookies.ts](src/lib/session-cookies.ts), [app/lib/cookie-headers.ts](app/lib/cookie-headers.ts) |
| Routes table | [app/routes.ts](app/routes.ts) |

---

## Questions for the lead

If reviewing this codebase, the conversations worth having (in priority order):

1. **Idempotency:** does the backend de-duplicate by the client-supplied
   `Idempotency-Key` header? Client side is already sending one.
2. **Sentry:** which DSN, which environments, what's the PII scrubbing policy?
3. **Wallet adapter choice** — gates the integration plan.
4. **Test coverage target** before production — rule #8 says minimum
   coverage; what threshold do you want enforced in CI?
5. **CSP** — Content Security Policy needs a concrete allowlist (KYC iframe, analytics, RPC endpoints).
6. **Storybook hosting** — useful for the design team's review loop.
