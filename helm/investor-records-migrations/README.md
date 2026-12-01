# investor-records-migrations

The schema for the investor records database, and the Job that applies it.

Investor records are the off-chain data about investors that the protocol needs to keep: KYC subject
type, terms acceptances, vault access, which wallets were whitelisted, subscription signatures,
redemption acceptances, deposit acknowledgements, Provenance review verdicts and an audit log. The design is PROT-3996; this chart
is PROT-4022.

investor-backend and curator-backend write this database, both as the server admin, through the
`investor-records` crate.

## Where the database lives

A database named `investor_records`. In the lower environments it sits on the existing Postgres
server, beside the indexer's `corda_indexer`. It is a separate database rather than a schema
inside `corda_indexer`, so its grants and migrations are its own.

Preprod and prod get a Postgres server of their own. Azure restores a whole server at a time, so
on a shared one, recovering these records would also roll back the index. The records also need
high availability and longer backup retention, which the index does not, and a separate server
keeps them out of reach of anyone who administers the indexer's.

| Environment | Server | Values |
|---|---|---|
| `ci`, `local` | The `test-postgres` pod `deployment/test-stack.sh` installs | `values-ci.yaml`, `values-local.yaml` |
| `devnet-devtest` | The indexer's, `corda-protocol-devtest-postgres` | `values-devnet-devtest.yaml` |
| `devnet-demo` | The indexer's, `corda-protocol-devnet-postgres` | `values-devnet-demo.yaml` |
| `devnet-uat` | The indexer's, `corda-protocol-uat-postgres` | `values-devnet-uat.yaml` |
| `mainnet-preprod`, `mainnet-prod` | A new server of their own | None yet: the migrations Job is skipped, and investor-backend and curator-backend cannot be deployed there until the server and their `database:` overlays exist |

## What a deploy does

`deployment/deploy-services.sh investor-records` (the "Migrate Investor Records" stage in
`.cd/Jenkinsfile.deploy-services`, and the smoke test once Postgres is up) installs this chart.
Its Job is a `pre-install,pre-upgrade` hook, so `helm upgrade` only returns once it has finished,
and it runs before the backends deploy.

The Job has two steps, both logging in as the server's admin account, whose password is in the
Secret `database.passwordSecretName` names (`indexer-database` on a server shared with the
indexer):

1. `create-database` (the `postgres` image) runs [`bootstrap/create-database.sql`](bootstrap/create-database.sql)
   against the server's `postgres` database. It creates `investor_records` and the
   `records_investor` and `records_curator` roles if they don't exist. The roles have no login;
   the services log in as the server admin (see To do). Safe to run every deploy.
2. `flyway` (`flyway/flyway`, the version in `services/gradle/libs.versions.toml`, the same one
   the indexer uses) applies anything under [`migrations/`](migrations) that hasn't been applied
   yet, recording each in `flyway_schema_history`.

The Job is kept after it finishes so its log can be read, and replaced on the next deploy:

```bash
kubectl -n corda-protocol-devtest logs job/investor-records-migrations -c create-database
kubectl -n corda-protocol-devtest logs job/investor-records-migrations -c flyway
```

## Who can do what

The grants are part of the migration, so they are reviewed and versioned with the tables.

| Role | Used by | Can |
|---|---|---|
| Server admin | This Job, investor-backend and curator-backend | Everything: owns the database and runs migrations |
| `records_investor` | Not yet used: the services log in as the server admin. Meant for investor-backend | Write terms, the KYC subject type, signatures and deposit acknowledgements; read vault access |
| `records_curator` | Not yet used: the services log in as the server admin. Meant for curator-backend | Read terms, signatures and deposit acknowledgements; write verdicts, vault access, wallet grants and the audit log |

Neither service role can update or delete terms, signatures, acknowledgements, verdicts or audit
events, so those records are append-only: a correction adds a row. `PUBLIC` loses `CONNECT` on the
database, so other accounts on a shared server cannot reach it. On devtest the indexer logs in as
the server admin, so it still can.

## Checking an environment

Run through `scripts/investor-records-psql.sh <env>`:

```sql
-- Schema: every migration applied.
SELECT version, description, success FROM flyway_schema_history ORDER BY installed_rank;

-- Rows the services wrote since the switch. Zero everywhere means no traffic yet, not a fault.
SELECT 'terms_acceptance' AS "table", count(*) FROM terms_acceptance WHERE source = 'app'
UNION ALL SELECT 'deposit_acknowledgement', count(*) FROM deposit_acknowledgement WHERE source = 'app'
UNION ALL SELECT 'vault_access', count(*) FROM vault_access WHERE source = 'app'
UNION ALL SELECT 'vault_wallet_grant', count(*) FROM vault_wallet_grant
UNION ALL SELECT 'subscription_signature', count(*) FROM subscription_signature WHERE source = 'app';

-- What curator-backend did, by action.
SELECT action, count(*) FROM audit_event WHERE actor = 'curator-backend' GROUP BY action ORDER BY action;

-- App acknowledgements are one row per build, count 1, with the idempotency guard set.
SELECT did, document_set_id, count, request_guard IS NOT NULL AS guarded, recorded_at
FROM deposit_acknowledgement WHERE source = 'app' ORDER BY recorded_at DESC LIMIT 20;
```

### Reading one investor

The section `scripts/investor-dossier.ts` points at for the records it no longer reads from Privy:

```sql
SELECT i.did, i.kyc_subject_type, i.created_at,
       t.terms_version, t.accepted_at, t.source AS terms_source,
       v.vault, v.granted_at, v.revoked_at, v.source AS vault_source
FROM investor i
LEFT JOIN LATERAL (SELECT * FROM terms_acceptance WHERE did = i.did ORDER BY accepted_at DESC, id LIMIT 1) t ON true
LEFT JOIN vault_access v ON v.did = i.did
WHERE i.did = 'did:privy:…';

SELECT document_set_id, count, first_acknowledged_at, last_acknowledged_at, source, request_guard IS NOT NULL AS guarded
FROM deposit_acknowledgement WHERE did = 'did:privy:…' ORDER BY recorded_at;

SELECT vault, wallet, granted_at, revoked_at FROM vault_wallet_grant WHERE did = 'did:privy:…';

SELECT action, actor, vault, wallet, details, occurred_at FROM audit_event
WHERE subject_did = 'did:privy:…' ORDER BY occurred_at;

SELECT id, proposal_pda, vault, wallet, proposal_id, amount_atomic, typed_name, subject_type, wording_version, signed_at, submit_by
FROM subscription_signature WHERE did = 'did:privy:…' ORDER BY signed_at;
```

**Was a signed deposit submitted?** The backend never sees the submission, so read the chain at
`proposal_pda` (`solana account <proposal_pda> --url <rpc>`, or `getMultipleAccounts` over a batch):
account present means submitted (its `status` says pending, settled or rejected); absent and
`now() < submit_by` means it may still land; absent and `now() >= submit_by` means it was never
submitted and the attestation expired. A later row for the same `(did, vault, wallet)` supersedes an
earlier unsubmitted one (the investor's durable nonce advanced).

### Functional pass

Manual, per environment, after a deploy:

1. Sign in on the investor UI with a test investor. In the browser's devtools Network tab the UI's
   own `GET …/v1/auth/me` shows `{"did","terms","kycSubjectType","whitelistedVaults"}`.
2. Accept the terms: a `terms_acceptance` row with `source = 'app'` for that DID; the next
   `/v1/auth/me` shows it.
3. Choose a verification type: `investor.kyc_subject_type` set.
4. Build a deposit: one `deposit_acknowledgement` row, `count = 1`, `request_guard` set, and one
   `subscription_signature` row whose `typed_name` is the name typed, `subject_type` equals
   `investor.kyc_subject_type`, `wording_version = '2026-11-10'`; retry the same build (same
   Idempotency-Key) and there is still one row of each.
5. Sumsub GREEN on a test applicant: a `vault_access` row with `revoked_at IS NULL`, one
   `vault_wallet_grant` per linked wallet, `audit_event` rows with `actor = 'curator-backend'`; the
   gate opens within 10 s with no Privy write (the Privy dashboard's `custom_metadata` for that user
   is unchanged).

## Changing the schema

Add a new file, `migrations/V<n>__<what_it_does>.sql`, with the next number. Flyway runs each file
once, in a transaction, in version order.

- **Never edit a migration that has run anywhere**, including devtest. Flyway checksums every
  applied file and fails the deploy if one has changed. Fix it in the next version instead.
- Grant any new table or column to the role that needs it in the same migration. A table with no
  grant is unreachable from both services.
- Keep migrations safe to apply while the previous release is still running, since the Job runs
  before the new backends are rolled out.

## Testing a change

The PR smoke test applies every migration to a throwaway `test-postgres`, so CI catches SQL that
doesn't run. The `investor-records` crate's tests apply the same files and check the grants.
To read the ci or local database by hand (`NAMESPACE` is `smoke-test-<build>` in CI, or
`corda-protocol-local`):

```bash
kubectl -n "$NAMESPACE" exec deploy/test-postgres -- psql -U indexer -d investor_records -tAc "SELECT version, success FROM flyway_schema_history ORDER BY installed_rank"
```

To try a change on devtest without touching the real database, install a second release against
a database of its own, then remove both:

```bash
helm upgrade --install investor-records-migrations-pr helm/investor-records-migrations -n corda-protocol-devtest -f helm/investor-records-migrations/values.yaml -f helm/investor-records-migrations/values-devnet-devtest.yaml --set database.name=investor_records_pr --set image.tag=13.7.0 --set bootstrap.image.tag=16.15-alpine --wait --timeout 6m

helm uninstall investor-records-migrations-pr -n corda-protocol-devtest
kubectl -n corda-protocol-devtest delete job,configmap investor-records-migrations-pr
# then, as the admin: DROP DATABASE investor_records_pr;
```

Helm does not delete hook resources on uninstall, which is why the Job and ConfigMap are removed
by hand. The roles are server-wide, so they stay; the real deploy needs them anyway.

## Adding an environment

1. Add `values-<environment>.yaml` with the server's `host`, `sslmode` and admin `user`.
2. Check the namespace has the Secret named by `database.passwordSecretName`, and that its
   cluster can pull `flyway/flyway` and `postgres` from Docker Hub. If not, set
   `image.repository` and `bootstrap.image.repository` to a mirror.

For preprod and prod, the overlay points at their own server instead, and also sets
`database.passwordSecretName` to that server's admin Secret rather than `indexer-database`.

## To do

- **Service logins.** Both services log in as the server admin named by `database.user` in their
  charts. Logging in as `records_investor` / `records_curator` (created `NOLOGIN` by the bootstrap)
  is tracked on PROT-3996: a password per role per environment in Key Vault, synced as
  `investor-records-investor` / `investor-records-curator` (key `password`), set by
  `bootstrap/create-database.sql` with `ALTER ROLE … LOGIN PASSWORD`, created with a throwaway
  value by `deployment/test-stack.sh` for ci and local, and read by each service as
  `INVESTOR_RECORDS_DATABASE_PASSWORD`.

  To rotate a password, change it in Key Vault, let it resync, redeploy `investor-records`, then
  restart the service.
- **Entra authentication**, later, to replace the passwords: each service gets a managed identity
  and logs in with a token, so there is no password to store or rotate.
