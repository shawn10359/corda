# investor-backend service

Backend-for-frontend for the corda-protocol UI. Aggregates Solana RPC reads,
indexer queries, and compliance-attestation signing behind a typed HTTP API
so the React Router server in `corda-rr` can hand off the parts that
benefit from sharing types with the on-chain program.

> See [`docs/ADR-001-rust-investor-backend.md`](docs/ADR-001-rust-investor-backend.md) for why this
> service exists and how it relates to the indexer and the investor
> gateway. Security model lives in [`docs/SECURITY.md`](docs/SECURITY.md).

## Endpoints

| Method | Path                         | Description                                                                           |
|--------|------------------------------|---------------------------------------------------------------------------------------|
| GET    | `/v1/healthz`                | Liveness/version — returns `{status, service, version}` immediately, no upstream calls. |
| GET    | `/v1/config`                 | Browser-safe public config for corda-rr, including the Privy app id when configured. |
| GET    | `/v1/vault/{vault_id}`       | Decode the vault account + its oracle price feed via the `vault_core`/`oracle_wrapper` types. |
| GET    | `/v1/circulating-supply`     | Public, unauthenticated `{"circulatingSupply": number}` for the configured vault's vToken, in whole tokens, excluding vTokens escrowed by pending redemptions. For token-listing aggregators. Cached in-process for 60 s (concurrent misses share one RPC refresh) and sent with `Cache-Control: public, max-age=60`. |
| POST   | `/v1/notify`                 | Public "Get notified" signup for an upcoming vault: `{email, vaultId, captchaToken, consentVersion}`. Checks the Cloudflare Turnstile token with `siteverify` (refused if Cloudflare cannot be reached, 502 `turnstile_upstream`), then records the signup in the investor records database. 202 `{ok: true}` for a new or repeat signup alike; 400 `invalid_vault`, `invalid_request` (not the current consent version), `captcha_failed` or `invalid_email`. Body capped at 4 KB. Limited to 5 attempts per client address (`cf-connecting-ip`, IPv6 per /64) per 10 minutes, counted per pod and only once the vault and consent version are valid; beyond that 429 `rate_limited` with `Retry-After`. Requests without that header are not limited. Requires the `TURNSTILE_*` vars, else 503 `notify_unconfigured`. |
| POST   | `/v1/attestation/{action}`   | Sign a compliance attestation. `action ∈ {investment, redemption}`.                   |
| POST   | `/v1/transactions/deposit/build` | Build a deposit proposal transaction, signed by the protocol payer. Requires `Idempotency-Key` and `documentAcknowledgements` for every document in the current set; browser wallet adds the investor signature and submits. With Privy configured it also takes a bearer access token whose user has the investor wallet linked, and records the acknowledgement in the investor records database; a database failure fails the build with 503 `records_unavailable`. |
| POST   | `/v1/transactions/redemption/build` | Build a redemption proposal transaction, signed by the protocol payer. Requires `Idempotency-Key` and `redemptionWordingVersion` equal to the current redemption checkbox text's version (400 otherwise) and a bearer access token whose user has the investor wallet linked; browser wallet adds the investor signature and submits. Records the acceptance in the investor records database (skipped, along with the bearer check, when Privy is disabled, as in CI); a database failure fails the build with 503 `records_unavailable`. |
| GET    | `/v1/rewards/points`         | Per-wallet Fuul rewards. Requires `FUUL_API_KEY`; otherwise 503 `rewards_unconfigured`. |
| GET    | `/v1/rewards/leaderboard`    | Fuul leaderboard page. Same `FUUL_API_KEY` gate.                                      |
| POST   | `/v1/auth/accept-agreement`  | Record acceptance of `terms` for the caller in the investor records database; returns `{ok, terms}`. Bearer Privy access token; requires the `PRIVY_*` vars, else 503 `agreements_unconfigured`. |
| GET    | `/v1/auth/me`                | The caller's latest terms acceptance, KYC subject type and active vaults, from the investor records database. Bearer Privy access token. |
| POST   | `/v1/kyc/subject-type`       | Record whether the caller verifies as an individual or a company; returns `{ok, kycSubjectType}`. Bearer Privy access token. |

Response shapes match the corda-rr server routes they replace
(`api.vault-accounts.ts`, `api.attestation.$action.ts`, and
`api.transactions.$kind.build.ts`). The transaction build routes return a
serialized v1 Solana transaction built on the investor's durable nonce (created on
first use, one per investor), plus the `durableNonce` metadata the browser needs to
confirm it. A custodial wallet's approval policy so has until the attestation
expires rather than the ~30s a recent blockhash allows. v1 because the nonce pushes
a redemption past the legacy 1232-byte limit; v1 allows 4096.

Both deposit and redemption builds estimate Helius priority fees through the
existing server-side `SOLANA_RPC_URL` and add the fee instruction before the
protocol payer signs. The investor still needs no SOL. See the shared
[priority fee policy](../../packages/solana-priority-fees/README.md) for caps and
fallback behavior on local validators or unavailable estimates.

## The protocol payer

`PROTOCOL_PAYER_KEYPAIR_PATH` names the one key that pays the fee on every
transaction this backend builds and the rent for the proposal PDA it creates. It
is the fee payer and the `payer` account, the investor is only the owner signer,
and the build routes return the transaction already carrying the payer's
signature — so an investor deposits or redeems holding no SOL at all, and one
monitored balance covers the deployment.

A wallet that hands back a re-serialized transaction rather than adding its
signature to this one drops the payer's, and the submission then fails on a
missing signature. The browser has to merge, which is what
[`vault-writes.ts`](../corda-rr/src/lib/chain/vault-writes.ts) does; the
`payer` field on the response is the address to look for.

Required rather than optional, because the alternative is charging the investor,
which is the coupling the key exists to break. A deploy writes it to the
`protocol-payer` Kubernetes secret and records the address on the build page.

## Running locally

The investor records database is required. Locally: `eval "$(scripts/run-investor-records-localnet.sh)"`
(a Docker Postgres migrated with the chart's Flyway files), then:

```bash
cargo run -p investor-backend --release
```

Required environment:

| env var                          | required | default     | notes                                                                  |
|----------------------------------|----------|-------------|------------------------------------------------------------------------|
| `SOLANA_RPC_URL`                 | yes      | —           | e.g. `http://127.0.0.1:8899`                                           |
| `VAULT_PROGRAM_ID`               | yes      | —           | Base58 program id of the deployed `vault` program.                     |
| `VAULT_ID`                       | yes      | —           | `u64` baked into the vault PDA. Matches the simulator (`42` for dev).  |
| `ORACLE_WRAPPER_PROGRAM_ID`      | yes      | —           | Base58 program id of the `oracle_wrapper` the vault was built against. Every devnet deploy mints its own; a mismatch fails redemptions with `PriceOracleAccountMissing`. |
| `GATEWAY_URL`                    | yes      | —           | Investor-gateway base URL. Attestations are fetched from it (screening + HSM signing). Required in every build.† |
| `PROTOCOL_PAYER_KEYPAIR_PATH`    | yes      | —           | Mounted keypair for the protocol payer — see [The protocol payer](#the-protocol-payer). |
| `NONCE_AUTHORITY_KEYPAIR_PATH`   | yes      | —           | The curator backend's nonce authority, which advances each investor's durable nonce. |
| `INVESTOR_RECORDS_DATABASE_HOST`     | yes      | —           | The investor records database. The service refuses to start without it and checks the connection at startup. |
| `INVESTOR_RECORDS_DATABASE_PORT`     | no       | `5432`      |                                                                        |
| `INVESTOR_RECORDS_DATABASE_NAME`     | no       | `investor_records` |                                                                 |
| `INVESTOR_RECORDS_DATABASE_USER`     | yes      | —           | `indexer` locally and in CI, `indexeradmin` on Azure (the server admin, until PROT-3996). |
| `INVESTOR_RECORDS_DATABASE_PASSWORD` | yes      | —           | From the `indexer-database` Secret (`password`); never logged.         |
| `INVESTOR_RECORDS_DATABASE_SSLMODE`  | yes      | —           | `disable` locally and in CI, `require` against Azure.                  |
| `INVESTOR_BACKEND_CORS_ALLOWED_ORIGINS` | no | —     | Comma-separated browser origins allowed cross-origin (e.g. corda-rr's URL). Needed for the direct `/v1/auth/accept-agreement`, `/v1/auth/me` and `/v1/notify` calls. |
| `INVESTOR_BACKEND_HTTP_PORT`     | no       | `8380`      |                                                                        |
| `INVESTOR_BACKEND_RPC_COMMITMENT`| no       | `confirmed` | `processed` \| `confirmed` \| `finalized`                              |
| `FUUL_API_KEY`                   | no       | —           | When set, enables `/v1/rewards/*`. The bearer token Fuul gave us — never echoed to clients. |
| `FUUL_API_BASE_URL`              | no       | `https://api.fuul.xyz` | Override for staging / mocks.                              |
| `PRIVY_APP_ID`                   | no\*     | —           | Enables the bearer routes: `/v1/auth/accept-agreement`, `/v1/auth/me`, `/v1/auth/wallets`, `/v1/kyc/subject-type`, and the deposit build's acknowledgement record. |
| `PRIVY_APP_SECRET`               | no\*     | —           | Privy app secret — reads linked accounts; never echoed to clients.     |
| `PRIVY_API_BASE_URL`             | no       | `https://auth.privy.io` | Override for staging / mocks.                              |
| `TURNSTILE_SECRET_KEY`           | no\*\*   | —           | Enables `/v1/notify`. Cloudflare Turnstile secret key — never echoed to clients. |
| `TURNSTILE_ALLOWED_HOSTNAMES`    | no\*\*   | —           | Comma-separated hostnames corda-rr is served on; a token issued elsewhere is refused. |
| `TURNSTILE_VERIFY_URL`           | no       | Cloudflare's `siteverify` | Override for mocks.                                 |
| `RUST_LOG`                       | no       | `investor_backend=info`  | Standard `tracing_subscriber::EnvFilter` syntax.                       |

\*\* `TURNSTILE_SECRET_KEY` + `TURNSTILE_ALLOWED_HOSTNAMES` are all-or-nothing as well. Cloudflare's
always-pass test secret (`1x0000000000000000000000000000000AA`) requires `example.com` as the
hostname.

\* `PRIVY_APP_ID` + `PRIVY_APP_SECRET` are all-or-nothing: set both to enable
the bearer routes, or leave both unset to disable them (503). Caller access
tokens are verified against the app's public JWKS
(`<PRIVY_API_BASE_URL>/api/v1/apps/<app_id>/jwks.json`), fetched and cached on
first use — no verification key to configure.

`GATEWAY_URL` is required in every build. The dev/test-only
`--features test-signer` build signs locally, so it reads the value but never
calls the gateway — the config is still mandatory. That feature is never enabled
in a shipped image, so the deployed backend always uses the gateway.

Smoke against the local stack the rest of this repo brings up
(see [../../LOCALNET.md](../../LOCALNET.md) — `scripts/local-deploy.sh`). No gateway
runs there, so build with the local signer. `TEST_SIGNER_KEYPAIR_PATH` is read at
compile time — point it at the local compliance authority
(`.keys/compliance-authority.json`, which is the key `local-vault-setup.ts` sets as
the vault's) so attestations verify on-chain. `.keys/payer.json` is the protocol
payer, a different key, and stands in for the nonce authority too, since any key can
answer for a nonce account it creates:

```bash
eval "$(scripts/run-investor-records-localnet.sh)"
SOLANA_RPC_URL=http://127.0.0.1:8899 \
VAULT_PROGRAM_ID=EMDZftqHQgUkj2WB5zGDsGdShWu2GKG8qkhq8AwwSGxa \
VAULT_ID=42 \
ORACLE_WRAPPER_PROGRAM_ID=HExrWEj2rBHut6KJjsRSmP1WxWA1BtVRmSf3FmPcJcob \
GATEWAY_URL=http://127.0.0.1:8280 \
PROTOCOL_PAYER_KEYPAIR_PATH=$PWD/.keys/payer.json \
NONCE_AUTHORITY_KEYPAIR_PATH=$PWD/.keys/payer.json \
TEST_SIGNER_KEYPAIR_PATH=$PWD/.keys/compliance-authority.json \
cargo run -p investor-backend --release --features test-signer

# In another shell:
curl http://127.0.0.1:8380/v1/healthz
curl http://127.0.0.1:8380/v1/config | jq
curl http://127.0.0.1:8380/v1/vault/42 | jq
curl http://127.0.0.1:8380/v1/circulating-supply
curl -X POST http://127.0.0.1:8380/v1/attestation/investment \
  -H 'content-type: application/json' \
  -d '{"investor":"73fWzDAfUgjYGiBe6XWC3fLD8rGzgDooZhTnvUS1WMos","amountAtomic":"1000000","requestId":"1"}' \
  | jq
# Add `-H 'authorization: Bearer <privy access token>'` against a Privy-configured
# backend: the acknowledgement is recorded in the investor records against that user,
# whose linked Solana wallet must be the investor below.
curl -X POST http://127.0.0.1:8380/v1/transactions/deposit/build \
  -H 'content-type: application/json' \
  -H 'idempotency-key: local-deposit-1' \
  -d '{"investor":"73fWzDAfUgjYGiBe6XWC3fLD8rGzgDooZhTnvUS1WMos","amountAtomic":"1000000","documentAcknowledgements":[{"document":"offering-memorandum"},{"document":"pricing-supplement"},{"document":"subscription-agreement"},{"document":"tokenized-loan-note"}]}' \
  | jq
```

## Docker image

Publishing this app image is not wired yet. When the image is built with
`--build-arg BUILD_VERSION=<version>`, that version is passed into the Rust
binary at compile time, so the image tag and `/v1/healthz` `version` field
should match.

## Tests

```bash
cargo test -p investor-backend     # or cargo nextest run -p investor-backend
cargo fmt -p investor-backend --check
cargo clippy -p investor-backend --all-targets --no-deps -- -D warnings
```

`tests/database.rs` needs a Docker daemon: `cargo nextest run --profile database -p
investor-backend`; `--profile backends` skips it.

CI runs all three in the `investor-backend` parallel stage of `.ci/Jenkinsfile`. The
`--no-deps` on clippy is intentional — without it the Anchor `#[program]`
macro in `oracle_wrapper` trips `clippy::diverging_sub_expression`, which
is an upstream issue unrelated to investor-backend code.

The headline test is
`routes::attestation::tests::signed_message_round_trips_through_borsh`:
it sign-and-decodes a `ComplianceAttestationMessage` and asserts that the
borsh layout produced here matches what the on-chain `verify_attestation`
rebuilds. If anyone ever reorders a field in vault-core's struct, this
test goes red — that compile/test-time coupling is what justifies this
service existing in the first place.

## Module layout

```
src/
├── main.rs           binary entry point (load config, bind, serve, shutdown)
├── lib.rs            re-exports modules, exposes `app()` for tests
├── config.rs         typed env-loaded config + ConfigError
├── error.rs          BffError + axum IntoResponse mapping
├── observability.rs  tracing init (pretty on TTY, JSON otherwise)
├── state.rs          AppState (config, RpcClient, attestation signer)
└── routes/
    ├── mod.rs        Router composition
    ├── healthz.rs    GET /v1/healthz
    ├── vault.rs      GET /v1/vault/{vault_id}
    ├── supply.rs     GET /v1/circulating-supply
    ├── attestation.rs POST /v1/attestation/{action}
    ├── transactions.rs POST /v1/transactions/{deposit,redemption}/build
    ├── rewards.rs    GET /v1/rewards/{points,leaderboard}
    ├── agreements.rs POST /v1/auth/accept-agreement
    ├── me.rs         GET /v1/auth/me
    └── kyc.rs        POST /v1/kyc/subject-type
```
