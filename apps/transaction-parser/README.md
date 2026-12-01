# Transaction Parser

One Rust executable that serves a local HTML page for inspecting Solana
transactions before signing. Paste a complete transaction in **base64, base58,
or hex**; the bundled Vault, RBAC, and Squads v4 IDLs decode its instructions,
arguments, account addresses, and required signers. Squads proposals also show
the instructions they propose, decoded like any other instruction.

Click any address in the report to open it in Solana Explorer in a new tab,
including addresses inside instruction values and requested settings.
Explorer links use the build's network (Mainnet unless built otherwise). With
signature lookup enabled, the **Network** selector chooses the network instead.

The page, styles, form script, branding assets, and IDLs are compiled into the
executable. Running it needs no Node.js, frontend build, Anchor installation,
database, wallet, or files beside the binary. Transaction decoding is offline.
Optional transaction-signature lookup is described below.

## Run locally

From the repository root:

```sh
# Once on a fresh checkout, or after changing contracts:
./scripts/build-idls.sh --oracle-mode local

cargo run --locked -p transaction-parser
```

If `target/idl/rbac.json` and `target/idl/vault.json` are already generated,
skip the program build. The parser embeds those files at compile time; IDL
JSON is not committed to Git.

Open **http://127.0.0.1:3000**, paste the transaction, and select **Inspect
transaction**. The encoding is detected automatically. Whitespace, `0x`/`0X`
hex prefixes, and padded or unpadded base64 are accepted. Stop with Ctrl+C.

For a distributable binary:

```sh
cargo build --release --locked -p transaction-parser
./target/release/transaction-parser
```

Copy `target/release/transaction-parser` to any directory and run it there.
Jenkins also retains `target/release/transaction-parser` as a downloadable
Linux x86_64 artifact; run `chmod +x transaction-parser` after downloading it.
Build on the operating system and architecture you intend to distribute for;
a macOS executable is not a Linux executable. Building requires a native linker
and downloaded Cargo dependencies; running the binary does not require Rust.

`transaction-parser --help` lists local configuration, `--version` reports
the build identity, and `--manifest` prints the embedded deployment and IDL hashes.
If port 3000 is occupied:

```sh
TRANSACTION_PARSER_HTTP_PORT=3001 ./target/release/transaction-parser
```

For a quick check, paste the contents of
[`examples/update-vault-config.base64`](examples/update-vault-config.base64).
It should show `update_vault_config`, an entry fee of **100 bps (1.00%)**, all
decoded arguments including `expires_at`, and four accounts. This is a
synthetic fixture with placeholder signatures and a zero expiry, for inspection
only.

[`examples/update-vault-config-v1.base64`](examples/update-vault-config-v1.base64)
shows the same change in a **4,096-byte v1 transaction**, with a 1,000-lamport
priority fee and a Memo instruction for padding. It is also a synthetic,
unsigned inspection example.

[`examples/squads-proposal.base64`](examples/squads-proposal.base64) is the
proposal transaction from the curator flow. It has two instructions:
`vault_transaction_create`, which stores the 100 bps entry-fee
`update_vault_config` from `update-vault-config.base64` with vault 0 of a
multisig as its authority, and `proposal_create`, which opens the vote on it.
The report shows which vault address will sign the change when the proposal
executes, and lists the decoded `update_vault_config` under **Proposed
instructions**. Like the other examples, it is synthetic and unsigned.
`tests/squads.rs` builds the same transaction and checks that this file matches
it.

## What the report means

- Instructions match the bundled Vault/RBAC schemas by discriminator, argument
  data, and account layout. Deployment program addresses in IDLs are ignored,
  so a transaction decodes the same way whichever deployment's program address
  it was sent to. Squads
  instructions are matched by Squads' program address instead (see below).
  At least one instruction must match a bundled schema. The Oracle Wrapper IDL
  is not included.
- Legacy, version-0, and version-1 transactions are supported. Legacy/v0 are
  limited to **1,232 bytes**; v1 supports **4,096 bytes**. The text input permits
  12 KiB to fit hex with spaces, prefixes, or line breaks. Instruction data alone and
  unsigned message bytes without transaction signature slots are not complete
  transactions. Zero-filled signature slots are accepted; signature counts
  must match the message header.
- V1 uses inline addresses and moves signatures to the end of the wire format.
  Its priority fee, compute unit limit, account data limit, and heap size are
  shown from the header. Omitted fields show their defaults. The priority fee
  is an absolute number of lamports, separate from any recorded total network
  fee. Compute-budget instructions do not set these values in v1.
- Summaries highlight supported Vault actions. **Every decoded argument and
  supplied account is also shown**, including expiry, oracle changes, and
  optional fee-recipient/offramp accounts. Extra Solana instructions retain
  their program addresses, accounts, and raw data for inspection. The System
  Program's `AdvanceNonceAccount` is labeled with its nonce account, sysvar,
  and authority. Compute Budget Program instructions show the heap size,
  compute unit limit, compute unit price (micro-lamports per CU), or account
  data limit they request. Other supporting instruction effects are not
  decoded.
- Token amounts are exact integer base units from the instruction. The report
  does not infer token decimals or calculate amounts from current accounts.
- Instruction, argument, account, and nested field names retain their exact IDL
  spelling so they can be copied into a code or JSON search.
- Missing required accounts, unresolved lookup-table addresses, unknown
  discriminators, and malformed/trailing instruction data produce an incomplete
  decode. Such instructions never receive a summary.
- Signer and writable flags come from the transaction message. The report does
  not verify signatures, validate account ownership or PDA constraints, simulate execution, or
  establish that signing is safe. Raw bytes alone also do not establish the
  network or whether the transaction was submitted.

## Squads multisig transactions

Squads v4 (`SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf`, the same address on
every cluster) is decoded with the IDL checked in at
[`packages/program-clients/idls/squads_multisig.json`](../../packages/program-clients/idls/squads_multisig.json).
Every Squads instruction gets a summary: creating multisigs and proposals,
votes, execution, configuration changes, spending limits, batches, transaction
buffers, and closing accounts. Summaries lead with the multisig, proposal, and
member involved.

- **Proposals carry their instructions.** `vault_transaction_create`,
  `batch_add_transaction`, and a complete `transaction_buffer_create` contain the
  proposed instructions as Squads-encoded bytes. They are decoded with the same
  schemas and summaries as top-level instructions and listed under **Proposed
  instructions**, numbered `2.1`, `2.2`, …. A proposal that proposes another
  multisig's vote nests the same way, up to three levels. An unreadable message,
  or a proposed Vault/RBAC instruction that does not fully decode, is a
  validation error: approving it would approve contents nobody reviewed.
- **Executes as** is the vault address derived from the multisig and
  `vault_index`, which is the address that needs any RBAC permission the
  proposed instructions use. Signers in the proposal other than that vault are
  listed separately; they must be either ephemeral signer PDAs or top-level
  execution transaction co-signers.
- Proposed accounts loaded from address lookup tables are shown by table and
  entry, and are unresolved: the tables are not read.
- `vault_transaction_execute`, `batch_execute_transaction`,
  `config_transaction_execute`, and `vault_transaction_create_from_buffer`
  replay instructions already stored on-chain. Those are not in the transaction,
  so the report says so instead of showing them. Inspect the transaction that
  created the proposal, or the buffer writes, to review them.
- Configuration proposals list each change: added members with their
  permissions (Initiate, Vote, Execute), removals, threshold, time lock,
  spending limits, and rent collector.

## Schema matching

No program addresses or deployment profiles are needed. The parser compares
instruction data with the Vault and RBAC IDLs. When discriminators overlap, it chooses
only a schema that fully decodes the arguments and has all required account
positions. If several fit, it compares required signer/writable positions and
fixed native program/sysvar addresses with the transaction message. This
distinguishes, for example, RBAC `seal_snapshot` from Vault
`create_redemption_snapshot`, which share a discriminator and argument size.
Deployment-specific account addresses are not used. If several candidates still
fit, the instruction stays ambiguous and gets no summary. Native and supporting
Solana programs are excluded from this matching. The Squads schema is pinned to
the Squads program: it never decodes another program's data, and Vault/RBAC
one-byte tags are never tried against Squads instructions.
The actual invoked program and account addresses remain visible in the report.
Schema matching does not verify program identity or deployed code.

The header and browser title identify the build deployment (for example,
`devnet-uat`). Ordinary local builds show `Local`. The footer exposes the embedded
IDL hashes. Editing the transaction or lookup options hides the previous report
until **Inspect transaction** is clicked.

## Optional transaction-signature lookup

Enable the feature at startup:

```sh
TRANSACTION_PARSER_RPC_ENABLED=true ./target/release/transaction-parser
```

The page starts offline. Turn on **Look up transaction signature**, then paste a
base58 signature. Enter an **RPC URL** or leave it blank to use the selected
network's public endpoint (Mainnet by default). HTTP and HTTPS providers are
supported, including local validators and API keys in the URL path/query.

The server fetches the confirmed transaction with `getTransaction`, then decodes
its bytes through the same parser used for pasted transactions. The response also
supplies lookup-table addresses, execution status, fees, and SOL balance changes.
Pasting complete transaction bytes makes no RPC requests, even with lookup enabled.
Turning the switch off makes no RPC requests for any input.

This version does not read current Vault, proposal, snapshot, or mint accounts.
Configuration summaries show requested values from the transaction; off-ramp
estimates and snapshot projections are outside its scope. The selected network
controls the default endpoint and Explorer links; a custom endpoint must match
that selection. Transaction bytes do not establish a network.

RPC requests run from the parser server, use bounded responses and connection/
request timeouts, and do not follow redirects. URLs are limited to 2,048 bytes;
embedded username/password credentials and fragments are rejected. The URL is
preserved in the submitted form for editing, without browser storage or logging;
errors omit provider URLs and messages that could expose API keys. The server
cannot sign or submit transactions.

## Code map

```text
GET / → HTML form
POST /parse → input mode → transaction bytes → message checks
            → IDL discriminator + Borsh decode → contract summaries → HTML
            ↑ optional signature lookup supplies bytes and recorded metadata
```

| File | Responsibility |
| --- | --- |
| `src/main.rs` | CLI help, startup, embedded IDL loading, and server lifetime. |
| `src/config.rs` | Listener settings and HTTP host/origin boundaries. |
| `src/server.rs` | HTTP routes, embedded assets, and bounded form extraction. |
| `src/views.rs`, `src/style.css` | Server-rendered HTML and embedded styles. |
| `src/form.js` | Toggles RPC controls and hides stale results when inputs change. |
| `assets/` | Corda logo from curator-ui; icon and Delight font from corda-rr. Served locally from the executable. |
| `src/lib.rs` | Public API and input/RPC orchestration. |
| `src/transaction.rs` | Pure encoding, Solana message, and instruction parsing. |
| `src/idl.rs` | Embedded registry, account order, and bounded IDL type decoder. |
| `src/solana.rs` | Stable native program identities shared by the decoder and schema matcher. |
| `src/squads.rs` | Squads program identity, proposed-message decoding, and vault address derivation. |
| `src/briefs.rs` | Contract summaries of the arguments and accounts in the transaction. |
| `src/model.rs`, `src/formatting.rs` | Report types and display formatting. |
| `src/rpc.rs` | Optional read-only network access. |
| `tests/snapshots.rs` | Deposit/redemption schema-collision regressions. |
| `tests/squads.rs` | Squads proposals, votes, execution, config changes, and nesting. |
| `tests/http.rs` | Launches the executable in an empty directory and checks the form flow. |

The generic decoder does not depend on the compiled on-chain programs.
Contract-specific summaries are keyed by schema name and instruction name.
Adding a summary must never hide the underlying arguments or account changes.
Solana's SDK handles wire decoding and structural checks using `wincode`; there
is no custom v1 wire decoder. The newer SDK is scoped to this app. The protocol
format and size limits are documented in
[SIMD-0385](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0385-transaction-v1.md).

### Review guide

1. Start with `parse_serialized` in `lib.rs`: `transaction.rs` decodes the wire
   format and `idl.rs` matches instructions and decodes their arguments. The
   selected schema, decoded arguments, and account layout stay together.
2. `briefs.rs` summarizes supported instructions using only their decoded
   arguments and accounts. Every underlying value remains visible in the report.
3. `parse_input_with_rpc` adds signature lookup through `rpc.rs`. Its fetched
   bytes go through `parse_serialized`; there is no account-read or execution plan.
4. `views.rs` renders the report and preserves the exact IDL identifiers.

## IDLs and verification

The source of the schemas is the same program build used elsewhere in this
repository: [`scripts/build-idls.sh`](../../scripts/build-idls.sh)
generates `target/idl/*.json` before Jenkins builds the consumers.

- Rust clients in `packages/program-clients` and `packages/test-support` bind
  the Vault/RBAC files through symlinks into `target/idl`.
- The investor UI's
  [`idl-contract.test.ts`](../corda-rr/src/lib/chain/idl-contract.test.ts)
  checks its instruction constants and account layouts against those files.
- Deployment publishes the IDLs from its program build for `protocol-init`
  to compare with its compiled interface.

The parser reads `target/idl/rbac.json` and `target/idl/vault.json` directly and
embeds them via Cargo's `OUT_DIR`. The Squads IDL is a checked-in third-party
interface, embedded from `packages/program-clients/idls/` in every build. These generated files are Git-ignored; there
are no separate parser copies to synchronize. `build.rs` checks schema names and
embeds the original JSON bytes; it ignores program-address metadata. Schema
loading and offline decoding do not require a deployment address or RPC.
Missing IDL files produce a build error with generation instructions.

Regular CI builds the programs before checking and packaging the parser as a
downloadable standalone binary. Its embedded schemas work across deployments;
deployment does not rebuild the inspector. CI does not build or publish a parser
Docker image.

For IDL-only regeneration after changing contracts, use dependency order:

```sh
anchor idl build -p vault -o target/idl/vault.json -- --lib
anchor idl build -p rbac -o target/idl/rbac.json -- --lib
cargo fmt -p transaction-parser --check
cargo clippy -p transaction-parser --all-targets --no-deps --locked -- -D warnings
cargo test -p transaction-parser --locked
```

IDL generation requires the Anchor/Solana versions in `Anchor.toml`.
The footer and `GET /healthz` expose the binary version, commit,
and SHA-256 hashes of the embedded IDLs. `BUILD_VERSION` and `GIT_COMMIT` can be
set at build time by CI.

For a deployment-specific binary, use the IDLs from that deployment's program
build:

```sh
./scripts/build-transaction-parser.sh devnet-devtest devnet target/idl
./target/transaction-inspector/transaction-parser
```

The output directory contains the native executable, `manifest.json`, and
`SHA256SUMS`. The build script passes `TRANSACTION_PARSER_IDL_DIR`,
`TRANSACTION_PARSER_DEPLOYMENT_NAME`, and `TRANSACTION_PARSER_NETWORK` to Cargo.
These are **build-time** settings. Cargo embeds those IDLs via `OUT_DIR`; no
IDL files or configuration files are needed beside the resulting executable.

`deploy-all` archives its actual Vault/RBAC IDLs after publishing them. Download
those artifacts for an optional manual build with the script above; the ordinary
CI binary embeds the schemas from CI's program build and matches instructions
independently of deployment-specific program addresses. Its Explorer links use
Mainnet; with signature lookup enabled, select the transaction's network instead.

The test suite covers decoding, malformed input, optional account changes,
versioned transactions, all three encodings, and the standalone HTTP flow.
Mock RPC tests exercise custom endpoints, offline/startup gating, signature
lookups, and the absence of account reads without depending on a live provider.
Captured devnet transactions replay 14 instruction types against their execution
logs in all three encodings, using the same matching path across deployments.
Their truncated and mutated forms exercise the decoder without RPC. See
[fixture provenance](tests/fixtures/README.md).
Native verification, loader, and supporting Solana instructions are excluded from
Vault/RBAC schema inference. A
`cargo-fuzz` target is available in `fuzz/` (`cargo fuzz run parse_serialized`).

## Optional container / hosted use

The Dockerfile is available for manual container builds; CI distributes the
standalone binary. From the repository root, after generating the IDLs:

```sh
docker build -f apps/transaction-parser/Dockerfile -t transaction-parser:local .
docker run --rm --read-only --cap-drop=ALL --security-opt=no-new-privileges \
  -p 127.0.0.1:8390:8390 transaction-parser:local
```

Open http://127.0.0.1:8390. The container runs as an unprivileged user. For shared
hosting, use an authenticated internal ingress and configure its browser-visible
host and origin explicitly:

| Environment variable | Binary default | Purpose |
| --- | --- | --- |
| `TRANSACTION_PARSER_BIND_HOST` | `127.0.0.1` | Listener IP; `0.0.0.0` in the image. |
| `TRANSACTION_PARSER_HTTP_PORT` | `3000` | Listener port; `8390` in the image. `0` picks a free port, reported on startup. |
| `TRANSACTION_PARSER_RPC_ENABLED` | `false` | Enables the optional RPC feature. |
| `TRANSACTION_PARSER_ALLOW_NON_LOOPBACK_BIND` | `false` | Required for a shared listener; enabled in the image. |
| `TRANSACTION_PARSER_ALLOWED_HOSTS` | Loopback hosts with the selected port | Comma-separated exact `Host` values, e.g. `parser.internal.example`. |
| `TRANSACTION_PARSER_ALLOWED_ORIGINS` | HTTP loopback origins with the selected port | Comma-separated exact origins, e.g. `https://parser.internal.example`. |

Every route checks `Host`; POSTs require an allowed `Origin`. Transaction
contents stay in bounded POST bodies, never URLs or application logs. Responses
disable caching, framing, and external content. HTTP access control belongs to
the hosting layer; this app has no user accounts.

The page uses `Referrer-Policy: same-origin` so native form submissions keep their
`Origin`, while external navigation receives no referrer. Setting `no-referrer`
causes browsers to send `Origin: null` on form POSTs, which the request boundary
rejects ([Fetch standard](https://fetch.spec.whatwg.org/#append-a-request-origin-header)).
If **Inspect transaction** returns 403, rebuild and restart the executable, then
reload the page before submitting again. For hosted use, check that the ingress
preserves this policy and that the browser's exact host and origin are allowed.
Missing, `null`, and foreign origins remain rejected.

To check the browser flow, submit each bundled example using **Inspect
transaction**, then submit again from the result page. In the browser's Network
panel, `POST /parse` should return 200 with the page's origin (including its port)
in the request's `Origin` header. Try invalid transaction text, then a valid
example from the error page as well. The form works with JavaScript disabled;
JavaScript only hides stale results when the form changes.
