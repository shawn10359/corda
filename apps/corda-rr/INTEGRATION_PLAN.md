# Integration Plan — corda-rr ⇄ corda-protocol-mvp

How this UI connects to the Corda Protocol backend (`../corda-protocol-mvp`).
Companion to `INTEGRATION.md` (the mock-replacement contract) and
`HANDOFF.md` (prototype→production bridge). Read those first.

The two repos are **not code-linked**. The only contract between them is
the vendored IDL + program IDs + PDA seeds in `src/lib/chain/`. If the
vault program changes seeds/layout, those files must change too.

---

## The model that reframes the mocks

The mock `submitDeposit(amount) → { txHash, vtokens }` implies a
synchronous deposit that mints vTokens immediately. **It does not work
that way on-chain.** The real flow is a two-phase async
proposal/settlement:

1. **Investor** calls `create_investment_proposal` (or
   `create_large_investment_proposal`) — locks USDC, creates a *pending*
   proposal. No vTokens yet.
2. **Curator/operator**, later (minutes–days), settles it
   (`settle_*` / batch snapshot) → vTokens minted.
3. The **indexer** is how the UI learns settlement happened
   (`DepositCreated` → `InvestmentSettled` events).

Redemption is symmetric (`create_redemption_proposal` → settled/matched).

Two hard requirements the mocks don't model:

- **Every proposal needs a compliance attestation.** The
  investor-gateway screens the wallet and returns an ed25519 attestation
  that goes in as a **pre-instruction + an `attestation` arg**. No
  attestation → the vault rejects the tx.
- **Writes are signed client-side** by the user's wallet (chosen
  adapter: **Privy**). Only the browser has the wallet.

Consequence for the contract: `submitDeposit` must return `vtokens` as
an **estimate**, with the real figure arriving via the indexer. The UI
already models `pending`/`processing` states, so the components absorb
this without redesign.

---

## Architecture (decided: hybrid)

```
                 corda-rr (React Router v7, SSR, Vercel)
  ┌─────────────────────────────────────────────────────────┐
  │ loaders (server)            client components             │
  │  • RPC account reads         • Privy wallet adapter        │
  │    vault state / price       • build Anchor ix (vault IDL) │
  │  • indexer REST reads        • fetch attestation (proxied) │
  │    activity / history        • wallet.signAndSend          │
  │  resource routes (proxy)                                   │
  │   /api/screening → gateway   (URL/CORS kept server-side)   │
  └───────────┬───────────────────────┬──────────────────────┘
              │                        │
       indexer :8180            Solana RPC (devnet/localnet)
       gateway :8280            vault / rbac / oracle programs
```

- **Reads in loaders** (server): RPC endpoint + pagination stay
  server-side. Verified: chain code is stripped from the client bundle
  by React Router's compiler (only referenced from `loader`), so
  `@solana/web3.js` ships in the **server** bundle only.
- **Writes client-side**: only the wallet can sign.
- **Gateway proxied** through resource routes so its URL/CORS aren't
  baked into the client.

---

## Mock → real source map

| Mock (`src/lib/mock-data.ts`) | Real source | Where |
|---|---|---|
| `VAULT.vtokenPrice / minDeposit / feePercent / status / isRedeemable` | Vault account | loader ✅ done |
| `VAULT.name / description / aboutText / docsUrl / lockDate` | CMS / static — **no on-chain source** | stays mock |
| `MOCK_TVL`, `MOCK_APY`, `MOCK_CHART_DATA`, `MOCK_CYCLES` | **No on-chain source** (vault keeps no AUM field) — needs protocol/indexer aggregation | stays mock |
| `MOCK_USDC_BALANCE` / `MOCK_VTOKEN_BALANCE` | SPL token account reads for connected wallet | loader/client |
| `MOCK_POSITION` | vault + token balance + price | loader |
| `MOCK_TRANSACTIONS` / `MOCK_PORTFOLIO_TRANSACTIONS` / `MOCK_PENDING_ACTIVITY` | indexer `/api/completed-activities`, `/api/activities`, `/ws/activities` | loader + WS |
| `connectWallet` | Privy | client |
| `submitDeposit` | gateway attestation → `create[_large]_investment_proposal` → sign/send | client |
| `submitRedemption` | gateway attestation → `create_redemption_proposal` → sign/send | client |
| `estimateFees` / `estimateRedemptionFees` | vault `entry_fee_bps` / `exit_fee_bps` (on-chain) | loader/client |
| `validateInviteCode` / `checkKycStatus` | investor-gateway screening (proxied) | resource route |
| `MOCK_LEADERBOARD`, `MOCK_DOCUMENTS`, `SECURITY_PARTNERS` | API/CMS — no protocol source | stays mock |

---

## Phased sequence

| Phase | Scope | Status |
|---|---|---|
| 1 | Foundation: deps, vendored IDL, program IDs, PDA helpers, read-only connection, env | ✅ done |
| 2 | Reads: vault state/price/fees/status via loader, mock fallback | ✅ done (vault route) |
| 2b | `useVault()` context fed by the loader; migrated `DepositSidebar`, `DepositFlowModal`, `RedemptionFlowModal` off the direct `VAULT` import. (USDC/vToken balance + per-user position deferred to Phase 4 — they need a connected wallet address.) | ✅ done |
| 3 | Indexer activity feed → `Transaction` shapes | ✅ done. Vault route (vault-wide) + portfolio route (per-investor, via connected Privy wallet → `api.portfolio-history` → indexer), both REST with mock fallback. Live WS push still deferred. |
| 4 | Privy wallet adapter behind the `useWallet()` contract | ✅ done — `PrivyWalletProvider` (Solana, SSR-gated, `PUBLIC_PRIVY_APP_ID` override with investor-backend `/v1/config` fallback; mock provider remains for local/dev without backend config). Per-investor portfolio history + write-path signing still to wire (Phase 5). |
| 5 | Write path: deposit + redemption — gateway attestation pre-ix + proposal ix | ⚠️ **code-complete, pending live verification** (no validator/gateway in this env). Gates green; on-chain execution unverified — see checklist below. |
| 6 | Rewire `_gated.tsx` + `api.kyc.*` to the gateway screening | |
| 7 | Settlement-aware UX (proposal→settled lifecycle), then HANDOFF pre-merge checklist | |

Each phase preserves the frozen mock function signatures, so components
don't change — the seam `HANDOFF.md` designed for.

---

## IDL alignment (canonical = corda-protocol-mvp `main`)

The vendored IDL was re-synced to the **live `corda-protocol-mvp`
build** (`target/idl/vault.json`) after `main` restructured the
program. Concretely, corda-rr now matches:

- Vault account is **1160 bytes**; offsets recomputed (min 40, fees
  240/242, paused 261/262, **new** `emergency_stop` 263, pubkeys
  312–440, `vtoken_price_feed` 600).
- **vToken price left the Vault struct** — it's an oracle
  `PriceFeed { price u64, decimals u8 }` account; `vault-reads.ts`
  reads it via the Vault's `vtoken_price_feed`. In the simulator
  setup that pubkey is unset (`111…111`), so price gracefully
  falls back to the mock (same pattern as TVL/APY).
- Instruction discriminators are **1-byte tags**, not 8-byte Anchor
  discriminators (`create_investment_proposal=[9]`,
  `create_redemption_proposal=[20]`); encoder + test updated.

Verified against the running `vault_id=42`: fees 200 bps, min 1
USDC, status Active, real mints decode correctly.

The local stack is deployed to a local Kubernetes cluster via the protocol
repo's `scripts/local-deploy.sh` (build + deploy + create vault + bind RBAC) —
see the protocol repo's `LOCALNET.md`.

## What's been built (Phase 1 + 2)

`src/lib/chain/`:

- `idl/vault.json` — vendored from the live `corda-protocol-mvp/target/idl/vault.json` (program `EMDZftqHQgUkj2WB5zGDsGdShWu2GKG8qkhq8AwwSGxa`). Source of truth for offsets + the write path.
- `program-ids.ts` — IDs from `Anchor.toml`, env-overridable (`VAULT_PROGRAM_ID`, `VAULT_ID`; `PUBLIC_VAULT_PROGRAM_ID` remains a browser-safe fallback for program id only).
- `pdas.ts` — `vault`, `investment_proposal`, `redemption_proposal`, `vault_whitelist_entry` PDA derivations (seeds mirror the on-chain program).
- `connection.ts` — server-only read-only `Connection` (`SOLANA_RPC_URL`, default devnet).
- `vault-reads.ts` — fixed-offset decoder for the `Vault` zero-copy
  account (offsets derived from the IDL `repr(C)` layout — no padding).
  Returns `null` on any failure; `applyChainStateToVault()` overlays
  chain fields onto the mock `VaultInfo`.

`app/routes/vault.tsx` — added a `loader` that overlays live chain state
onto `VAULT`; component reads `useLoaderData`. **When RPC is unset or
the vault is undeployed the page renders identically to before** (graceful
mock fallback), so local dev needs no validator.

Env: `.env.example` documents `SOLANA_RPC_URL`, `PUBLIC_SOLANA_RPC_URL`,
`VAULT_PROGRAM_ID`, `VAULT_ID`, `PUBLIC_VAULT_PROGRAM_ID`, `INDEXER_URL`.

Verification: `type-check`, `lint`, `test`, `build` all green; client
bundle confirmed free of `@solana/web3.js`.

---

## Phase 3 finding — indexer does not persist amounts

The UI's `Transaction` needs `amount` (USDC) + `vtokens`;
`PortfolioTransaction` needs `amount`. The indexer's `indexed_activity`
table (V1 migration) stores only: `signature, slot,
instruction_index, inner_index, activity_type, vault, investor,
commitment, is_stale, id` — **no amount/USDC/vToken columns**, and the
REST/WS `ApiActivityItem` mirrors that. So the activity feed can supply
type, time, status (`commitment`+`is_stale`), investor and `txHash`
(= signature) but **not the amounts the tables display**.

The data exists upstream — the vault events already carry it
(`DepositCreated.stablecoin_amount`, `InvestmentSettled.vtokens_minted`,
`RedemptionSettled.stablecoin_paid`, …); the decoder just doesn't persist it.

Options:
1. **Protocol-side (recommended):** extend the indexer
   decoder + `indexed_activity` schema + `ApiActivityItem` to persist
   and expose the per-event amounts. Small, localized change; then
   Phase 3 is a clean swap.
2. **UI-side partial now:** wire type/time/status/txHash from the
   indexer and leave amount columns blank/"—" until option 1 lands.
3. **UI-side decode (not recommended):** fetch each signature's tx and
   parse the emitted event via the IDL — heavy RPC, fragile.

Recommend option 1; option 2 is an acceptable interim if the feed is
needed before the protocol change ships.

**Update — option 1 implemented.** Branch `prot-indexer-activity-amounts`
in `corda-protocol-mvp`: a generic IDL-driven Anchor event decoder
(`VaultEventCatalog`) parses `Program data:` log lines, normalizes
`stablecoinAmount`/`vtokenAmount` (atomic), associates them to instruction
records by activity type, persists them via Flyway `V2`, and exposes
them on `ApiActivityItem` (`stablecoinAmount`, `vtokenAmount`, nullable Long).
jOOQ regen + targeted unit tests green. Phase 3 can now map the indexer
feed straight onto `Transaction.amount`/`vtokens` (÷1e6).

## Phase 5 — what was built + live-verification gate

Client write path, behind the **frozen** `submitDeposit` /
`submitRedemption` signatures (dynamically imported, so
`@solana/web3.js` stays out of the entry bundle). The guarded flow
hooks (`useDepositFlow`/`useRedemptionFlow` double-submit +
idempotency) are byte-for-byte unchanged — the new path is reached
via a module-level wallet bridge, not by editing the hooks.

- `src/lib/chain/vault-instructions.ts` — pure IDL-driven Borsh
  encoders for `create_large_investment_proposal` /
  `create_redemption_proposal` (+ unit tests on the byte layout).
- `vault-writes.ts` — fetches accounts + attestation, builds
  `[ed25519 preIx, proposalIx]`, V0 tx, signs/sends via Privy.
- `wallet-bridge.ts` — Privy registers the active signer here.
- `api.vault-accounts` (server reads vault pubkeys) +
  `api.attestation.$action` (server proxy to the investor-gateway,
  forwards `Idempotency-Key`, injects programId/vault server-side).
- Returns `null` when unconfigured → mock; **throws** on a
  configured failure → the flow's failed state.

**Behavioural change (intended):** returned `vtokens`/`usdc` are
ESTIMATES — a deposit creates a *pending proposal*; the settled
figure arrives via the indexer (the async two-phase model).

### Cannot be verified in this environment — required before merge

No validator/gateway/funded wallet here, so the on-chain path is
unexecuted. Before this ships (HANDOFF pre-merge checklist):

- [ ] Live devnet/localnet: connect a Privy Solana wallet, run a
      real deposit end-to-end; confirm the proposal account is
      created and the indexer shows `DepositCreated`.
- [ ] Real redemption end-to-end (instant + standard).
- [ ] **Double-click Confirm fast → exactly one tx** (the
      `inFlightRef` guard, with the real async path).
- [ ] Forced failure (gateway denies / user rejects in wallet) →
      flow shows failed, Retry recovers, **no double charge**.
- [ ] Confirm the ed25519 pre-instruction is accepted at index 0
      by the deployed program (attestation message/nonce format).
- [ ] Validate `proposalId` strategy under contention (the bounded
      PDA probe) — confirm with the protocol team it's acceptable
      or replace with an on-chain counter.
- [ ] `/security-review` + `/ultrareview` on the branch.

## New-indexer migration (branch `indexer-events-processing`)

`corda-protocol-mvp` has a re-architected indexer that splits ingestion
(raw activity rows from two RPC streams: vault program + SPL Token
program) from a derive layer of 8 event post-processors writing typed
projections. The old `/api/activities` + `/api/completed-activities`
endpoints are gone; new domain-specific endpoints + a Kotlin-served
`/demo` HTML viewer replace them.

corda-rr is staged for this on branch
`integrate-indexer-events-processing` (uncommitted). Changes:

- **`src/lib/indexer/activity.ts`** rewritten to call
  `GET /api/deposits` + `GET /api/redemptions` and map `DepositEventDto`
  / `RedemptionEventDto` (snake_case, atomic `*_raw` units, `settled`
  flag) into the UI's `Transaction` / `PortfolioTransaction` shapes.
  Exported function signatures unchanged so loaders + routes don't move.
- **`scripts/vault-pubkey.mjs`** — small helper that reads one of
  Vault's pubkey fields from the running chain (`vtoken_mint` etc.).
- **Local orchestration** — the protocol repo's Kubernetes-based `scripts/local-deploy.sh`
  (see `LOCALNET.md`). The indexer's `InvestorUsdcExposureProjector` is
  gated on a single vToken mint by design — see open question below.

### Known gaps to take to the protocol team

These do **not** block local dev — the gaps either degrade gracefully
or have client-side workarounds — but the protocol team should weigh in:

1. **No `signature` field in `DepositEventDto` / `RedemptionEventDto`.**
   Only `created_activity_id` / `settled_activity_id` (FKs into
   `indexed_activity`). corda-rr uses the activity id as `txHash` for
   now, which isn't a Solana Explorer-usable signature. *Ask:* include the
   on-chain signature in the DTO (or expose an `indexed_activity` row
   lookup).
2. **`/api/deposits` and `/api/redemptions` have no `investor` query
   param.** Per-investor portfolio history therefore fetches a capped
   page (200) and filters client-side. Acceptable for the dev stack;
   misses older history at scale. *Ask:* add `?investor=<pubkey>`.
3. **`run-indexer-localnet.sh --full` mode is broken** — it bails out
   because `services/indexer/ui/` was deleted, and the health-poll
   targets the renamed `/healthz`. `--backend-only` works. *Ask:* a
   cleanup pass.
4. **Multi-vToken exposure projection** — the
   `InvestorUsdcExposureProjector` is single-mint by design. If the
   product wants per-investor exposure across multiple vault
   deployments simultaneously, that's a modelling question.

## Open questions for the protocol team

1. **TVL / APY source.** Vault keeps no AUM field. Is there (or will
   there be) an indexer/backend endpoint? Until then these stay mock.
1b. **Indexer amounts.** Will the indexer persist + expose per-event
   USDC/vToken amounts (option 1 above)? Blocks a faithful Phase 3.
2. **Idempotency** (carried over from HANDOFF): does the gateway/vault
   dedupe by the client `Idempotency-Key`? Client already sends one.
3. **Attestation request shape** — confirm the gateway request/response
   contract (`investor`, `programId`, `vault`, `amountAtomic`,
   `requestId`) and the ed25519 pre-instruction format before Phase 5.
4. **`vault_id`** — supply the deployed vault id through server runtime
   `VAULT_ID`; production must not rely on a build-time or code default.
5. **Settlement latency UX** — expected proposal→settled time to drive
   the pending-state copy.
