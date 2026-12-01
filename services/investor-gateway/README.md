# Investor Gateway Service

Stateless Kotlin/Ktor gateway for investor investment/redemption requests.

The gateway performs compliance screening and produces signed on-chain compliance
attestations. The on-chain attestation format is vendor-agnostic; the current
compliance-screening backend is Hypernative (Monitor) via
`POST /screener/reputation`.

Screening flow:
1. Receive a wallet address (`POST /api/screening`).
2. Compliance-screen the address (currently via Hypernative Monitor `POST /screener/reputation`).
3. Return the screening result, including whether the address is `allowed` (recommendation `Approve`).

Compliance attestation flow:
1. Receive attestation request (`/api/attestation/investment` or `/api/attestation/redemption`).
2. Compliance-screen investor address (currently via Hypernative Monitor).
3. If approved, build canonical on-chain attestation message and sign it with gateway-held Ed25519 key.
4. Return signed message + attestation payload for the investor transaction pre-instruction.

The investor UI flow is expected to use gateway attestations only (no browser-side signing fallback).

## Endpoints

- `GET /healthz`
- `POST /api/screening` (screen a wallet address only)
- `POST /api/attestation/investment`
- `POST /api/attestation/redemption`

## Configuration

Settings live under the `gateway.*` namespace, with defaults in
`src/main/resources/application.conf` for everything that is safe to default (Hypernative base URL,
HTTP port). Environment-specific values have no defaults and
must be supplied — locally the [run script](#running-locally) provides them, and deployments mount a
config file as described in [application.example.conf](application.example.conf). Any key can be
overridden with a `-Dgateway.<path>=<value>` JVM system property (the HTTP port is
`-Dktor.deployment.port`).

Keys:

- `gateway.hypernative.clientId` — Hypernative API client id (required for screening)
- `gateway.hypernative.screenerPolicyId` — screener policy applied to screening calls (required;
  validated against Hypernative at startup, so the service fails fast on an unknown policy)
- `gateway.hypernative.baseUrl` — Hypernative API base URL (default `https://api.hypernative.xyz`)
- `gateway.attestation.signerKeypairFile` — path to a `solana-keygen` keypair file
  (solana-keygen format) whose public key is the vault's `compliance_authority`.
- `gateway.attestation.expiresInSeconds` — attestation TTL in seconds (required)

Secrets are the only values taken from environment variables, so deployments can inject them from a
secret store rather than a config file:

- `HYPERNATIVE_CLIENT_SECRET` — Hypernative API client secret

When signed attestations are enabled, set the vault's `compliance_authority` to the gateway signer
public key (`solana-keygen pubkey <keypair-file>`).

## Running locally

```bash
export HYPERNATIVE_CLIENT_SECRET=<secret>
scripts/run-investor-gateway-localnet.sh \
  --gateway.hypernative.clientId=<id> \
  --gateway.hypernative.screenerPolicyId=<uuid>
```

The script builds the shadow jar and runs it. The gateway listens on port 8280 by default
(override with `INVESTOR_GATEWAY_HTTP_PORT`); hit `GET /healthz` to confirm it is up.

## Running the Hypernative integration test

`HypernativeIntegrationTest` screens real addresses against a real policy, so it reads its
credentials from the environment rather than from a config file, and skips itself unless both
the client id and the client secret are set:

```bash
export HYPERNATIVE_CLIENT_ID=<id>
export HYPERNATIVE_CLIENT_SECRET=<secret>
export HYPERNATIVE_SCREENER_POLICY_ID=<uuid>
cd services && ./gradlew :investor-gateway:test --tests '*HypernativeIntegrationTest'
```
