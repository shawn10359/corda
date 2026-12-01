# close-programs

Closes upgradeable programs and the IDL account beside each one, and sends all of their rent
to one address. The pipelines run it with a keypair: teardown and deploy-all's
`Close Previous Programs` with the devnet upgrade authority, and deploy-all's failure handler
with the build's own deploy authority, to give back what a failed deploy left on chain. On
mainnet the lasting upgrade authority is a DFNS wallet, so a person runs it locally with DFNS
credentials.

## What it closes

Each program's IDL account and ProgramData are closed in the same transaction, IDL first. The
IDL account is the canonical Program Metadata account anchor writes, and only the program's
upgrade authority can close it, so closing the program on its own would strand the IDL's rent
for good. All the programs close in one transaction, so under DFNS they take one approval. That
holds six programs with IDL accounts; pass fewer if there are more.

The run reads every program first. One that is already closed, or was never there, is skipped.
One whose state cannot be read is an error rather than a skip. At the end every program is read
back, and that decides what the run reports as closed and its exit code, whatever the sends
said.

## Usage

```sh
cargo run -q -p close-programs -- \
  --recipient <pubkey> \
  (--keypair <upgrade-authority.json> | --dfns-token <file> --dfns-private-key <file> --payer <keypair.json>) \
  [--dry-run] [--resume <signature-id>] [--sweep] \
  <program-id>[,<program-id>]...
```

The endpoint is `--rpc-url` or `SOLANA_RPC_URL` when given, and otherwise the one the Solana
CLI is configured for, which is how the pipelines run it.

`--dry-run` reports what would close and simulates it, without sending or requesting anything,
and fails if anything would not close. Run it first on mainnet, since the real run spends an
approval.

`--sweep` sends everything left on `--keypair` to `--recipient` once the closes are done, and
runs even when no program ids are given. It is how a deploy authority that is about to be
discarded gives back its funding.

### Reclaiming a failed deploy

When deploy-all fails after putting programs on chain, its failure handler runs this tool with
`--sweep` to close them and empty the deploy authority, then archives the key as
`archive-keys/deploy-authority.json`. The exit code is 0 only when every program is confirmed
closed and the key confirmed empty. On any other exit, the build log prints the command to
retry, which from a checkout of the build's commit is:

```sh
cargo run -q -p close-programs -- \
  --keypair <downloaded>/deploy-authority.json \
  --recipient <sweep destination> \
  --sweep \
  <program-id>...
```

### With a DFNS wallet

`--dfns-token` is a file holding an access token for the DFNS organization that owns the wallet,
and `--dfns-private-key` is the token's Ed25519 credential key, as a PKCS#8 PEM file. The
wallet is found by matching its address against the programs' upgrade authority, so it needs no
id, and the programs must all share that one authority.

`--payer` is a local keypair that pays the fees. It also creates the transaction's durable
nonce account (about 0.0015 SOL of rent, returned at the end) and is its authority. The nonce
is what lets the transaction wait for approval for as long as it takes, where a blockhash would
expire after ~150 slots (~30s at 200ms slots).

The run simulates the transaction, requests the signature, prints the request id and waits.
Once the request is approved, it checks DFNS's signature, submits the transaction and empties
the nonce account. A rejected request is reported and its nonce emptied too.

A run stopped while it waits can be picked up. Run the same command again with
`--resume <signature-id>`: the request is submitted only if its transaction is exactly the one
the run would have requested.

For mainnet-preprod, whose upgrade authority is the DFNS wallet
`6qDz8yJUEMpAeD3WBTU8m5m3oJp7XWBf6FJ2EA56t2DK` and whose rent goes to its sweep destination:

```sh
cargo run -q -p close-programs -- \
  --rpc-url https://api.mainnet-beta.solana.com \
  --recipient EnHm8efNMSuHcakJenKMgb3tsvzjhSEg8Z8w4Njqeh3u \
  --dfns-token ~/.dfns/mainnet-preprod.pat \
  --dfns-private-key ~/.dfns/mainnet-preprod.pem \
  --payer <funded-mainnet-keypair.json> \
  <program-id>,<program-id>,<program-id>
```
