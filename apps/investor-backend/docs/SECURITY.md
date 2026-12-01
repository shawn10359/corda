# investor-backend security model

Companion to [`ADR-001-rust-investor-backend.md`](ADR-001-rust-investor-backend.md). Captures the
attacker model, secret handling, and what the operator owns vs what the
code enforces, for the **first slice** of the investor-backend (healthz + vault read
+ attestation signing). Anything labelled "future" is tracked in the
ADR's out-of-scope section.

## Threat model

| Actor                       | Capability                                                              | Mitigation                                                                                          |
|-----------------------------|--------------------------------------------------------------------------|------------------------------------------------------------------------------------------------------|
| **Internet caller**         | Hits `/v1/healthz` and `/v1/vault/{id}`.                                | Read-only. Returns chain-public data only. Rate limiting + edge auth are an **operator** responsibility (see "Network surface").     |
| **Authenticated caller**    | Hits `/v1/attestation/{action}`.                                        | Today the investor-backend accepts any caller. Production deploy MUST sit behind the existing edge auth (corda-rr session token). Tracked as follow-up. |
| **Malicious investor**      | Submits a `POST /v1/attestation/...` with crafted `investor`, `amountAtomic`, `requestId`. | The attestation alone does not authorise spending — on-chain `verify_attestation` only checks that the *compliance authority* signed *some* message with the requested parameters. Spend authorisation comes from the investor's wallet signature on the transaction; the attestation is the screening receipt. Crafting one does not bypass token-account ownership or `investor_stablecoin` signer constraints on the proposal ix. |
| **Compromised RPC**         | Returns wrong vault data.                                                | `vault_core::state::Vault::DISCRIMINATOR` check + `size_of::<Vault>()` check before bytemuck-decoding. A wrong-program/wrong-discriminator account returns `VaultMalformed` (502) rather than mis-decoded JSON. |
| **Compromised investor-backend host**    | Looks for signing keys.                                     | A shipped build holds **no attestation** key — attestations are produced by the `services/investor-gateway` (HSM), which this backend calls over `GATEWAY_URL`; it only ever handles the gateway's *public* signature output. Only the dev-only `test-signer` build holds an attestation key in process, which is exactly why that feature is compiled out of every shipped image. It does hold the protocol payer (`PROTOCOL_PAYER_KEYPAIR_PATH`), whose only power is spending SOL — see [The protocol payer](#the-protocol-payer). |
| **Curious operator**        | Greps logs for signing-key bytes.                                       | Every `Keypair` in `AppState` — the payer, and the attestation key in a dev build — is a module-private, non-`Debug` field exposed only via `Signer::sign_message` / `Signer::pubkey`, so none can be logged even by mistake. |

## Secrets handling

### Attestation signing

A shipped build holds **no attestation signing key**. Attestations are produced
by the investor-gateway: it screens the investor (Hypernative) and signs the
message with its HSM-backed compliance-authority key. This backend sends the
request over `GATEWAY_URL`, validates the returned bytes against the on-chain
message layout, and embeds the gateway's signature in the proposal transaction.
No compliance-authority key material lives in this process, its disk, or its
container image.

The `--features test-signer` build (dev/test only, never shipped) signs locally
instead. Its key comes from `TEST_SIGNER_KEYPAIR_PATH`, read at **compile time**
via `option_env!` (not a runtime config) — point it at the vault's compliance
authority so local deposits verify on-chain — or a throwaway random key when
that's unset. Either way the key lives only in a module-private, non-`Debug`
`AppState` field, exposed to handlers via `Signer::sign_message` /
`Signer::pubkey`, and is never persisted or logged. Because it's gated out of a
default build, the shipped binary has no such field and can't be pointed at a
real key — which is the point of gating it at compile time.

## The protocol payer

A shipped build **does** hold one key: the protocol payer, read at runtime from
`PROTOCOL_PAYER_KEYPAIR_PATH` and mounted from the `protocol-payer` Kubernetes
secret. Every proposal this backend builds names it as fee payer and as the
`payer` account funding the proposal PDA, and is partially signed with it before
it reaches the browser, so an investor transacts holding no SOL.

What it can do if this host is compromised is bounded by what the key is: it holds
no on-chain authority, no RBAC grant, and no mint or freeze power, so the worst an
attacker gets is its SOL balance — spent as fees or as rent for accounts nobody
wants.

It cannot be used to authorize an investor's deposit or redemption: the vault
requires the investor's own signature on the proposal, and `payer` is a separate
account precisely so the two powers stay apart. The key lives in a
module-private, non-`Debug` `AppState` field, like the dev attestation key above.

## The nonce authority

The backend also holds the curator backend's nonce
authority (`NONCE_AUTHORITY_KEYPAIR_PATH`, from the `curator-backend-nonce-authority`
secret). It can advance or close any nonce account it answers to: the investors'
and the curator's custody accounts. A compromise could invalidate pending
approvals or withdraw those accounts' rent, but authorizes no vault instruction.

## Environment contract

| env var                          | category | required | leakage risk                                                                                                                                                       |
|----------------------------------|----------|----------|--------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `SOLANA_RPC_URL`                 | config   | yes      | Public.                                                                                                                                                            |
| `VAULT_PROGRAM_ID`               | config   | yes      | Public.                                                                                                                                                            |
| `VAULT_ID`                       | config   | yes      | Public.                                                                                                                                                            |
| `GATEWAY_URL`                    | config   | yes      | Public URL of the investor-gateway; not secret. Required in every build. The dev-only `test-signer` build still reads it but signs locally and never calls it. |
| `PROTOCOL_PAYER_KEYPAIR_PATH`    | config   | yes      | The path is public; the file it names is key material, mounted read-only from the `protocol-payer` secret. |
| `NONCE_AUTHORITY_KEYPAIR_PATH`   | config   | yes      | The path is public; the file it names is key material, mounted read-only from the `curator-backend-nonce-authority` secret. |
| `BFF_HTTP_PORT`                  | config   | no       | Public.                                                                                                                                                            |
| `BFF_RPC_COMMITMENT`             | config   | no       | Public.                                                                                                                                                            |
| `RUST_LOG`                       | config   | no       | Operator should not include `trace`-level filters in production — `tracing_subscriber` can surface request bodies.                                                  |

The shipped backend never holds compliance-authority key material — the gateway
(HSM) does. `GATEWAY_URL` is a plain URL, safe to pass via `env` / container
config / CI variables. The one key file it does mount is the protocol payer,
whose blast radius is its SOL balance and nothing else.

## Logging surface

- `tracing` is the only sink. Format is pretty on TTY, JSON otherwise.
- Errors hitting `BffError::into_response` are logged at `warn` with the
  full `Debug` repr of the variant; routine 4xx noise stays out of the
  page-on-error alert path (which should fire on matching status codes
  upstream rather than tailing logs).
- Every `Keypair` — the protocol payer, and the attestation key in the dev
  `test-signer` build — is module-private and not `Debug`, so handlers cannot
  log one even by mistake.
- Attestation request bodies contain `investor`, `amountAtomic`,
  `requestId` — all of which are also broadcast on-chain as part of the
  resulting transaction, so they are not treated as confidential.

## Network surface

- Listens on `0.0.0.0:$BFF_HTTP_PORT` (default `8380`). The operator
  is responsible for binding to an internal interface in production,
  or running the investor-backend behind an ingress that terminates TLS, authenticates
  upstream callers, and enforces rate limits.
- Outbound HTTP is limited to the configured `SOLANA_RPC_URL`. Egress
  controls (network policies, allowlists) are operator-side.

## Shipped build

The image is built with default features, so `test-signer` — the dev-only local attestation
signer — is never compiled into it. A gateway-only build also refuses to start without
`GATEWAY_URL`, so it cannot serve as an unscreened signer even if one were deployed by mistake.

Lint, test and format gates over the off-chain crates run in `.ci/Jenkinsfile`. The commands
are not repeated here: a copy of them in this document is one nobody runs, and it goes stale
the first time the pipeline is edited.

## Production readiness checklist (operator)

This service is **dev-ready** as of this PR. Before pointing real
traffic at it, an operator must:

- [ ] Place the investor-backend behind the existing edge auth so `/v1/attestation/*`
      is only callable with a valid corda-rr session token.
- [ ] Bind to an internal interface or rely on an ingress; do not
      expose port 8380 directly on the public internet.
- [ ] Point `GATEWAY_URL` at the real investor-gateway. Attestation signing
      already runs on the gateway's HSM — the shipped backend has no local key
      to migrate — but the operator must confirm the URL and that the gateway's
      configured vault program id matches this backend's `VAULT_PROGRAM_ID`.
      (Build the image with default features so the local signer stays out.)
- [ ] Configure log shipping to your aggregator and define alerts on
      `5xx` rate, attestation failure rate, and indexer/RPC errors.
- [ ] Add rate limiting (in ingress or via a tower-http layer) once
      auth is in place; both numbers are tuneable from your edge.
