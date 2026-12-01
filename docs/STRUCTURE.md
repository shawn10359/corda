# Repo Structure

This repo is an Anchor workspace with on-chain programs, shared Rust code, tests, local scripts, and off-chain services.

```text
programs/
  vault/             Main vault program
  oracle_wrapper/    Price adapter used by the vault

packages/
  bff-core/          Shared Rust BFF helpers for off-chain gateway/backend services
  vault-core/        Shared vault state, errors, constants, and math helpers

tests/
  vault/             Anchor integration tests
  pricing/           Pricing-focused Vitest tests
  helpers/           Test helper code

scripts/             Local validator, setup, build, service runners, and
                     deployed-environment tools
  local/             A developer's own K8s cluster, end to end

tools/               The protocol-tools image (Dockerfile) carries protocol-init,
                     squads-cli and protocol-read
  protocol-init/     Generates a deployment's role keys and stands its vault up,
                     as Kubernetes Jobs (keygen, initialize) plus the closing
                     authority steps a build agent signs
  squads-cli/        Creates Squads multisigs and approves and executes their
                     proposals
  protocol-read/     Prints the protocol's on-chain accounts

deployment/          The deploy: the protocol's phases, each service's Helm
                     release, and the throwaway stack a smoke test stands up
  params/            What a deploy signs with and where its validator is,
                     per environment
  test-principals/   Keypairs checked in so an address stays the same

helm/                Charts for the services, the test validator, and protocol-init
.cd/                 Deploy pipelines (Jenkinsfiles)

services/
  indexer/           Kotlin/Ktor transaction indexer
  investor-gateway/  Kotlin/Ktor compliance attestation gateway

apps/
  curator-ui/        Curator/investor product app
    backend/         Rust/Axum curator BFF

docs/                Current protocol and development notes
```

Current protocol docs:
- `VAULT_OVERVIEW.md`
- `docs/FEE_MODEL.md`
- `docs/BATCH_SETTLEMENT.md`
- `docs/EVENTS.md`
