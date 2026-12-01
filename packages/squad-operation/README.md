# squad-operation

A library that runs instructions through a Squads multisig from an operator's
terminal. It builds the propose → approve → execute transactions with
[`squad-ixs-builder`](../squad-ixs-builder/README.md), has each member sign
theirs on a hardware wallet or through DFNS, and sends them one after another.

It is interactive: it prompts the operator to connect devices and to retry
failed steps, so it must run in a terminal.

## Entry point

```rust
squad_operation::run(
    rpc_client,
    dfns_client,        // Option<&DfnsClient>; required if any signer uses DFNS
    operation,          // SquadOperation
    payer,              // Keypair
    compute_unit_price, // Option<u64>, micro-lamports per compute unit
    compute_unit_limit, // Option<u32>
) -> Result<Vec<Signature>, Error>
```

It returns the signature of each transaction that landed, in order. If the
squad has a time lock, the proposal is left approved but not executed (see
[time locks](#time-locks)).

A `SquadOperation` describes:

- `squads`: either `SingleSquad(squad)`, or `NestedSquads { parent_squad,
child_squad }` where the parent's only approver is the child squad's vault.
  See [nested squads](../squad-ixs-builder/README.md#nested-squads) for the
  requirements on the parent.
- `vault_ixs`: the instructions the vault runs, each named by program and
  instruction so they can be recognised when shown to the operator.
- `signers`: the members who vote, in order, each with a name, pubkey and
  `SignerKind` (`Hardware` or `DFNS`). Which transactions each signs is set out
  in [transactions](../squad-ixs-builder/README.md#transactions).

## What `run` does

1. Checks a DFNS client was given if any signer needs one.
2. Reads the multisig account(s) and builds the transactions. Under a time
   lock, it drops the `ExecuteOnly` transaction and prints what's needed to
   execute the proposal later.
3. Creates a durable nonce account, or reuses the one already there (see
   below).
4. Adds compute budget instructions, if a price or limit is given, and an
   `AdvanceNonceAccount` instruction first in every transaction.
5. For each transaction in turn: signs with `payer` (the fee payer and nonce
   authority), prints the transaction, has its member sign it, and sends it.
6. Empties the nonce account back to `payer`, whether or not the operation
   succeeded.

Before each signature, the transaction is printed in full: fee payer, durable
nonce, signers, and every instruction with its accounts and data. Known System,
Compute Budget and Squads instructions are decoded, and the instructions inside
a `vault_transaction_create` are shown under it. It ends with the message's
SHA-256 hash, which a Ledger shows when blind signing.

## Time locks

Under a time lock, the proposal can only be executed once the time lock has
passed since its last approval, so its last transaction is an `ExecuteOnly`
(see [transactions](../squad-ixs-builder/README.md#transactions)). `run` doesn't
wait for that: it sends only the propose and approve transactions, and prints
what's needed to execute the proposal by other means once the time lock has
passed:

- the multisig, vault index (0) and vault transaction index,
- the vault transaction and proposal addresses,
- the member who should execute it,
- the multisig's rent collector, if any.

In a nested flow this applies to the child squad, since the parent squad can't
have a time lock.

## Durable nonce

Each transaction uses a durable nonce rather than a recent blockhash, so it
stays valid however long a member takes to approve it.

The nonce account is derived from `payer` with the seed `squad-operation`, and
`payer` is its authority. If an account is already at that address, from a run
that stopped before emptying it, it is reused. If emptying fails and the
operator declines to retry, the account keeps its rent; recover it with
`solana withdraw-from-nonce-account` signed by `payer`.

## Signing

### Hardware wallets

The operator is asked to connect and unlock the signer's Ledger or Trezor (with
the Solana app open on a Ledger). The connected device must hold the signer's
pubkey at Solana account 1: `m/44'/501'/0'` on a Ledger, `m/44'/501'/0'/0'` on a
Trezor. The operator then approves the transaction on the device.

### DFNS

Before the first transaction, `run` lists the wallets the DFNS client's token
can see and finds each DFNS signer's wallet by its Solana address. It fails if
any DFNS signer has no wallet there.

For each transaction it requests a signature from that wallet's key, then polls
the request every 5 seconds, printing each status change, until DFNS finishes
it. DFNS policies may hold the request for approval in the meantime. A request
that ends other than `Signed` or `Confirmed` fails with DFNS's reason.

The returned signature is only used after checking that DFNS signed the exact
message requested and that the signature verifies against the signer's pubkey.
