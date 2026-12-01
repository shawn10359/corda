# Project Conventions

Project-specific decisions for the Corda Protocol investor UI that aren't
visible from reading the code. For setup and scripts see
[README.md](README.md). For mock-replacement see
[INTEGRATION.md](INTEGRATION.md). For the integration walkthrough see
[HANDOFF.md](HANDOFF.md).

## Stack

React Router v7 (framework mode, Vite, deployed on Vercel via
`@vercel/react-router`) · TypeScript strict · Tailwind · Radix UI ·
shadcn/ui pattern (CVA + `cn()`) · Vitest. (Storybook config currently
removed; `*.stories.tsx` files are kept on disk for when it's restored
with `@storybook/react-vite`.) The reference component is
[`SplitButton.tsx`](src/components/ui/SplitButton.tsx) — match its shape
(typed props interface, CVA variants, `cn()` for conditionals,
`tags: ["autodocs"]` story).

## Source of truth for styling

[`tailwind.config.ts`](tailwind.config.ts) is the only source of styling
tokens. If a value isn't there, add it before using it in a component.
For non-className contexts (SVG, Recharts), import from
[`src/lib/theme.ts`](src/lib/theme.ts) (`THEME_COLORS`) — keep these two
files in lockstep.

No hardcoded hex values in components. The check below must return zero:

```bash
grep -rn "#[0-9A-Fa-f]\{6\}" src/components/ app/ --include="*.tsx" \
  | grep -v ".stories." | grep -v "theme.ts"
```

Money formatting goes through helpers in
[`src/lib/format.ts`](src/lib/format.ts), never bare `.toFixed()` or
`.toLocaleString()`. The grep below should only return CSV exports,
input `value=` props, and `Date.toLocaleString` calls:

```bash
grep -rn "toFixed\|toLocaleString" src/ --include="*.tsx" --include="*.ts" \
  | grep -v ".stories." | grep -v "src/lib/format.ts"
```

## Terms consent and decline

The Terms & Conditions / Privacy Notice step lives in
[`EntryGate.tsx`](src/components/vault/EntryGate.tsx), after email login.
Acceptance is written to the Privy user's `customMetadata`
([`agreements.ts`](src/lib/agreements.ts)), so it holds across devices and
a version bump asks again.

- **Declining writes nothing** — no request, no metadata. The gate shows
  [`TermsDeclinedCard`](src/components/legal/TermsDeclinedCard.tsx), and
  the next sign-in shows the terms again.
- "Back to Corda.xyz" calls
  [`signOutAndLeave`](src/lib/sign-out.ts): Privy sign-out, then
  [`clearBrowserSessionState`](src/lib/browser-session.ts), then a
  document navigation to `siteHomeUrl()`
  ([`legal-config.ts`](src/lib/legal-config.ts)). Each step is
  best-effort, so a failure never strands the investor.
- A new per-investor `localStorage` key must be added to
  `browser-session.ts`, or it survives into the next investor's session.
  UI preferences such as the theme stay out of that list.
- `SITE_URL` is in `RUNTIME_ENV_KEYS` because the decline screen reads it
  in the browser. The chart derives it from the environment's own ingress
  host, so in a cluster "home" is the app's sign-in screen.

## Fintech rules — non-negotiable

This is a real-money frontend. These rules encode decisions that are
invisible from reading code; a generic frontend engineer will not infer
them. A double-deposit, a stale balance display, or a leaked secret in a
client bundle is a customer-impact incident.

1. **Monetary precision.** USDC has 2 decimals. Format every user-facing
   number through [`src/lib/format.ts`](src/lib/format.ts).
   - **Balances** (what the user has): round **DOWN**
     (`Math.floor(balance * 100) / 100`). Rounding up shows users
     money they don't have.
   - **Owed amounts / fees** (what the user pays): round **UP** to the
     next cent. Better to over-quote than under-quote.

2. **Form double-submit lock.** Whenever a transaction is in flight
   (deposit, redemption, wallet-connect, KYC submission), inputs and
   submit buttons must be `disabled`. Use a `useRef` in-flight guard
   inside the handler — state alone is unsafe because the closure
   captures stale values across renders. Canonical pattern:
   [`useDepositFlow.ts`](src/components/vault/transaction-flow/useDepositFlow.ts) (`inFlightRef`). The smoke test in
   [`useDepositFlow.test.ts`](src/components/vault/transaction-flow/useDepositFlow.test.ts) protects this guard — keep it green.

3. **Idempotency keys.** Every state-changing request must include a
   client-generated UUID `idempotencyKey`, generated once on first
   submit and reused on retry. Required even if the backend handles
   it — defence in depth. The client-side wiring is in place
   ([`useDepositFlow.ts`](src/components/vault/transaction-flow/useDepositFlow.ts),
   [`useRedemptionFlow.ts`](src/components/vault/transaction-flow/useRedemptionFlow.ts),
   [`EntryGate.tsx`](src/components/vault/EntryGate.tsx)); backend
   dedup-on-key is the outstanding work.

4. **Error boundaries.** Render errors are caught by the
   `ErrorBoundary` export in [`app/root.tsx`](app/root.tsx), which also
   handles 404s (via [`app/routes/$.tsx`](app/routes/$.tsx) throwing a
   `Response` with `status: 404`). User-facing message is generic
   ("Something went wrong"). Stack traces never reach the UI.
   Non-404 errors are forwarded to Sentry via `Sentry.captureException`
   (no-op when `PUBLIC_SENTRY_DSN` is unset); a `console.error` is
   retained in non-prod for local debugging.

5. **Logging policy.** Logs are structured JSON
   (`{ event, userId?, params, timestamp }`).
   - **Allowed:** user actions, API durations, error names.
   - **Forbidden:** private keys, mnemonics, full wallet addresses
     linked to PII, API keys, raw tx payloads, ToS/KYC document
     content, anything resembling a session token.
   - Route through Sentry. Never `console.log` in production code.

6. **`PUBLIC_*` env-var policy.** Vars matching this prefix are exposed
   to the client bundle via Vite's `envPrefix` in
   [`vite.config.ts`](vite.config.ts) — assume every value reaches the
   browser.
   - **Read in client / shared code:** `import.meta.env.PUBLIC_X`. Never
     `process.env.PUBLIC_X` — `process` is undefined in browsers and a
     bare reference will crash hydration. Vite inlines `import.meta.env`
     at build time so the runtime never sees a `process` global.
   - **Read in loader / action / server-only code:** `process.env.X` is
     fine (Node runtime). Use this for unprefixed secrets like
     `SESSION_SECRET`.
   - **Runtime-varying values** (RPC endpoint, program IDs, vault id,
     Sentry DSN): read via `runtimeEnv()`
     ([`src/lib/runtime-env.ts`](src/lib/runtime-env.ts)), which prefers
     `window.ENV` (injected per request by the root loader) over the
     build-time `import.meta.env` value. This keeps one image portable
     across environments instead of baking a value in. The image takes
     no `PUBLIC_*` build args.
   - **Allowed under `PUBLIC_*`:** CDN URLs, public
     analytics IDs, Sentry DSNs (DSNs are public by design).
   - **Forbidden under `PUBLIC_*`:** API keys, signing secrets, private
     contract addresses, any flag gating a real-money flow.

7. **Empty / loading / error states are mandatory.** Every list, table,
   and async surface must render three distinct states. No blank
   screens. No spinner-only screens. No undefined-prop crashes — use
   `??` fallbacks at render boundaries.

8. **Test coverage minimum.** Storybook stories aren't tests. Component
   tests via `@testing-library/react` + Vitest covering: every CVA
   variant, every conditional prop, ARIA attributes, keyboard nav.
   Deposit and redemption flows must have happy-path + double-click +
   retry-after-failure tests before production.

9. **`dangerouslySetInnerHTML` is forbidden** without explicit security
   review and a comment explaining why no alternative works. Currently
   zero usages — keep it that way.

10. **Compose, don't fork.** Before creating a new `<button>` /
    `<input>` / `<modal>` inline, check
    [`src/components/ui/index.ts`](src/components/ui/index.ts). If a
    registry component nearly fits, extend it via a CVA variant.
    Forking inline reimplementations is how rules 1, 2, and 8 above
    end up violated by accident.

## Component registry

Shared primitives in [`src/components/ui/`](src/components/ui/). Reach
for these before writing inline:

| Component | Use for |
|---|---|
| `SplitButton` | All primary CTAs. Variants: `split` (label + orange icon), `solid` (dark text-only), `outlined` (white border). |
| `StatusBanner` | Error / success / pending / info messages. |
| `MetricCard` | APY / TVL / vToken price tiles. |
| `Card` | All card containers. |
| `Tabs` | All tab navigation (Radix-backed). |
| `InputField` (alias of `TokenInput`) | USDC amount inputs with idle / valid / invalid states. |
| `PriorityToggle` | Tx priority Normal/High toggle. |
| `EstimateBox` | "You'll receive (est.)" key/value preview. |
| `TogglePills` | Generic 2+ option pill toggle. |
| `QuickDetailChip` | Small info badges. |
| `Spinner`, `StripeBar`, `Pagination`, `SearchInput`, `DropdownButton`, `Chart`, `TableShell`, `FooterBar` | As named. |

### Buttons in particular

- `SplitButton` (split variant): primary CTAs with arrow/icon (Confirm Deposit, Enter Vault, Connect Wallet, Try Again)
- `SplitButton variant="solid"`: solid dark, secondary actions (Close, Confirm Done)
- `SplitButton variant="outlined"`: tertiary actions (Cancel, Decline)
- Never create a custom `Button` component — extend `SplitButton`'s CVA variants instead.

## Font conventions

- `font-sans` (Delight) — all UI text
- `font-mono` (JetBrains Mono) — only wallet addresses, tx hashes, technical data
- Inter is not used

## Verification gates

All four must pass before any PR merges:

```bash
npm run typecheck
npm run lint
npm run test
npm run build
```

The hex-color and money-formatting greps above must also return zero
material hits.
