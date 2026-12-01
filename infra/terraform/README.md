# Terraform

Cluster, namespace and third-party secrets for devnet-demo, the one environment with a
stack here.

| Environment     | Stack                  |
|-----------------|------------------------|
| devnet-demo     | `devnet/`              |
| devnet-devtest  | `corda-protocol-infra` |
| devnet-uat      | `corda-protocol-infra` |
| mainnet-preprod | `corda-protocol-infra` |

## Everything but devnet-demo is provisioned from corda-protocol-infra

[corda-protocol-infra](https://github.com/corda/corda-protocol-infra) drives one root module
from `environments/<infra>.tfvars` and a Terraform workspace per environment. Secrets reach a
namespace through Azure Key Vault and the External Secrets Operator, so each one is an
`ExternalSecret` that resyncs from the vault rather than a Kubernetes Secret written from
Terraform state:

```bash
kubectl -n corda-protocol-devtest get externalsecret
```

Change a value in the Key Vault rather than in the cluster or a tfvars file, and the next
resync carries it in.

## Third-party secrets

- `helius-credentials` — how every service and `protocol-init` reach the chain. The
  mainnet-preprod charts set `solana.cluster` and build the urls themselves, so its Secret
  needs only an `api-key`; the same key works for devnet and mainnet alike. devnet-uat
  leaves the cluster empty, so its Secret still needs `rpc-url` and `websocket-url`.

- `curator-backend-entra` (key `clientSecret`) — the Entra SSO client secret.
  curator-backend does not start with `entra.enabled` and this Secret missing.
  devnet-demo leaves `entra.enabled` off, so `devnet/` has no such secret.

- `curator-backend-chainlink` (keys `apiKey`, `apiSecret`) — the Chainlink Data
  Streams credentials, shared with chainlink-watcher, which reads the same account
  for its own pushes. Only environments whose oracle wrappers are stream caches
  need it, and `chainlink.enabled` is set only for devnet-uat. curator-backend does not
  start with the block enabled and the Secret missing.

The public halves — the Entra tenant and client ids, the Hypernative client id — are not
secret and live in `helm/<chart>/values-<environment>.yaml`.

## Secrets in Terraform state

Every `kubernetes_secret` in `devnet/` takes its value from a `sensitive`
variable, and Terraform writes the resolved value into state. `sensitive` keeps it
out of plan and apply output; it does not encrypt it. Anyone who can read the state
backend can read the Postgres admin password, the Artifactory password, the Helius
URLs and the Hypernative client secret. Lock the backend down accordingly.

The alternative is Azure Key Vault plus a runtime sync into the cluster, which is what
corda-protocol-infra does for every other environment. `devnet/` creates a Key Vault with a
pipeline access policy, but no `azurerm_key_vault_secret` is ever written to it and no operator
reads from it, so following the others over is a change to every secret in the stack, not to
one of them.

Rotation goes the same way in: change the value in the stack's tfvars and apply.
Rotating in the cluster instead leaves Terraform holding the old value and the next
apply puts it back. No secret here sets `ignore_changes` — that would stop the
variable from ever updating the Secret, which trades a silent revert for a silent
no-op.

## On-chain keypairs

Deliberately absent from every stack. `deploy-all` generates them and writes
them straight into their Kubernetes secrets, so no private key reaches Terraform
state. `.cd/scripts/create-service-keypair-secrets.sh` is the list.
