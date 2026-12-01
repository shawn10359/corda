# squad-ixs-builder

A library that builds the instructions for running a payload through a Squads
propose → approve → execute lifecycle. This library only builds instructions.
Signing and sending the transactions are left to the caller.

## Entry points

- `build_squad_flow(vault_ixs, multisig_data, signers, payer)` runs `vault_ixs`
  as the squad's vault (vault index 0).
- `build_nested_squads_flow(vault_ixs, parent_multisig_data, child_multisig_data,
leaf_signers, payer)` runs `vault_ixs` as a parent squad's vault, where the
  parent's only required approver is a child squad's vault.

Both return a `Vec<SquadTransactionInstructions>`, one entry per transaction in
the order they must be sent. Each entry carries its `instructions`, the member
`signer` that must sign it, and an `operation` saying what it does in the
proposal lifecycle.

## Transactions

`signers` are the members who vote, in order. The first proposes and approves,
the last approves and executes, and any in between approve one transaction each.

| Signers | Time lock | Transactions                                                                                   |
| ------- | --------- | ---------------------------------------------------------------------------------------------- |
| 1       | none      | `ProposeApproveAndExecute`                                                                     |
| 1       | set       | `ProposeAndApprove`, `ExecuteOnly`                                                             |
| 2+      | none      | `ProposeAndApprove`, `ApproveOnly` per middle signer, `ApproveAndExecute`                      |
| 2+      | set       | `ProposeAndApprove`, `ApproveOnly` per middle signer, `ApproveOnly` last signer, `ExecuteOnly` |

Execute can't share a transaction with the approval that meets the threshold
under a time lock, so a time-locked flow ends with a separate `ExecuteOnly`.
Send it only once the time lock has elapsed.

When the multisig has a `rent_collector`, the execute transaction also closes
the executed vault transaction and proposal, returning their rent to it.

## Nested squads

The parent squad's whole lifecycle is built as plain instructions and becomes
the child squad's vault transaction payload. It never lands as its own
transaction: when the child squad executes, the child vault proposes, approves
and executes on the parent via CPI, which runs `vault_ixs` via nested CPI.

For that to work in one atomic step, the parent squad must have a threshold of
1, no time lock, and the child squad's vault as a member holding the
`Initiate`, `Vote` and `Execute` permissions. The child squad's own lifecycle is
then built from `leaf_signers` as in the table above.

## Validation

Before building anything, both entry points check that:

- `vault_ixs` is not empty and the vault signs at least one of its instructions,
- there are enough `signers` to meet the threshold, each appears once and is a
  member,
- the first signer can propose, the last can execute and every signer can vote,
- the vault message fits Squads' format limits.

A failed check returns `Err` with a message and builds no transactions.

## Caller responsibilities

- **`payer` signs too.** It pays the rent for each new proposal, so it must sign
  the first transaction. In a nested flow it also pays the parent proposal's
  rent from inside the child's execute, so it must sign the last transaction as
  well. Using `payer` as the fee payer on every transaction covers both.
- **Build just before sending.** Each proposal takes the index after the
  squad's current `transaction_index`. If another proposal lands on the squad
  first, every returned transaction refers to the wrong proposal and fails.
- **Check size and depth.** In a nested flow the child's first transaction
  carries the parent's whole lifecycle, and the payload runs two CPIs deep
  (instruction stack height 3). Solana allows a stack height of 5, so the
  payload's own CPIs can nest at most two levels. A CPI depth failure only
  shows up when the final leaf signer's transaction executes, after every
  approval has landed. Large payloads can also exceed the transaction size
  limit, but this is caught when the first leaf signer's transaction is sent.
