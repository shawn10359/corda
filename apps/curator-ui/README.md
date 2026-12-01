# Corda Curator

React Router v7 Data Mode app for the Corda dApp rollout. This UI pass focuses on the Figma investor/curator flows with client-side loader/action stubs for Privy, Sumsub, the investor gateway, indexer, and vault operations.

## Run

Generate the program IDLs from the repository root first
(`scripts/build-idls.sh --oracle-mode local`). The UI reads
`target/idl/{vault,rbac,oracle_wrapper}.json` and `target/types/*.ts` from that build.
Regenerate them after changing program instructions or account layouts; do not
copy contract definitions into the frontend. CI and the local image script already
build the programs before the UI.

```bash
cd apps/curator-ui
npm install
npm run dev
```

Run the app-specific Rust BFF from the repo root:

```bash
npm run local-curator-backend
```

For the contract demo, run the BFF and UI together, then open `/curator`. The UI
proxies `/api/curator/*` to the Rust BFF on port `8281` in Vite dev mode and
falls back to local simulation state if the BFF is not running.

```bash
# terminal 1, repo root
npm run local-curator-backend

# terminal 2
cd apps/curator-ui
npm run dev
```

Set `CURATOR_SOLANA_RPC_URL`, `CURATOR_VAULT_PROGRAM_ID`,
`CURATOR_RBAC_PROGRAM_ID`, `CURATOR_ORACLE_WRAPPER_PROGRAM_ID`, and
`CURATOR_VAULT_ID` for `npm run local-curator-backend`. They are read by
`scripts/run-curator-backend-localnet.sh`, which renders them into the config
file it hands the BFF — the backend itself reads that file, not these names.
`CURATOR_SOLANA_RPC_URL` covers both endpoints on localnet, where the validator
is the one the backend calls and the one the browser signs against; a deployment
keeps those apart (see [backend/README.md](backend/README.md)). The backend
derives the vault PDA and the UI reads those public deployment values from
`GET /api/curator/config`; equivalent `VITE_*` values are only local/offline
fallbacks. Set `CURATOR_VAULT_ADDRESS`
only when directly targeting a known vault account. Vault, Vault Operations,
and SPC can prepare operation checks. Embedded transaction panels use generated
program IDLs for account/input previews; real transactions are prepared
by the Rust BFF and returned to the browser for wallet review/signing.

For the demo flow where the RBAC-granted curator wallet is not available in Privy,
the BFF signs and submits curator transactions itself. It holds two keys, matching
the two addresses a local deployment grants to:

```bash
CURATOR_WALLET_KEYPAIR_PATH=deployment/test-principals/curator.json
CURATOR_VTOKEN_WHITELIST_KEYPAIR_PATH=.keys/vtoken-whitelist-signer.json
```

The first is the default behind every curator instruction and is the checked-in
wallet `helm/protocol-init/values-local.yaml` names as its custody signer, so it is
what the grants actually sit on; the script defaults to it. The second signs the two
vToken whitelist instructions, which are granted to their own key — take a copy from
the `vtoken-whitelist-signer` Secret in the namespace the stack runs in rather than
generating one, since a replacement would have to be granted those permissions first
and the old private key cannot be recovered from its public address.

The transaction panel uses Privy whenever a Privy app is configured; the server-held
keys are a fallback only for environments without one.

## App Shape

- React + TypeScript + Vite.
- React Router v7 Data Mode with `createBrowserRouter`, route loaders, and route actions.
- Tailwind v4 with shadcn-style local primitives in `src/components/ui`.
- Reusable TanStack-backed `AdminTable` for admin queues, order history, compliance review, and integration readiness.
- Privy React SDK boundary for email login, Solana wallet linking, and signed access proofs.

### Working on curator transactions

Follow a transaction through these modules:

1. `src/chain/contracts/operationReview.ts` builds the inputs shown for review;
   `catalog.ts` supplies UI labels and approval policies.
2. `src/chain/rbacState.ts` reads the vault binding and the selected permission.
3. `src/chain/transactionRequests.ts` maps supported actions to backend endpoints
   and request bodies. It contains the backend API mapping, not instruction bytes.
4. `src/chain/transactionClient.ts` checks the signer and requests a prepared transaction.
5. `src/chain/transactionReview.ts` describes the returned transaction before signing.

`contracts/schema.ts` loads generated Vault, RBAC, and oracle schemas.
`contracts/accounts.ts` uses Anchor to decode their accounts, including the explicit
padding in zero-copy layouts. Program IDs come from `contracts/runtime.ts` at
runtime, not from the IDLs. `vaultState.ts`, `proposals.ts`, and `indexer.ts` own
current configuration, proposal reconciliation, and indexed history respectively.
Operation reviews are input previews; they do not execute a Solana simulation.

The settlement UI has three boundaries:

- `src/curator/components/SpcSettlementScreen.tsx`: queue filtering, selection,
  pagination, and reopening a batch after its transfer.
- `src/curator/components/settlement/BatchSettlementWorkflow.tsx`: batch creation,
  transfer handoff, per-investor mint inputs, and batch closure.
- `src/curator/components/settlement/settlementModel.ts`: proposal-to-row mapping,
  eligibility, and amount conversion. Keep transaction amounts in atomic units;
  formatted numbers are for display.

Subscription cycles close on weekdays at **1:00 PM America/New_York**, or
**11:00 AM** on early market-close days, following daylight saving. A deployment
can close them every N minutes instead with curator-backend's
`config.testCutoffIntervalMinutes`. Requests submitted at or after a cutoff wait for
the next one. The schedule lives in `src/curator/components/settlement/navSchedule.ts`,
an exact copy of `apps/corda-rr/src/lib/navSchedule.ts`; edit both, as each app's
tests fail when they differ. Holidays are not modelled.
The SPC **Pending** view includes unbatched requests submitted from the
previous business-day cutoff up to the last completed one. The window is
longer than 24 hours over a weekend and shorter or longer next to an early
close, and consecutive windows never gap or overlap. **Pending (All)**
(`?tab=pending-all`) also shows older requests, requests waiting for cutoff,
requests with unknown submission times, and requests already assigned to a
batch. It is a read-only queue view; use Pending for batch selection.
**History** retains off-ramped and settled requests.

SPC and USDC off-ramp show the last cutoff, next window and countdown, and
waiting/ready status. Closed-cycle requests remain eligible at the backend
until processed, although SPC Pending limits batch selection to its current
window. The display updates at minute boundaries and when returning
to a backgrounded tab. Off-ramp eligibility
also requires a sealed snapshot and the existing transfer checks. These are UI
scheduling rules; they do not change program or backend transaction permissions.

`PrivyTransactionPanel.tsx` coordinates preparation, wallet signing, and Solana
confirmation. `TransactionStatus.tsx` and `TransactionPreviewPanel.tsx` render
feedback and decoded instructions. `transactionFeedback.ts` defines the stages,
outcome, and input identity used to preserve feedback across loader refreshes.
`src/chain/walletSignature.ts` validates full-transaction and signature-only
wallet responses against the requested message before submission. Empty responses
are failures, not evidence that quorum approved. `transactionSubmission.ts` guards pending
proposals across panel remounts and overlapping batch selections. The panel also
locks the prepared transaction's nonce account before calling the wallet: two
transactions cannot independently consume the same durable nonce. A multi-step
backend response is rejected before signing; each action requires its own click.

Reopened mint batches use `?batch=<snapshot-id>` and current proposal state.
Settled investors remain visible and cannot be minted again from that batch.
Minting every investor does not close the batch; the close action remains until
RPC account absence or an indexed closure confirms completion. `mintBatchDraft.ts`
saves unfinished amounts in session storage, scoped by RPC, vault, and snapshot.
Drafts never establish transaction success.

Keep price refresh **after signing and before submission**: custodial approval
can take hours. After a submission error, retain the transaction ID and report an
unknown outcome unless confirmation establishes failure. A subsequent UI refresh
error must not change an already-confirmed transaction's outcome.

Run the focused checks from this directory; they do not submit transactions:

```bash
npm test
npm run build
```

## Privy

The app runs without Privy credentials and shows the stubbed route actions. To enable the live Privy modal and wallet signing flow, set the public Privy values on the curator backend:

```bash
CURATOR_PRIVY_APP_ID=your-privy-app-id
CURATOR_PRIVY_CLIENT_ID=optional-app-client-id
```

The static UI reads those values from `GET /api/curator/config` at startup.
To force a known browser Privy app in the same way as the investor UI, bake
`PUBLIC_PRIVY_APP_ID` into the frontend image. `PUBLIC_*` values are exposed to
the browser, so do not put secrets behind that prefix.

```bash
PUBLIC_PRIVY_APP_ID=your-privy-app-id
PUBLIC_PRIVY_CLIENT_ID=optional-app-client-id
```

Legacy `VITE_PRIVY_APP_ID` and `VITE_PRIVY_CLIENT_ID` still work as local
fallbacks when the backend config is unavailable.

In the Privy dashboard, enable Email and Wallet login methods, allow the local dev origins, and keep Solana wallets enabled for the Curator access proof flow.

## Stubbed Backend Tracks

- Privy auth token verification and signed wallet proof exchange.
- Sumsub applicant token minting and webhook receiver.
- Product order API that joins gateway attestations, vault transactions, and indexer status.
- Curator aggregate API for queues, batches, NAV drafts, settlement, and role permissions.

## Backend

The Rust/Axum curator BFF lives in `backend/`. It handles curator session
verification, Privy metadata proxying, curator aggregate reads, and curator
operation forwarding. It also prepares curator Solana transactions for an
existing vault using the Anchor-generated Rust instruction/account types from
the program crates, program IDs, and vault targets from backend environment
variables. Shared BFF
utilities live in `../../packages/bff-core`.

The frontend calls the BFF prepare endpoints for supported real signing flows;
operations without BFF coverage stay blocked in the UI instead of falling back
to browser-built transactions.


## Contract Review

See `../../CURATOR_CONTRACT_REVIEW.md` for UI/contract mismatches found while
hooking the curator interface to the vault IDL.

## Troubleshooting wallet approvals

The transaction panel shows each action's approval and submission stages. One
off-ramp transaction can contain transfers for several subscriptions. The UI does
not receive DFNS's approval count. Detailed timestamps and signatures are available
under **Diagnostics**.
When reporting a stuck approval, include the operation, signer wallet, stage,
UTC timestamp, and transaction ID if one is shown. Browser console entries
prefixed with `[curator-transaction]` record each stage with those public values,
an attempt ID, the prepared nonce account, and the prepared transaction ID when
the backend has signed as fee payer, for correlating repeated attempts.

- **Awaiting DFNS approval:** the signing call has not returned. This does
  not prove that DFNS received the request. Check the wallet's WalletConnect
  session and pending requests in DFNS. The page has not submitted this step
  to Solana yet.
- **Updating prices:** signing returned; the page is refreshing prices
  before submission. This is not an on-chain confirmation.
- **Submitting / confirming:** the transaction ID links to Solana Explorer.
  The ID is retained even if the RPC response or confirmation is lost.
- **Confirmation unknown:** check the transaction and current vault state
  before starting another submission. An RPC error alone does not establish
  that the transaction failed on-chain.

**Transaction details** remains available during approval and after a failed
attempt, and decodes that attempt's prepared instructions and accounts.
`system::advance_nonce_account` is nonce handling, not a SOL transfer. Re-preparing
an action can change its expiry and backend signatures while retaining the same
nonce. Once that nonce is consumed, the other prepared transaction is stale.

Submission guards cover active calls within this page's JavaScript session.
They do not reconcile provider requests across full reloads, tabs, or operators.
Before retrying a signing error, check DFNS for a request that may still be pending.
For provider-side investigation, DFNS documents
[WalletConnect session management](https://docs.dfns.co/guides/walletconnect)
and an [Audit Logs API](https://docs.dfns.co/api-reference/auth/list-audit-logs).

## Deployment

The curator frontend has a static Docker image that serves a prebuilt SPA from an unprivileged
nginx runtime. Build the SPA first, after the programs, because it reads their generated schemas
from `target/`. The image carries no environment-specific config, so one image serves every
environment.

```bash
(cd apps/curator-ui && npm ci && npm run build)
docker build \
  -f apps/curator-ui/Dockerfile \
  --build-context dist=apps/curator-ui/dist \
  -t curator-ui \
  .
```

The deployed UI reads its config at runtime, not from build args:

- The **Privy app id** comes from the curator backend at `GET /api/curator/config`.
- **Chain target values** (program IDs, vault ID, RPC URL) also come from the backend
  config endpoint; set them on `curator-backend` Helm values, never on the UI image.
- The UI reaches the backend over a **same-origin relative path** — the deployment puts
  the UI at `/` and the backend at `/api` on one ingress host, so the browser needs no
  backend URL. `VITE_ENABLE_REACT_STRICT_MODE`, read by `npm run build`, is the only
  build-time input, a rendering toggle with no environment meaning.

### Pointing the UI at a non-same-origin backend

If the UI and backend cannot share one host, the browser needs the backend's absolute
URL. Do **not** reintroduce a build-time `VITE_CURATOR_BACKEND_URL` arg for this: baking
a URL pins the image to one environment. Because this is a static SPA (no server to
inject config), add a runtime step instead:

1. An nginx entrypoint writes `/usr/share/nginx/html/config.js` at container start from a
   `CURATOR_BACKEND_URL` environment variable, e.g. `window.ENV = { CURATOR_BACKEND_URL: "…" }`.
2. `index.html` loads `<script src="/config.js"></script>` before the app bundle, and an
   nginx `location = /config.js` marks it `no-store` (the `.js` cache rule would otherwise
   pin it for a year).
3. The backend-URL reader prefers `window.ENV.CURATOR_BACKEND_URL`, falling back to the
   `.env.local` value used by `npm run dev`.

The backend URL then comes from a deploy-time environment variable, keeping the image
portable.

The image listens on port `8080`, serves `/healthz`, and rewrites all app routes
to `index.html`.

Publishing this app image is not wired yet.

Building, running and configuring the curator backend are covered in
[backend/README.md](backend/README.md).
