# Curator Backend

Rust/Axum backend for the curator UI. It forwards the UI's reads to the indexer and the
investor backend, builds the transactions for every RBAC-proxied vault instruction for a
curator's wallet to sign, and handles the KYC webhooks that whitelist investors. It is
stateless apart from login sessions. Who may call what is covered in
[docs/CURATOR_ACCESS_CONTROL.md](../../../docs/CURATOR_ACCESS_CONTROL.md).

The backend never signs a vault operation for a caller. It signs only as the fee payer, as
the nonce authority, with the whitelist key the KYC webhook uses, and with the keys that
write to the oracle wrappers.

## Running it

```bash
npm run local-curator-backend
```

That runs `scripts/run-curator-backend-localnet.sh`, which renders a config file from the env
vars `--help` lists, reading `apps/curator-ui/backend/.env` when present. With a config file
of your own:

```bash
CURATOR_BACKEND_CONFIG_PATH=config.json cargo run -p curator-backend
```

The backend reads the chain at startup and refuses to start without a reachable validator.

For the Docker image, build from the repo root once `target/idl/*.json` exists. A
`--build-arg BUILD_VERSION=<version>` becomes the `version` `/healthz` reports.

```bash
./scripts/build-idls.sh --oracle-mode local
docker build -f apps/curator-ui/backend/Dockerfile -t curator-backend .
```

## Configuration

The backend reads one JSON file, named by `CURATOR_BACKEND_CONFIG_PATH`, plus the env vars
below for anything secret. [`config.example.json`](./config.example.json) is a complete
example, and a test parses it.

In a deployment the [curator-backend chart](../../../helm/curator-backend) renders both, so
the meaning and default of every deployable setting is documented once, in its
[`values.yaml`](../../../helm/curator-backend/values.yaml). The tables here map each field to
the value that sets it, and only describe fields a deployment does not set by hand.

### Config file

| Field                                                              | Required                              | Set by the chart from                                             |
|--------------------------------------------------------------------|---------------------------------------|-------------------------------------------------------------------|
| `indexer_base_url`, `vault_base_url`                               | yes                                   | `config.indexerBaseUrl`, `config.vaultBaseUrl`                    |
| `public_solana_rpc_url`                                            | no                                    | `config.publicSolanaRpcUrl`                                       |
| `vault_program_id`, `rbac_program_id`, `oracle_wrapper_program_id` | yes                                   | `protocol-deploy-addresses`, or the `config.*ProgramId` overrides |
| `http_port`, `allowed_origins`                                     | no                                    | `config.httpPort`, `config.allowedOrigins`                        |
| `bind_host`                                                        | no                                    | not set; defaults to `0.0.0.0`                                    |
| `privy`                                                            | no                                    | `config.privyAppId`, `config.privyClientId`                       |
| `investor_privy`                                                   | no                                    | `investorPrivy`                                                   |
| `entra`                                                            | no                                    | `entra`                                                           |
| `chainlink`                                                        | no                                    | `chainlink`                                                       |
| `custody_wallets`                                                  | with any grant to a custody wallet    | `signing.custodyWallets`; see [Signers](#signers)                 |
| `payer_keypair_path`                                               | yes                                   | `signing.payer`                                                   |
| `test_cutoff_interval_minutes`                                     | no                                    | `config.testCutoffIntervalMinutes`                                |
| `nonce_authority_keypair_path`                                     | yes                                   | `signing.nonceAuthority`                                          |
| `vtoken_whitelist_keypair_path`                                    | yes                                   | `signing.vtokenWhitelist`                                         |
| `squads`                                                           | with any grant to a multisig          | `signing.squads`; see [Signers](#signers)                         |
| `vaults`                                                           | exactly one entry                     | see below                                                         |

Each `vaults[]` entry:

| Field                             | Required | Set by the chart from                                         |
|-----------------------------------|----------|---------------------------------------------------------------|
| `vault_id`                        | yes      | `protocol-deploy-addresses`, or the `config.vaultId` override |
| `address_field_paths`             | no       | `config.addressFieldPaths`                                    |
| `local_oracle_admin_keypair_path` | no       | `localOracle`                                                 |

### Env vars

| Env var                                                      | Required         | Set by the chart from                                                                                                              |
|--------------------------------------------------------------|------------------|------------------------------------------------------------------------------------------------------------------------------------|
| `CURATOR_BACKEND_CONFIG_PATH`                                | yes              | the rendered ConfigMap                                                                                                             |
| `SOLANA_RPC_URL`                                             | yes              | `solana.cluster`. The endpoint this backend reads and submits through, which carries an API key, so it is never in the config file |
| `CURATOR_SCREENING_GATEWAY_URL`                              | yes              | `config.screeningGatewayUrl`                                                                                                       |
| `CURATOR_ENTRA_CLIENT_SECRET`                                | with `entra`     | `entra.secretName`                                                                                                                 |
| `CHAINLINK_API_KEY`, `CHAINLINK_API_SECRET`                  | with `chainlink` | `chainlink.secretName`                                                                                                             |
| `INVESTOR_PRIVY_APP_SECRET`, `INVESTOR_PRIVY_WEBHOOK_SECRET` | no               | `investorPrivy.secretName`                                                                                                         |
| `INVESTOR_SUMSUB_WEBHOOK_SECRET`                             | no               | `sumsub.secretName`                                                                                                                |
| `INVESTOR_RECORDS_DATABASE_{HOST,PORT,NAME,USER,PASSWORD,SSLMODE}` | yes | `database.*`; the password from `database.passwordSecretName`. Required: the backend refuses to start without a reachable database. Locally: `scripts/run-investor-records-localnet.sh`, whose values `run-curator-backend-localnet.sh` defaults to. |
| `CURATOR_POSTHOG_KEY`, `CURATOR_POSTHOG_HOST`                | no               | `config.posthogKey`, `config.posthogHost`. The Sumsub webhook reports each KYC outcome to PostHog; unset sends nothing              |

A config block and the secret that goes with it are required together, so a half-configured
integration fails at startup. A webhook whose secret is unset answers 503.

The DB-backed tests (`routes::webhooks::records_tests`) need a Docker daemon: `cargo nextest
run --profile database -p curator-backend`; `--profile backends` skips them.

### Signers

The backend works out how to sign each RBAC-proxied instruction from the address the vault
authority's `permissions` table grants it to, read on every `prepare`, so a grant change takes
effect on the next one. protocol-init makes the first grants, from `initialize.custodiedSigners` and
`initialize.squadsSigners` in `helm/protocol-init/values-<environment>.yaml`, and the rbac admin
changes them from then on.

| Granted to                          | Signer    | Who signs                                                                                 | Built against      | Valid for                     |
|-------------------------------------|-----------|-------------------------------------------------------------------------------------------|--------------------|-------------------------------|
| the default key                     | —         | nobody, and `prepare` refuses it                                                          | —                  | —                             |
| the vToken whitelist key            | `local`   | the backend, with the mounted key, and submits it                                         | a recent blockhash | the blockhash                 |
| a wallet in `custody_wallets`       | `custody` | that wallet, outside the cluster                                                          | a durable nonce    | the wallet's window           |
| the vault of a multisig in `squads` | `squads`  | `proposer` opens a SquadsV4 proposal, which members approve and execute in the Squads app | a durable nonce    | the vault authority's ceiling |

An address on the ed25519 curve is taken for a wallet, and any other for a multisig's vault. A
grant to anything else is refused: a wallet missing from `custody_wallets`, or a vault no
`squads` entry derives. The two whitelist instructions must be
granted to the whitelist key, and nothing else may be, because the KYC webhook signs them with
nobody in the loop.

A `custody` signer's window comes from its wallet's entry in the top-level `custody_wallets`
list, which the chart renders from `signing.custodyWallets`, so every instruction granted to one
wallet shares its window. List a wallet before granting it anything:

```json
"custody_wallets": [
  { "address": "Cust…", "durable_nonce_ttl_minutes": 240 }
]
```

A `squads` signer's proposer comes from its multisig's entry in the top-level `squads` list,
which the chart renders from `signing.squads`. `vault_index` picks the vault that holds the rbac
grants, and `proposer` is the wallet that opens proposals on the multisig:

```json
"squads": [
  { "multisig": "Squad…", "vault_index": 0, "proposer": "Prop…" }
]
```

## Signing

### The protocol payer

The payer pays the fee and rent of every transaction this backend builds or submits, so no
operator, custody wallet or multisig member needs SOL. `GET /api/curator/config` reports it
as `backendSigningPayerAddress`, which is the balance to watch. Every operation that closes a
proposal or snapshot also carries rbac's `reclaim_rent`, so pointing the vault authority's
`rent_destination` at the payer returns that rent as the accounts close. The payer must not be
a custody wallet or a proposer, because the backend holds its key.

### Validity windows

The rbac program requires an `expires_at` on every proxied call and rejects one dated
further ahead than the vault authority's `expiry_window_seconds`, set by protocol-init's
`initialize.expiryWindowMinutes`. What the backend writes depends on what else bounds the
transaction:

- A `local` transaction expires with its blockhash, after about 150 slots (~30s), so it
  takes a 5-minute placeholder.
- A `custody` transaction is built against a durable nonce, which never expires, so its
  wallet's `durable_nonce_ttl_minutes` in `custody_wallets` is the only bound, and also how
  long an approved but unlanded transaction can still land. Choosing it is covered in
  `helm/curator-backend/values.yaml`.
- A `squads` operation is checked when the proposal executes, after every approval, so it
  takes the whole ceiling.

`expires_at` uses on-chain time. Startup and `prepare` refuse a window that does not fit the
ceiling, as listed in [Startup checks](#startup-checks) and [Prepare checks](#prepare-checks),
so raise the ceiling before widening a window, and narrow windows before lowering it.

### Durable nonces

Every `custody` and `squads` transaction starts with `AdvanceNonceAccount` and uses the
account's stored nonce in place of a blockhash. That keeps it landable while approvers take
their time, and lands it at most once. The backend co-signs the advance with the nonce
authority, a key whose only use is advancing nonces. It must not be a custody address or a
proposer, because the authority can also withdraw the account's rent or reassign it.

The backend creates the accounts itself, one per vault and instruction, because two
transactions built on one nonce void each other. Each address is
`create_with_seed(payer, seed, system_program)`, where the seed is the first 32 hex
characters of SHA-256 over `curator-backend`, the nonce authority's pubkey, the vault and the
instruction's one-byte discriminator. The first `prepare` for an instruction creates its
account, funded by the payer, and a request that loses the race to create it reads the
winner's. Every `prepare` checks the account answers to the configured authority.

The tag keeps these addresses apart from accounts other services derive from the shared
payer. Because the authority is in the seed, a new nonce authority gets new accounts, and the
old ones stay on chain until the old key withdraws their rent.

### Squads

A `squads` instruction becomes `vault_transaction_create` plus `proposal_create`, with the
proxied call stored inside the proposal. rbac grants the instruction to the multisig's vault
PDA, which executes it, not to the `proposer`. `prepare` returns a `squadsProposal` block,
`{multisig, vaultIndex, transactionIndex, proposal, threshold}`, which is the only handle on
the proposal, and `GET /api/curator/squads/proposal?multisig=&transaction_index=` reads its
state back.

A proposal takes the multisig's next transaction index, so one opened on the same multisig
first makes it fail to land, and it has to be prepared and approved again. A proposal also
carries the operation's accounts twice, so a settlement with its oracle accounts is too large
to go through one.

### Startup checks

The backend reads the chain before serving, and refuses to start when:

- an instruction is granted to an address it cannot sign for, as listed in [Signers](#signers);
- a multisig holding a grant is missing, its `proposer` is not a member with `Initiate`, or its
  time lock is not shorter than the ceiling;
- a custody wallet holding a grant has a window wider than the vault authority's ceiling, or a
  multisig holds a grant on an authority with no ceiling.

`prepare` works these out again, so a change made on chain after startup takes effect, or is
refused, there.

### Prepare checks

`prepare` reads the instruction's grant and the vault authority's ceiling, and for a `squads`
signer also the multisig. It answers 400 for an instruction granted to nobody, and 409, naming the
instruction and the reason, when:

- the grant is to an address the backend cannot sign for, as listed in [Signers](#signers);
- a custody window is wider than the ceiling, or a `squads` signer's authority has no
  ceiling, as in [Validity windows](#validity-windows);
- the vault authority or multisig is missing or is some other account, or `proposer` is not
  a member with `Initiate`;
- the multisig's time lock is not shorter than the ceiling, so an approved proposal would
  expire before it could execute.

A refusal blocks only that instruction, and the next `prepare` sees a fix made on chain
without a restart. It also answers 400 when `walletAddress` is not the custody wallet the
instruction is granted to or, for a `squads` signer, the `proposer`.

## Endpoints

[`src/routes/mod.rs`](./src/routes/mod.rs) has the full list.

- `GET /healthz` returns `{status, service, version}`.
- `GET /api/curator/config` gives the UI its runtime settings: the public RPC, program ids,
  vault, Privy app, the whitelist and payer addresses, the settlement cut-off interval when
  one is set, and a `squads` block keyed by instruction with
  `{multisig, vaultIndex, vault, proposer, threshold}` for each one routed through a
  multisig. It answers 502 when the vault authority cannot be read.
- `POST /api/curator/transactions/proxy/<operation>/prepare`, one per proxied operation bar
  the two whitelist instructions, returns a transaction already signed by the payer, and by
  the nonce authority where it uses a durable nonce, for the granted wallet to sign. It is
  the only way to drive a proxied instruction. Priority fees follow the
  [priority fee policy](../../../packages/solana-priority-fees/README.md).
- `POST /api/curator/oracle/refresh` pushes a Chainlink report to the oracle wrapper, and
  answers 503 without `chainlink`. `POST /api/curator/local/oracle-price` sets a local-mode
  price, and answers 503 without `local_oracle_admin_keypair_path`.
- `/api/webhooks/privy` and `/api/webhooks/sumsub` take the KYC events that screen an
  investor's wallets through the screening gateway and whitelist them. The Privy app must
  send `user.linked_account` and `user.unlinked_account`: the second drops the unlinked
  wallet from the whitelist.
- `/api/auth/*` is the Entra sign-in flow.
- The other `GET /api/curator/*` routes and `POST /api/curator/actions` are forwarded to
  `indexer_base_url` or `vault_base_url`.
