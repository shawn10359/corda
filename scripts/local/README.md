# Local deploy config

The `scripts/local/local-*.sh` tooling reads its configuration from a `KEY=VALUE`
config file. This table documents what each key is used by.

## Usage

```bash
cp scripts/local/example.config scripts/local/local.config   # once; fill in real values
./scripts/local/local-deploy.sh        # uses local.config by default; ends with the end-to-end check
./scripts/local/local-teardown.sh      # tear down
```

- Every `local-*.sh` script takes an **optional positional path** to the config
  file and defaults to `local.config` (relative paths resolve against the repo
  root): `./scripts/local/local-deploy.sh path/to/other.config`.
- `local.config` is **git-ignored** (it holds secrets); `example.config` is
  checked in as the template.
- The file is **`KEY=VALUE` lines** — blank lines and `#`-comments are ignored,
  and a value may be optionally wrapped in double quotes. `deployment/common.sh`'s
  `load_config` parses it and exports each key as an environment variable.
- File paths are **relative to the repo root** — the `local-*` scripts run from
  there.
- `.keys/` is **not** configured here either: it holds only this machine's own
  keypairs — `scripts/keys.sh`'s test wallets, the throwaway authorities a deploy
  mints, and the simulated investor. A role key generated in the cluster is never
  copied there; `role_keypair` takes it from its Secret for the length of the one
  command that signs with it.
- The throwaway Postgres credentials are **not** keys here either:
  `deployment/test-stack.sh` creates that database and tells the indexers to connect to it,
  so it names the user in the one place both facts live.
- The three program IDs are **not** keys here: `deployment/common.sh`'s `program_id`
  reads them from the checked-in `target/deploy/<program>-keypair.json`, the same
  keypairs the programs are built under, so they cannot drift from the deployed
  `.so` files.
- CI (the Jenkins smoke test) does **not** use these files — it passes the same
  variables through the environment. The generic `deploy-protocol.sh`,
  `test-stack.sh` and `verify-deploy.sh` read from the env; the `local-*` wrappers load
  the config.

## Keys in `example.config` (the minimal investor-gateway set)

| Key | Required | Used by |
|-----|----------|---------|
| `NAMESPACE` | yes | Kubernetes namespace the local scripts deploy into / tear down. CI overrides it per-run (e.g. a smoke-test namespace); the local default `corda-protocol-local` is fine. |
| `HYPERNATIVE_CLIENT_ID` | yes | Runtime: investor-gateway (helm value `gateway.hypernative.clientId`). Your own key — a real environment's is in its values overlay instead. |
| `HYPERNATIVE_CLIENT_SECRET` | yes | Runtime: investor-gateway, mounted via the k8s Secret `investor-gateway-hypernative`. |
| `HYPERNATIVE_SCREENER_POLICY_ID` | yes | Runtime: investor-gateway (helm value `gateway.hypernative.screenerPolicyId`). Defaulted in `example.config` to the policy CI screens against. |
| `VALIDATOR_MODE` | yes | Where the validator runs: `host` for `solana-test-validator` on this machine, `in-cluster` for the `helm/test-validator` pod. `local-deploy.sh`, `local-build-images.sh` and `local-teardown.sh` read it straight from the config and fail without it. A deploy driven by `deploy-protocol.sh` or `test-stack.sh` instead reads `deployment/params/local.sh`, which defaults it to `host`. |
