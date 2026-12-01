# Curator access control

Who can call what on curator-backend, and where each part of that is decided.

Everything below is derived from three sources, which are the authority if this
document and the code ever disagree:

| Layer | Source of truth | Changed by |
| --- | --- | --- |
| Which roles a person holds | Entra ID group membership | An Entra administrator |
| What a role may do | `entra.roles` in `helm/curator-backend/values.yaml` | A PR + deploy |
| Which endpoints a capability covers | `apps/curator-ui/backend/src/auth/capability.rs` | A PR + review |

The split is deliberate. Role names churn as the user population settles, so they
are configuration. Which of the 29 signable instructions sits behind a capability
is a security decision, so it is code and gets a review.

## How a caller is identified

```
/api/auth/login    → backend mints state + nonce, redirects to Entra
Entra              → authenticates the human (MFA, conditional access, device policy)
/api/auth/callback → state checked (single use), code exchanged server-side using
                     the client secret, id token validated: RS256 against the
                     tenant JWKS, issuer pinned, audience = our client id, expiry
                     and nonce checked
                   → session stored server-side, opaque 256-bit id set as an
                     HttpOnly / Secure / SameSite=Lax cookie
every request      → cookie → session lookup → roles → capabilities → requirement
```

No token reaches the browser and none is accepted from it: the cookie carries only
an identifier, and the identity and roles live server-side. There is no bearer
token and no `Authorization` header path — a request presenting one is unauthenticated.

Entra is consulted **once**, at sign-in. Roles are captured into the session at
that point and are not re-checked, so a role revoked in Entra remains effective
until the session expires (`entra.sessionTtlSeconds`, currently 1 hour).

## Endpoints reachable without a session

| Endpoint | Why |
| --- | --- |
| `GET /` , `GET /healthz` | Liveness; carries no vault data |
| `GET /api/auth/login` , `/callback` , `/logout` , `/me` | Sign-in itself cannot require a session |
| `POST /api/webhooks/sumsub` | Authenticated by Sumsub's `X-Payload-Digest` HMAC |
| `POST /api/webhooks/privy` | Authenticated by Privy's Svix signature |

The webhooks are machine callers with no browser session; they prove themselves
with a signature instead, and the session layer deliberately does not stand in
front of their own verification.

## Endpoints requiring only `vault.read`

Any role holding at least one capability may call these — in the current matrix
that is every role, including Viewer.

```
GET  /api/curator/config                     GET  /api/curator/vtoken/prices
GET  /api/curator/state                      GET  /api/curator/vtoken/balances
GET  /api/curator/proposals                  GET  /api/curator/vtoken/total-supply
GET  /api/curator/batch-snapshot-members     GET  /api/curator/vault/emergency-events
GET  /api/curator/whitelist-events           GET  /api/curator/investors/summary
```

`POST /api/curator/actions` records a pre-submit simulation. It covers every
operation type, so no single capability fits; it requires **any capability beyond
`vault.read`**, which keeps a read-only role out of it.

Any path not listed anywhere in this document also lands here: an unrecognised
route requires a session and at least one capability rather than being open.

## Endpoints requiring a specific capability

Each is a `/prepare` route under `/api/curator/transactions/proxy/`. The capability
gates who may have a transaction *built*; the wallet holding the rbac grant is what
authorizes it on chain, so a session alone lands nothing.

### `vault.config` — Admin, Curator

| Endpoint | Instruction |
| --- | --- |
| `update-vault-config` | `UpdateVaultConfig` |

### `vault.lifecycle` — Admin, Support

| Endpoint | Instruction |
| --- | --- |
| `pause` | `Pause` |
| `resume` | `Resume` |

### `emergency` — Admin, Support

| Endpoint | Instruction |
| --- | --- |
| `engage-emergency-stop` | `EngageEmergencyStop` |
| `lift-emergency-stop` | `LiftEmergencyStop` |

### `whitelist` — Admin, Authority

| Endpoint                | Instruction           |
|-------------------------|-----------------------|
| `freeze-vtoken-account` | `FreezeVtokenAccount` |
| `thaw-vtoken-account`   | `ThawVtokenAccount`   |

`AddToVtokenWhitelist` and `RemoveFromVtokenWhitelist` carry the same capability but
have no endpoint. The KYC webhook drives them, signed with a key the backend holds, so
there is nothing to build for a caller to sign.

### `settlement` — Admin, Curator

| Endpoint | Instruction |
| --- | --- |
| `create-deposit-snapshot` | `CreateDepositSnapshot` |
| `add-to-deposit-snapshot` | `AddToDepositSnapshot` |
| `seal-deposit-snapshot` | `SealDepositSnapshot` |
| `price-deposit-snapshot` | `SetDepositSnapshotTotals` |
| `finalize-deposit-snapshot` | `FinalizeDepositSnapshot` |
| `discard-deposit-snapshot` | `DiscardDepositSnapshot` |
| `settle-deposit-snapshot` | `SettleFromDepositSnapshot` |
| `create-redemption-snapshot` | `CreateRedemptionSnapshot` |
| `add-to-redemption-snapshot` | `AddToRedemptionSnapshot` |
| `seal-redemption-snapshot` | `SealSnapshot` |
| `price-redemption-snapshot` | `SetRedemptionSnapshotTotals` |
| `finalize-redemption-snapshot` | `FinalizeRedemptionSnapshot` |
| `discard-redemption-snapshot` | `DiscardRedemptionSnapshot` |
| `settle-redemption-snapshot` | `SettleFromSnapshot` |
| `settle-investment` | `SettleInvestment` |
| `reject-investment` | `RejectInvestment` |
| `settle-redemption` | `SettleRedemption` |
| `cancel-redemption-proposal` | `CancelRedemptionProposal` |
| `match-deposit-redemption` | `OffsetDepositRedemption` |
| `transfer-to-tokenizer` | `TransferToTokenizer` |

Several slugs do not read like their instruction — `price-*` sets snapshot
totals, `seal-redemption-snapshot` is `SealSnapshot`, `settle-*-snapshot` settles
*from* a snapshot, and `match-deposit-redemption` offsets a deposit against a
redemption. The mapping is taken from the `prepare_*` handlers in
`routes/api.rs`, not inferred from the URL.

## Role matrix

| Role | Entra group (UAT) | Capabilities |
| --- | --- | --- |
| Admin | `protocol-devnet-uat-admin` | all six |
| Curator | `protocol-devnet-uat-curator` | `vault.read` `vault.config` `settlement` |
| Authority | `protocol-devnet-uat-authority` | `vault.read` `whitelist` |
| Support | `protocol-devnet-uat-support` | `vault.read` `vault.lifecycle` `emergency` |
| Viewer | `protocol-devnet-uat-viewer` | `vault.read` |

Holding several roles grants the **union** of their capabilities; there is no
precedence between roles, so holding more can only ever grant more. A role name
the backend does not recognise contributes nothing but does not deny — an Entra
token may carry roles belonging to other applications. A user whose roles are
*all* unrecognised has no capabilities and cannot read.

Role names match case-insensitively. Entra emits the app role value in the
`roles` claim, and in practice emits it lower-cased even where the portal
displays it capitalised.

> **This matrix is provisional.** It was proposed as a starting point and has not
> been signed off by a business owner. It currently decides who can engage an
> emergency stop, and should be reviewed before it governs anything beyond UAT.

## Refusals

| Status | Meaning |
| --- | --- |
| `401` | No session, or an expired/unknown one. Sign in. |
| `403` | Signed in, but the session's capabilities do not cover this endpoint. |

A 403 body names the capability required, and the backend logs the subject, the
roles held, the path and the capability needed.

## Known gaps

1. **Revocation lags by up to the session lifetime.** Roles are captured at
   sign-in and never re-checked, so removing someone in Entra does not end an
   existing session.
2. **No durable audit trail.** Sign-ins and refusals are emitted to the pod log,
   which rotates and is neither retained nor tamper-evident.
3. **On-chain attribution is per role, not per person.** Each on-chain permission
   slot holds a single pubkey, so a signature identifies the role that acted, not
   which member of it. The only per-person record is the backend log.
4. **Enforcement protects the endpoints, not the keys.** Where the backend holds a
   signing key it signs for any caller that passes authorization. Access control
   raises the bar on who may ask; it does not change custody. The whitelist signer
   is the only such key a deployment mounts — every other instruction is granted to
   a wallet the backend cannot sign with.

## Changing access

| To change | Do this | Takes effect |
| --- | --- | --- |
| Who holds a role | Add/remove the user from the Entra group | Next sign-in |
| What a role may do | Edit `entra.roles` in the values overlay, deploy | Immediately on rollout |
| What a capability covers | Edit `Capability::for_instruction`, PR, rebuild | On deploy |

Because capabilities are resolved per request rather than at sign-in, a change to
the role map applies to sessions that already exist. A change to group membership
does not — the session holds the roles captured when it was created.
