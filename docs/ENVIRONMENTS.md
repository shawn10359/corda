# Deployed Environments

Five environments run in their own AKS clusters. An environment is named for the Solana
cluster it deploys to, but the infrastructure under it is not: the namespace
`corda-protocol-<infra>`, the cluster `corda-protocol-<infra>-aks`, the resource group
`rg-<infra>-corda-protocol` and the `<infra>-kubeconfig` Jenkins credential all take the
name in the second column.

| Environment       | Infra name | Notes                                 |
|-------------------|------------|---------------------------------------|
| `devnet-demo`     | `devnet`   |                                       |
| `devnet-devtest`  | `devtest`  | Its cluster carries no `-aks` suffix  |
| `devnet-uat`      | `uat`      | Its cluster carries no `-aks` suffix  |
| `mainnet-preprod` | `preprod`  | In a subscription of its own          |
| `mainnet-prod`    | `prod`     | Its cluster carries no `-aks` suffix  |

Only devnet-demo is provisioned from `infra/terraform` in this repository. The others
come from [corda-protocol-infra](https://github.com/corda/corda-protocol-infra), which also
puts their third-party secrets in Azure Key Vault rather than in the cluster directly.

The Jenkins folder a deploy job sits in decides which environments it offers.
`deploy-all` and `deploy-services` in `Corda-Protocol` deploy the devnet environments and
mainnet-preprod, and their copies in `corda-protocol-prod` deploy mainnet-prod alone. Only the
`corda-protocol-prod` folder holds the `prod-kubeconfig` credential, so no job elsewhere can
reach production. Both folders run the same Jenkinsfiles from `main`.

Two things differ per environment and are worth knowing before reaching for
`kubectl`: the deployed program ids, which change with every `deploy-all` run,
and the values overlay each chart uses (`helm/<chart>/values-<environment>.yaml`).

## What the mainnet environments need that a devnet environment does not

Two steps have no automation behind them, because the keys they need are held outside
Jenkins.

**During a deploy**, `deploy-all` stops at Fund Deploy Authority and prints an
address. Send it the SOL it asks for from the treasury wallet, then release the
build. Whatever the deploy does not spend comes back to that wallet at the end.

**After a deploy**, close the programs the environment ran before it. `deploy-all` does
this for devnet, but closing is signed by the upgrade authority, which is a DFNS wallet
for mainnet-preprod and a Squads multisig for mainnet-prod, and the pipeline can use
neither. Each program holds several SOL of rent, so leaving them is not free.
`.cd/Jenkinsfile.teardown` closes devnet programs only, for the same reason.

## Reading what an environment is running

```bash
./scripts/dump-env-config.sh devnet-uat
```

Prints every service's image, environment, config files and ingress, gathered from
the objects the cluster actually holds rather than pieced together by hand. Services
are discovered from the Helm release label every object carries, so one added to the
deploy pipeline appears here without the script being told about it.

A second argument narrows the output to one service, named as its Helm release.
Naming one that is not installed lists the ones that are.

```bash
./scripts/dump-env-config.sh devnet-devtest curator-backend
```

The cluster is reached with `az aks get-credentials` against the active
subscription, into a kubeconfig that lives and dies with the run, so your own kube
context is left alone. Pass `--kubeconfig <path>` for an environment `az` cannot
reach.

Config files print exactly as the cluster holds them, because each service reads a
different format — the curator backend JSON, the indexers and gateway HOCON — and
each is easiest to read in its own. Secrets are never read, so no secret value can
be printed: what a service takes from one appears as the reference its deployment
declares, naming the secret and key.

## What the last deploy produced

Every address an environment runs on comes from one command, which is where to read
them rather than from a build page that may have been discarded:

```bash
cargo run -q -p protocol-init -- read-addresses --namespace corda-protocol-uat
```

It prints the vault id and PDA, the program ids, the mints and their vault ATAs, the
fee recipient and offramp destination, the oracle instances, and the address of every
role key. vToken identity is stored in its on-chain Metaplex metadata account rather
than reported here.

Two ConfigMaps in the namespace hold the part of that no chain read can give back.
`protocol-deploy-addresses` carries the vault and oracle ids, which are PDA seed
pre-images, the program ids, the custody wallets with their signing windows, the
multisigs proxied instructions are proposed to, and the address of every role key; the
command above composes everything else from those and the vault account, so a value a
config update has moved is reported where it now stands. `protocol-key-addresses`
carries the role addresses alone, and is written earlier — by the keygen phase, before
anything is on chain.

Only public deployment values are published. The keys themselves are Secrets in the same
namespace, generated there and never read back out, so an address is the only thing about
a role key that anything outside the cluster can learn.

The rbac admin is the one key that also exists outside. Handing the vault's admin role to a
multisig needs the outgoing admin to sign a transaction assembled outside the cluster, so the
deploy generates that key on the build agent, archives it on the build, and stores a copy in
the Secret the initialize phase binds the vault with. Until the handover moves the role,
whoever holds the archived key can grant any vault instruction to any address.

## Checking the programs on chain

Every deploy builds its programs with `scripts/build-verifiable.sh`, which builds a commit in a
digest-pinned `solana-verifiable-build` image, so the same commit, program ids and oracle mode
always give the same bytes. The `Build Programs` stage of `deploy-all` logs each program's id,
the length of its binary and the binary's sha256, then the command that rebuilds them:

```bash
git checkout <commit> && ./scripts/build-verifiable.sh --oracle-mode <mode> --program-id vault=<id> ...
```

Running it anywhere with Docker prints the same lengths and hashes. On chain, a program's data
account holds the binary after a 45-byte header, followed by zeros if an upgrade has left the
account larger than the binary. Under `program data on chain:`, the deploy prints each binary's
length and the sha256 of that many bytes from the start of the program's data, and fails unless
the data is the binary followed by zeros. Anyone can compute the same figure independently:

```bash
solana program dump <program id> program.so && head -c <length> program.so | sha256sum
```

## Switching the Multiliquid link

The Redeem box can offer KYC-approved investors a link to Multiliquid's swap app
(PROT-3664). It is off everywhere until public launch. Two investor-UI chart values
control it:

| Value                       | Env var on the pod             | Effect                                                    |
|-----------------------------|--------------------------------|-----------------------------------------------------------|
| `config.multiliquidEnabled` | `PUBLIC_MULTILIQUID_ENABLED`   | `"1"` shows the button. `"paused"` shows it disabled. Anything else hides it. |
| `config.multiliquidSwapUrl` | `PUBLIC_MULTILIQUID_SWAP_URL`  | Where it links. The chart default opens the EPIC → USDC (sell) swap; empty means `https://swap.multiliquid.xyz/`. Must be https, or the button is hidden. |

The app reads both at request time, so a change needs a pod restart but no image
rebuild.

Production only gets switched on once all of these are true:

- the Multiliquid / Metalayer contract is signed;
- EPIC is live on swap.multiliquid.xyz;
- the notice copy has legal sign-off (PROT-3688);
- it's public launch. Redemptions are off in soft launch.

**To switch it on or off as a release**, set `multiliquidEnabled` in
`helm/corda-rr/values-<environment>.yaml`, merge, then deploy that build with
deploy-services (`investor-ui`). The pipeline takes the chart from the commit the image
tag ends in, so the change has to be committed before it can be deployed.

**To switch it off urgently**, for example if Multiliquid's liquidity is unavailable,
change the running deployment. The pods restart and the button is gone once the
rollout finishes:

```bash
kubectl -n corda-protocol-<infra> set env deployment/corda-rr-corda-rr PUBLIC_MULTILIQUID_ENABLED=0
```

Then commit the same change to the values file. Otherwise the next deploy switches the
link back on.

**To pause it**, for example while Metalayer is paused or its daily liquidity has run
out, set `PUBLIC_MULTILIQUID_ENABLED=paused` the same way. The Redeem box keeps the
option but disables it, with a line saying standard redemption isn't affected, so
investors aren't left wondering where it went. Set it back to `1` to resume.

## Switching the Loopscale link

The vault page can link KYC-approved investors to the EPIC vault on Loopscale's own UI
(PROT-3682). Two investor-UI chart values control it:

| Value                       | Env var on the pod             | Effect                                                    |
|-----------------------------|--------------------------------|-----------------------------------------------------------|
| `config.loopscaleEnabled`   | `PUBLIC_LOOPSCALE_ENABLED`     | `"1"` shows the link. Anything else hides it.             |
| `config.loopscaleVaultUrl`  | `PUBLIC_LOOPSCALE_VAULT_URL`   | Where it links. Empty means `https://app.loopscale.com/loops/epic-usdc/`. Must be https, or the link is hidden. |

Until Loopscale creates the vault there is no vault page, so the link goes to
Loopscale's app. Once the page exists, set `loopscaleVaultUrl` to it; no release
is needed. Production only gets switched on once the vault is live on Loopscale and
the notice copy has legal sign-off.

Switch it on or off the same way as the Multiliquid link: set `loopscaleEnabled` in
`helm/corda-rr/values-<environment>.yaml` and deploy, or, urgently, change it on the
running deployment and then commit the same change:

```bash
kubectl -n corda-protocol-<infra> set env deployment/corda-rr-corda-rr PUBLIC_LOOPSCALE_ENABLED=0
```

## Diagnosing a namespace that will not come up

`dump-env-config.sh` says what a service was *told*; for what it is *doing* — pod
status, recent events, describes and logs — use:

```bash
./scripts/dump-k8s-diagnostics.sh corda-protocol-uat
```
