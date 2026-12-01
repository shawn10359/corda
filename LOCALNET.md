# Local deployment (local Kubernetes)

The whole stack runs in a local Kubernetes cluster (Docker Desktop's built-in
Kubernetes, or kind): a Solana test validator, Postgres, the indexer
(ingest + query), investor-gateway, investor-backend, curator-backend, and the
two frontends (corda-rr investor UI, and optionally curator-ui). It's driven by a set
of `scripts/local/local-*.sh` scripts — `scripts/local/local-deploy.sh` is the
entry point and fully replaces the old `dev-stack.sh` native-process flow.

All commands assume `cwd = corda-protocol-mvp` and a `kubectl` context pointed
at your local cluster.

## Prerequisites

- Docker Desktop with Kubernetes enabled (or kind), `kubectl`, `helm`
- `solana` CLI + `solana-keygen`, `anchor` (for building the validator image's programs)
- `npm` + `npx`/`tsx` (already a dev dep), `jq`, `openssl`
- Java 25 (SDKMAN) — used to build the indexer/investor-gateway JVM images

## Quick start

Create a config file `scripts/local/local.config` by copying content from the example `scripts/local/example.config`, 
and fill in the missing secrets (Hypernative credentials and Privy secret for "test" ).
See the example file which documents each value.

```sh
cp scripts/local/example.config scripts/local/local.config
```

Ensure you Kubectl context is pointed at your local cluster, then run the two scripts below to build and deploy the stack. 
The first builds all images locally and tags them `local`, the second deploys them to the cluster, stands the vault up, 
and runs the end-to-end check.
To connect to your locally run Kubernetes cluster, e.g. to `docker-desktop`:
```bash
kubectl config use-context docker-desktop
```
> **Using Cloudflare Zero Trust / WARP** Turn it off before building and deploying.
> It intercepts the investor-gateway's outbound HTTPS call to Hypernative with a
> certificate the gateway doesn't trust, so the gateway pod crash-loops on
> startup.
>
```sh
./scripts/local/local-build-images.sh     # build all local images (tag "local")
./scripts/local/local-deploy.sh           # deploy, stand the vault up, then run the end-to-end check
```
The script will deply all services, and perform some verification (tests) however some test will fail due to Privy setup
(see below for rationale). However you will be able to use UI (investor and curator).

If you are redeploying services, then run a teardown script first (see `Teardown`).

Because Privy is enabled by default in `helm/investor-backend/values-local.yaml` (so the corda-rr/curator UIs 
and the accept-agreement flow work locally), `local-deploy.sh`'s automated end-to-end check 
fails at the settlement step driven from the CLI: `local-deposit-investor.sh` 
signs with a bare test keypair that carries no Privy session, and investor-backend now requires 
one to build a deposit once Privy is configured. Disabling Privy would let that CLI step pass, 
but it would also break the portfolio UI for an investor, since `investor-backend`'s `/v1/auth/wallets` 
(which the UI needs to show any per-investor data) itself hard-requires Privy to be configured.

### Opening the UIs

The browser UIs aren't driven by the verify script — they're deployed for
manual use (the verify script does query corda-rr's backend for the position
value, but never drives the UIs in a browser). `local-deploy.sh` prints the
exact port-forwards at the end. The browser bundles hardcode `127.0.0.1` backend
URLs at image-build time, so the backend port-forwards must be running while you
use the UIs:

```sh
kubectl -n corda-protocol-local port-forward svc/corda-rr-corda-rr 3000:3000 # investor UI → http://localhost:3000
kubectl -n corda-protocol-local port-forward svc/investor-backend-investor-backend 18380:8380 # needed for callbacks to the investor
kubectl -n corda-protocol-local port-forward svc/curator-ui-local-proxy 18080:8080  # curator UI  → http://127.0.0.1:18080
```

### Teardown

```sh
./scripts/local/local-teardown.sh
```

Deletes the whole `corda-protocol-local` namespace and stops the host
`solana-test-validator` if `VALIDATOR_MODE=host` started one. The locally-built
images are left in place (rebuild them with `scripts/local/local-build-images.sh`).

### Know issues

Running locally require some substantial disk space, due to building local images locally
and running validator db's create large files in `./test-ledger/rocksdb` and
`./test-leger/validator-*.log`. 

### Signing curator operations in the browser

The curator UI signs every vault operation with a wallet connected through Privy, the
same as devnet — curator-backend has no key for those instructions and no endpoint that
signs one on your behalf. The per-actor scripts above cover the whole lifecycle without
this, so set it up only when you want to drive the vault from the browser. Two steps:

1. Set `config.privyAppId` in `helm/curator-backend/values-local.yaml` to a Privy app of
   your own and redeploy curator-backend. It ships unset, because a devnet environment's
   app belongs to that environment — pointing local at one makes its allowed-origins list
   something two people can break for each other. Add whatever origin you open the UI on
   to your app's allowed list, or Privy's login modal refuses to load.

2. Import `deployment/test-principals/curator.json` into a browser wallet
   (Phantom, Solflare, Backpack — Privy lists them alongside WalletConnect, so no
   WalletConnect account is needed). Those wallets take a base58 secret key:

   ```sh
   npx tsx -e 'import bs58 from "bs58"; import {readFileSync} from "fs"; console.log(bs58.encode(Uint8Array.from(JSON.parse(readFileSync("deployment/test-principals/curator.json","utf8")))))'
   ```

   The key is checked in and this is a throwaway local validator, so it holds nothing
   worth protecting. Point the wallet's network at `http://localhost:8899`; it only has
   to sign, since the UI submits to that endpoint itself.

Without step 1 the transaction panel says the Privy app is not configured and every
operation stays unsubmittable — the vault is unreachable from the browser, not from the
scripts.

## Under the hood

`local-deploy.sh` deploys the full stack and stands the vault up, then runs the
end-to-end verification (`deployment/verify-deploy.sh`): it opens the vault, funds,
whitelists, updates the oracle price, deposits, and settles for a throwaway test
investor, and checks that the reported position value tracked the price change. The
per-actor scripts in the next section let you re-run any of those steps by hand.

Standing the vault up runs the same two `protocol-init` phases the devnet
pipeline runs, as Kubernetes Jobs in the local namespace: `keygen` generates the
compliance authority, the vToken whitelist signer, the protocol payer, the rbac admin
and the oracle wrapper admins straight into Secrets, and `initialize` creates the
vToken mint, the oracles, the vault and its rbac binding. Those keypairs
stay in their Secrets. The per-actor scripts below sign with files, so each takes
the one key it needs out of its Secret while it runs and deletes it on the way
out — nothing generated in the cluster is left on disk.

The vault comes up paused. Every proxied instruction bar the two vToken whitelist ones
is granted to the curator wallet in `deployment/test-principals/curator.json`, so
opening the vault is a curator action like any other and `local-open-vault.sh` performs
it. That mirrors devnet, where the grants sit on a DFNS wallet a curator connects in the
browser; the difference here is only that the keypair is a file anyone can sign with.

The two whitelist instructions go to the whitelist signer instead, because the KYC
decision drives them rather than a curator: in a real environment the Sumsub webhook
tells curator-backend to whitelist, and the backend signs with that key. A local stack
has no Sumsub credentials, so `local-whitelist-investor.sh` calls the rbac proxy directly
with the same key — no curator endpoint is involved, because none exists for these two.

### Per-session addresses (regenerate on every cold start)

Every address the deployment runs on comes from one command, which composes what
the namespace records with what the chain holds:

```bash
cargo run -q -p protocol-init -- read-addresses --namespace corda-protocol-local
```

It prints the vault PDA and its authority, the stablecoin and vToken mints and
their vault ATAs, the fee recipient and offramp destination with their owners,
the oracle instances with their config and price-feed accounts, and the
addresses of the role keys. Reach for it rather than hardcoding anything, and
rather than reading the `protocol-deploy-addresses` ConfigMap directly: that
holds only the ids and program addresses chain cannot give back, so an address
a config update has moved is right here and stale there.
`investor-backend`'s `GET /v1/vault/<vault-id>` serves the live vault state on
top of it.

The command reads the chain through the endpoint the Solana CLI is configured
for, which suits `VALIDATOR_MODE="host"`. Under `in-cluster` the validator is a
pod, so forward it first and pass `--rpc-url http://127.0.0.1:18899`.


### Exercising the deployed stack

Each script represents a single actor's action and takes explicit paths/args —
no baked-in key names or folder assumptions. They mirror how the real UIs drive
the backend services (curator actions go through curator-backend's RBAC-proxy
`/prepare` endpoints, signed locally by a stand-in curator keypair; deposits go
through investor-backend's build endpoint). Whitelisting is the exception: it has
no curator endpoint, so it goes straight on chain — see below.

```sh
# Open the vault for deposits and redemptions (via curator-backend RBAC proxy)
./scripts/local/local-open-vault.sh

# Fund an investor with SOL + USDC (direct on-chain mint from the vault's USDC mint authority)
./scripts/local/local-fund-investor.sh .keys/sim_alice.json 1000

# Whitelist an investor for the vault's vToken (direct rbac proxy call, no backend)
./scripts/local/local-whitelist-investor.sh .keys/sim_alice.json

# Update the vToken oracle price (raw PRICE_PRECISION units, 1_000_000 = $1.00)
./scripts/local/local-update-price.sh 1050000

# Create a deposit proposal via investor-backend (leaves it PENDING)
./scripts/local/local-deposit-investor.sh .keys/sim_alice.json 100

# Settle all pending deposits via curator-backend (PENDING → SETTLED)
./scripts/local/local-settlement.sh
```