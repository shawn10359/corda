# Solana priority fees

Shared transaction construction for curator-backend and investor-backend. Uses
the backend's existing `SOLANA_RPC_URL`, including its server-side Helius API key;
no additional browser configuration or credentials are needed.

The builder sends the unsigned transaction to Helius
[`getPriorityFeeEstimate`](https://www.helius.dev/docs/api-reference/priority-fee/getpriorityfeeestimate)
with `recommended: true` and `transactionEncoding: "Base64"`, then adds
`SetComputeUnitPrice` before any backend or wallet signature is produced. The
estimate uses an unsigned draft with a placeholder blockhash. Callers fetch a
fresh blockhash after estimation, or attach the already-resolved durable nonce.

- Prices are rounded up to whole micro-lamports per compute unit and capped at
  1,000,000 micro-lamports/CU (at most 0.0014 SOL at the 1.4M CU transaction limit).
- RPC failures, unsupported methods (including local validators), or invalid
  responses use 10,000 micro-lamports/CU (at most 0.000014 SOL). These events are
  logged without exposing the RPC URL. The RPC client's timeout/retry policy applies.
- A valid zero estimate is respected. Existing compute-unit limits are preserved;
  this module does not estimate or change compute-unit consumption.
- `build_v1_message_async` does the same for a v1 message, for a transaction past
  the legacy packet limit. The price goes in the header as a lamport total, with the
  compute and loaded-data limits a legacy transaction would get, since v1 has no
  defaults. The estimate is requested by account keys.
- The price instruction is appended, preserving nonce advance at instruction
  zero and the original attestation indices. A supplied price instruction is
  replaced in place to avoid adding a duplicate.

The protocol payer pays the priority fee. For custody transactions the fee is
fixed when the message is prepared: changing it after approval would invalidate
the signatures. For Squads routes it applies to proposal creation and any
backend-submitted prerequisites; the eventual execution transaction is built by
the multisig executor.

If adding the fee would exceed the legacy packet limit for a curator settlement,
curator-backend moves idempotent associated token account creation to its existing
prerequisite transaction. Both transactions receive a fee; only the settlement
uses the durable nonce and requires the custodian's signature.
