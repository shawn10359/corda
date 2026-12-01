# ADR-001 — Rust investor backend (`apps/investor-backend`)

- **Status**: Accepted
- **Date**: 2026-06-02
- **Scope**: Investor BFF slice — vault reads, attestation signing, and unsigned transaction building.

## Context

The corda-rr React Router server already hosts the loaders and resource
routes the UI talks to. As that integration has matured (see
`corda-rr/INTEGRATION_PLAN.md`), two specific responsibilities have
accumulated TypeScript versions of code that *needs* to stay in lock-step
with the Rust on-chain program:

1. **Vault account decoding.** `corda-rr/src/lib/chain/vault-reads.ts`
   maintains a hand-edited offset table for every field of the
   `#[account(zero_copy)] Vault` struct (`compliance_authority` at
   account-offset 312, `stablecoin_mint` at 344, …). The Vault struct itself
   pins those offsets via the `pinned_offsets` test in
   `packages/vault-core/src/state/vault.rs`; the TS table is a copy of
   that pin maintained by humans. There is no mechanism, today, for the
   two to be checked against each other at PR time.
2. **Compliance attestation messages.** `corda-rr/src/lib/gateway-sim/
   sign-attestation.ts` hand-mirrors the borsh layout of
   `vault_core::attestation::ComplianceAttestationMessage` — the
   same struct the on-chain `verify_attestation` rebuilds and
   byte-compares to the signed payload. The TS file even includes a
   comment documenting the exact field order it is replicating.

Both pieces are correct today. The drift risk is asymmetric: changes on
the Rust side ship through `anchor build`/Jenkins; a missed TS update
manifests as silent, unrecoverable deposit rejections at the first
post-deploy transaction.

We also have a UI-shaped use of the indexer + RPC + investor gateway
that would benefit from one composition point — corda-rr currently
opens connections to all three in parallel from its server routes and
maintains its own response shapes.

## Decision

Introduce a Rust HTTP service at `apps/investor-backend` that:

- Lives in the existing Cargo workspace and depends on `vault-core`
  (with its `client` feature) and `oracle_wrapper` (with
  `no-entrypoint`) **as path dependencies**, the same way the on-chain
  programs do. A vault-core layout change is a compile error here, not
  a runtime drift.
- Speaks HTTP via `axum` (Tokio runtime, async RPC client). Versioned
  paths (`/v1/...`) — these are a *stable contract* with the corda-rr
  proxy routes and any future SDK consumer, not internal calls.
- Ships these first endpoints:
  - `GET /v1/healthz` — liveness only, never touches RPC.
  - `GET /v1/vault/{vault_id}` — decode `Vault` and the oracle
    `PriceFeed` it references; return a single typed DTO.
  - `POST /v1/attestation/{action}` — build a
    `ComplianceAttestationMessage`, borsh-serialise it via anchor's
    `AnchorSerialize`, sign with the configured ed25519 keypair.
  - `POST /v1/transactions/{deposit,redemption}/build` — build an
    unsigned investor proposal transaction with a deterministic proposal
    PDA derived from the caller's `Idempotency-Key`; the browser wallet
    signs as owner and submits/confirms through its public RPC endpoint.
- Mirrors corda-rr's existing response shapes byte-for-byte so the
  corda-rr resource routes can be converted into thin proxies in a
  follow-up PR (no UI changes required).
- Reuses the repo's existing CI conventions — workspace `cargo fmt`,
  parallel Jenkins stage per service (`Indexer`, `Investor Gateway`,
  now `investor-backend`), nextest for JUnit output.

## Consequences

Positive:

- The two TS layout-mirroring files become deletable in follow-up work.
  Until then, the investor-backend tests are the single byte-layout assertion
  that the protocol team's reviewers can grep for.
- The corda-rr root client chunk shrinks meaningfully once the
  write-path build moves behind the investor-backend unsigned-transaction
  endpoint; the UI keeps Privy/wallet signing plus public RPC submission.
- One place to enforce secrets handling, rate limiting, and audit
  logs for the attestation signer (see
  [`SECURITY.md`](SECURITY.md)) — corda-rr's local-signer path was
  always intended as a dev-only stand-in for the production gateway,
  and the investor-backend makes that boundary explicit.
- Compositions like "vault read + indexer activity in one round-trip"
  become easy follow-ups.

Negative:

- One more service to deploy. We add an `investor-backend` parallel stage to
  `.ci/Jenkinsfile` and inherit the existing build-solana
  containerised toolchain; net infra cost is small.
- Anchor's `#[program]` macro in `oracle_wrapper` trips
  `clippy::diverging_sub_expression`, so the investor-backend clippy stage runs
  with `--no-deps`. That's a deliberate, localised carve-out; tracked
  as a follow-up to either suppress the lint in the oracle wrapper or
  wait for an upstream Anchor fix.

## Boundaries — how this relates to the existing services

| Service             | What it owns                                  | What it does **not** do                          |
|---------------------|-----------------------------------------------|--------------------------------------------------|
| `services/indexer`  | Durable storage of decoded vault events. Streamed/backfilled from chain. Exposes per-resource REST.        | Compose UI-shaped responses. Sign attestations. Talk to wallets. |
| `services/investor-gateway` | Production-grade compliance: Hypernative screening + HSM-backed attestation signer.        | Decode raw chain accounts for the UI. Aggregate indexer responses. |
| `apps/investor-backend` (this) | Type-shared decode of vault accounts. Unsigned investor proposal transaction building + UI-shaped composition routes. Forwards attestation to the gateway.       | Persist events (delegate to indexer). Run Hypernative screening (delegate to investor-gateway in prod). Hold a compliance-authority signing key. Sign on-chain *settlement* transactions — those are curator-side. Sign investor owner transactions — those stay in the browser wallet. |

In **every deployed environment** the backend forwards attestation to the
gateway's Hypernative-screened, HSM-backed `POST /api/attestation/{action}` and
embeds the returned signature; it holds no signing key of its own. `GATEWAY_URL`
is required in every build. A dev/test-only `--features test-signer` build instead
signs locally (replacing `gateway-sim/sign-attestation.ts`) so a gateway-less
local stack still works. Its key comes from `TEST_SIGNER_KEYPAIR_PATH`, read at compile
time via `option_env!` — point it at the vault's compliance authority for
on-chain-valid local deposits, or leave it unset for a throwaway. The feature is
compiled out of every shipped image. The source is chosen in
`routes::attestation::obtain_attestation`, which both the standalone
`/v1/attestation/*` route and the transaction builder call — so the live
deposit/redemption path (the transaction builder) and the standalone route can
never disagree on where an attestation comes from.

The gateway response is validated before use: the backend rebuilds the
`ComplianceAttestationMessage` bytes from the proposal context plus the returned
witness and compares them to what the gateway signed. A layout drift or a
gateway configured with a different vault program id fails here with a clear
error rather than as an opaque on-chain rejection after the user has signed.
The gateway's message layout and this crate's `vault_core` type must stay
byte-identical, and the gateway's configured vault program id must equal this
backend's `VAULT_PROGRAM_ID`.

The investor-backend does not subsume the indexer — that remains the system of
record for derived events.

## Alternatives considered

- **Extend the React Router server.** Doesn't fix the drift problem
  (which is the core motivation), and the Node runtime already pulls
  in 2 MB of @solana/web3.js / @anchor-lang. Rust deps are cheaper
  for this workload.
- **Generate TS from Rust via the IDL.** Would help offset
  derivation in particular but doesn't cover the attestation message
  layout (the borsh format of `ComplianceAttestationMessage` is not
  in the IDL — it's a free-floating struct used only by the verify
  ix and the off-chain signer). And even for the vault decode, IDL
  generation has been an ongoing source of brittleness in this repo;
  the workspace lockstep is more robust.
- **Move attestation signing into the existing Kotlin gateway only.**
  The gateway is the right home for the production signer (HSM
  binding lives there). For local dev it's overkill — a Gradle JVM
  start-up to sign a 184-byte message — and the corda-rr stack
  already accepts a path-to-keypair fallback that is functionally a
  local Rust signer in disguise. The investor-backend is that fallback, written
  once with type sharing.

## Out of scope for this PR

Tracked as follow-ups:

- `GET /v1/portfolio/{pubkey}` — proposal PDA reads + indexer
  amount join, removing the `INVESTOR_FILTER_FETCH_CAP=200`
  client-side workaround.
- `POST /v1/kyc/token` — relocate Sumsub access-token signing here
  so the secret leaves the React Router process.
- Auth boundary — currently the investor-backend accepts any caller on its bound
  interface. Production deploy will sit behind the existing edge
  auth; see [`SECURITY.md`](SECURITY.md).
