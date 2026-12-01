# Squads creation

A command line tool that creates the protocol's Squads governance tree from a single input
file naming the Disaster Recovery and DFNS authority pubkeys. It builds all 10 required
multisigs, sends them to chain in batched, retried transactions, and validates every squad's
on-chain state against what was intended before writing out a durable record of what it made.

It is meant to be run once per environment, by hand, against a funded payer — not deployed as
a service.

## Governance tree

Given the leaf pubkeys (2 to 6 DR keys, 4 DFNS role keys), the tool derives 10 squads:

- **Disaster Recovery Squad** — 3-of-N threshold over the N DR keys supplied (2-of-2 when only
  `DR_1` and `DR_2` are given). Acts as the config authority
  for every other squad; has no time lock and no config authority of its own.
- **DFNS RBAC / Upgrade / Vault Init Authority Squads** — one squad per DFNS role key, 1-of-1,
  each with its own time lock (1 week / 1 week / 1 hour). Though these three DFNS keys share the
  same DFNS-side approval policy today, the squads are kept separate for security isolation and
  to allow that policy to diverge per authority operation later.
- **DFNS Operators Squad (Slow / Medium / Fast)** — three separate 1-of-1 squads over the same
  operator key, differing only in time lock (72h / 24h / 1h), for staged-speed operator actions.
- **RBAC / Upgrade / Vault Init Authority Parent Squads** — three "parent" squads, each combining
  the DR Squad's vault with the corresponding authority squad's vault (1-of-2 threshold), so the
  DR squad can act as an override path for that role. A single shared parent isn't possible here,
  since each parent's second member is bound to that particular authority squad's vault which is
  a different address for each authority.

```mermaid
%%{init: {'flowchart': {'subGraphTitleMargin': {'top': 10, 'bottom': 15}}}}%%
flowchart TB
    subgraph Leaves["DFNS / DR Keys"]
        DR1(["DR_1"])
        DR2(["DR_2"])
        DR3(["DR_3"])
        DR4(["DR_4"])
        DR5(["DR_5"])
        DR6(["DR_6"])
        DFNS_RBAC_KEY(["DFNS_RBAC_ADMIN"])
        DFNS_UPG_KEY(["DFNS_UPGRADE_AUTHORITY"])
        DFNS_VI_KEY(["DFNS_VAULT_INIT_AUTHORITY"])
        DFNS_OPS_KEY(["DFNS_OPERATORS"])
    end

    subgraph Flat["Flat Squads"]
        DR["Disaster Recovery Squad<br/>3-of-N · no time lock"]
        RBAC["DFNS RBAC Admin Squad<br/>1-of-1 · 1 week"]
        UPG["DFNS Upgrade Authority Squad<br/>1-of-1 · 1 week"]
        VI["DFNS Vault Init Authority Squad<br/>1-of-1 · 1 hour"]
        OPS_SLOW["DFNS Operators Squad (Slow)<br/>1-of-1 · 72h"]
        OPS_MEDIUM["DFNS Operators Squad (Medium)<br/>1-of-1 · 24h"]
        OPS_FAST["DFNS Operators Squad (Fast)<br/>1-of-1 · 1h"]
    end

    subgraph Nested["Nested Squads"]
        PR["RBAC Admin Parent Squad<br/>1-of-2 · no time lock"]
        PU["Upgrade Authority Parent Squad<br/>1-of-2 · no time lock"]
        PV["Vault Init Authority Parent Squad<br/>1-of-2 · no time lock"]
    end

    DR1 --> DR
    DR2 --> DR
    DR3 --> DR
    DR4 --> DR
    DR5 --> DR
    DR6 --> DR
    DFNS_RBAC_KEY --> RBAC
    DFNS_UPG_KEY --> UPG
    DFNS_VI_KEY --> VI
    DFNS_OPS_KEY --> OPS_SLOW
    DFNS_OPS_KEY --> OPS_MEDIUM
    DFNS_OPS_KEY --> OPS_FAST

    DR -- vault --> PR
    RBAC -- vault --> PR
    DR -- vault --> PU
    UPG -- vault --> PU
    DR -- vault --> PV
    VI -- vault --> PV

    classDef leafKey fill:#eef2f7,stroke:#8a94a6,color:#1f2937
    classDef flatSquad fill:#dbeafe,stroke:#3b82f6,color:#1e3a8a
    classDef nestedSquad fill:#dcfce7,stroke:#16a34a,color:#14532d
    class DR1,DR2,DR3,DR4,DR5,DR6,DFNS_RBAC_KEY,DFNS_UPG_KEY,DFNS_VI_KEY,DFNS_OPS_KEY leafKey
    class DR,RBAC,UPG,VI,OPS_SLOW,OPS_MEDIUM,OPS_FAST flatSquad
    class PR,PU,PV nestedSquad
```

Every member of every squad gets full permissions (initiate, vote, execute).

## Leaves file

`--leaves` points at a JSON file naming the leaf pubkeys. `DR_3` to `DR_6` are optional and can be
left out; every other key is required:

```json
{
  "DR_1": "...",
  "DR_2": "...",
  "DR_3": "...",
  "DR_4": "...",
  "DR_5": "...",
  "DR_6": "...",
  "DFNS_RBAC_ADMIN": "...",
  "DFNS_UPGRADE_AUTHORITY": "...",
  "DFNS_VAULT_INIT_AUTHORITY": "...",
  "DFNS_OPERATORS": "..."
}
```

All addresses must be distinct. Loading rejects a file where any two match, since that would
silently collapse two intended signers into one.

Each `DR_N` pubkey must be the key its holder's Ledger or Trezor holds at `m/44'/501'`, the path
the Solana CLI and `rbac-auth-rotation` sign with. Read it with the device connected and unlocked
(and, for a Ledger, the Solana app open):

```shell
solana-keygen pubkey usb://ledger   # or usb://trezor
```

Don't copy the address shown in Ledger Live or Trezor Suite. Those apps derive at other paths
(`m/44'/501'/0'` and `m/44'/501'/0'/0'` respectively), so the squad would be created with a key
the CLI tools can't find on the device.

## Command line

```shell
Usage: squads-creation [OPTIONS] --leaves <LEAVES> --out <OUT> --rent-collector <RENT_COLLECTOR>

Options:
      --leaves <LEAVES>
      --rpc-url <RPC_URL>  Defaults to the `solana` CLI's configured RPC URL (`solana config get`)
                           when omitted
      --payer <PAYER>      Defaults to the `solana` CLI's configured keypair path (`solana config
                           get`) when omitted
      --out <OUT>
      --rent-collector <RENT_COLLECTOR>
      --compute-unit-price <COMPUTE_UNIT_PRICE>
  -h, --help               Print help
```

- `--leaves` — path to the leaves file described above.
- `--rpc-url` — the cluster to create the squads on. Optional: when omitted, falls back to the
  `solana` CLI's own configured RPC URL — the same one `solana config get` reports, set once via
  `solana config set --url ...`.
- `--payer` — keypair file that pays for every squad's rent and creation fee, and signs every
  transaction. Must hold at least 0.5 SOL; the tool checks this up front and refuses to start
  otherwise. That threshold is a safety margin, not the real cost — see Cost below. Optional: when
  omitted, falls back to the `solana` CLI's own configured keypair path, the same one `solana
config get` reports.
- `--out` — where the squads file, listing the created squads' names and addresses, is written. See
  Output below.
- `--rent-collector` — the address every squad, flat and nested, is created with as its rent
  collector: it receives the rent reclaimed when a squad's transaction and proposal accounts are
  closed. Required. The same address is used for all 10 squads.
- `--compute-unit-price` — optional compute unit price in micro-lamports to bid on
  every transaction. Omit it to send without a priority fee, which is enough on a quiet cluster
  but risks a transaction not landing under mainnet congestion.

Example, relying on both defaults:

```shell
cargo run -p squads-creation -- \
  --leaves leaves.json \
  --rent-collector <RENT_COLLECTOR_PUBKEY> \
  --out squads.json
```

Pass `--rpc-url` and/or `--payer` explicitly to override the `solana` CLI's configuration for a
single run without changing it:

```shell
cargo run -p squads-creation -- \
  --leaves leaves.json \
  --rpc-url https://api.devnet.solana.com \
  --payer ~/.config/solana/id.json \
  --rent-collector <RENT_COLLECTOR_PUBKEY> \
  --out squads.json
```

## Output

The squads file is written to `--out` once, as a JSON array, only after every squad has been created
on chain _and_ every squad's on-chain account has been read back and validated against the args it
was created with:

```json
[
  {
    "name": "Disaster Recovery Squad",
    "create_key": "...",
    "multisig": "...",
    "vault": "...",
    "create_signature": "..."
  },
  {
    "name": "DFNS RBAC Admin Squad",
    "create_key": "...",
    "multisig": "...",
    "vault": "...",
    "create_signature": "..."
  }
]
```

`create_key` is the public key of the one-off keypair the squad was created with, which its
`multisig` address is derived from. Only the public key is recorded; the keypair itself is
discarded once the run finishes. `multisig` is the squad's own account address; `vault` is that
multisig's vault at index 0 — the address that actually holds funds and acts on the squad's behalf
on chain. `create_signature` is the signature of the transaction whose `multisig_create_v2`
created the squad. Squads are created up to three per transaction, so squads created together share
one. This file is the only durable record of the governance tree's addresses.

## Cost

The Squads program charges a `multisig_creation_fee`, read from its on-chain `ProgramConfig`, on
top of each multisig account's rent. That fee is currently 0 on both devnet and mainnet, so the
real cost of creating all 10 squads is just their rent-exempt reserves — on the order of 0.016 SOL
total (well under $2 at recent SOL prices). The 0.5 SOL balance check is a conservative preflight,
not a reflection of that real cost.

### Known operational edges

- Every squad's `create_key` is a fresh keypair generated on each run, not derived from the leaves
  file. A run that fails partway through cannot be resumed: re-running the tool creates an
  entirely new, unrelated set of 10 squads rather than continuing the first attempt. Treat any
  failed run as abandoned and start over.
- There's nothing to clean up when that happens. The Squads program has no instruction that closes
  a `Multisig` account, so squads created before a mid-run failure stay on chain, unused, forever —
  and given the cost above, that's an accepted trade-off, not a bug to fix.
- The squads file is only written once the whole run succeeds, so a failed or partial run never
  produces a stale or partial one to be misread later.
- `multisig_create_v2` instructions are batched up to 3 per transaction (the most that fit in a
  1232-byte transaction) and each batch is retried up to 5 times with a constant 2-second backoff
  against a fresh blockhash before the tool gives up.
