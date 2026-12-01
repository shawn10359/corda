# Chainlink oracle watcher

A command line tool that listens to a Chainlink Data Streams websocket and pushes a report to an
on-chain oracle wrapper whenever the price changes.

It is the continuous counterpart to the curator backend's `POST /api/curator/oracle/refresh`, which
pulls a single report on demand, immediately before a price-sensitive transaction is submitted. Both
write the same feeds through the same instruction; the wrapper takes any funded signer, since the
push constrains no admin.

The watcher is configured with a vault, given by `--vault-program` and `--vault-id`. When it starts,
it reads the vault account to find the oracle wrapper for the price selected by `--oracle`. It then
reads that wrapper to find the Data Streams feed to subscribe to, the feed's report version and the
program to send reports to.

The watcher reads the vault only at startup. If `update_vault_config` points the vault at a different
wrapper, restart the watcher to pick up the change.

The watcher can only push reports to a wrapper in Chainlink stream cache mode, so it exits at startup
if the vault's wrapper is in any other mode. An environment does not need the watcher if its
`helm/protocol-init/values-<environment>.yaml` sets the watched oracle's `mode` to anything other than
`chainlinkcache`.

## Environment

- `API_KEY` — Chainlink API key. Required, and only readable from the environment.
- `API_SECRET` — Chainlink API secret. Same.
- `SOLANA_RPC_URL` — optional, equivalent to `--rpc-url`. Read from the environment so a keyed
  endpoint can come from a Secret instead of the pod spec, where anyone who can read the Deployment
  can read the key.

## Command line

`--vault-program` and `--vault-id` locate the vault, and `--oracle` picks which of its two prices to
keep fresh. `--keypair` defaults to a path under the invoking user's home directory, so pass it
explicitly anywhere real.

``` shell
Usage: chainlink-watcher [OPTIONS] --vault-program <VAULT_PROGRAM> --vault-id <VAULT_ID> --oracle <ORACLE>

Options:
      --vault-program <VAULT_PROGRAM>
      --vault-id <VAULT_ID>
      --oracle <ORACLE>        [possible values: vtoken, stablecoin]
  -v, --verbose
  -n, --network <NETWORK>      [default: devnet]
  -k, --keypair <KEYPAIR>      [default: $HOME/.config/solana/id.json]
  -u, --rpc-url <RPC_URL>      [env: SOLANA_RPC_URL]
  -h, --help
  -V, --version
```

## Building

`./scripts/build-idls.sh` must have run first: this crate binds the oracle wrapper IDL, and
`program-clients` fails to compile without it.

## Deploying

`helm/chainlink-watcher`, deployed by `./deployment/deploy-services.sh chainlink-watcher` and part
of `SERVICE=all`. Which environments get a release is not the pipeline's to decide: the script
installs one only where `helm/protocol-init/values-<environment>.yaml` puts the watched oracle in
`chainlinkcache` mode, and uninstalls it everywhere else, because a wrapper in any other mode
rejects every report.

### Known operational edges

- A failed push exits the process, so a persistent condition — a fee shortfall, a wrapper in the
  wrong mode — is a CrashLoopBackOff, and `helm --wait` reports a timeout rather than the cause.
  Read the pod logs first.
- A failed websocket read only warns and loops, so a wedged stream leaves the process alive and
  looking healthy with no reports flowing. There is no probe that would catch it.
- Logs are plain text at a fixed INFO level; `RUST_LOG` has no effect, so this pod's output does not
  match the backends' structured JSON.
