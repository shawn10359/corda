-- records_investor and records_curator are created by bootstrap/create-database.sql before this
-- runs. This migration only grants them access.

CREATE DOMAIN solana_pubkey AS VARCHAR(44) CHECK (VALUE ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$');

CREATE DOMAIN privy_did AS VARCHAR(128) CHECK (VALUE LIKE 'did:privy:%');

-- Proposal ids are full-range u64 hashes, which BIGINT would show as negative.
CREATE DOMAIN u64 AS NUMERIC(20, 0) CHECK (VALUE BETWEEN 0 AND 18446744073709551615);

CREATE TYPE kyc_subject_type AS ENUM ('individual', 'company');

CREATE TYPE record_source AS ENUM ('app', 'privy_migration');

CREATE TYPE review_decision AS ENUM ('accept', 'mismatch');

CREATE TABLE investor (
    did privy_did PRIMARY KEY,
    kyc_subject_type kyc_subject_type,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE terms_acceptance (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    did privy_did NOT NULL REFERENCES investor,
    terms_version TEXT NOT NULL,
    accepted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    source record_source NOT NULL DEFAULT 'app'
);

CREATE INDEX terms_acceptance_did_accepted_at ON terms_acceptance (did, accepted_at DESC);

-- A re-grant clears revoked_at on the same row; audit_event keeps the history.
CREATE TABLE vault_access (
    did privy_did NOT NULL REFERENCES investor,
    vault solana_pubkey NOT NULL,
    granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at TIMESTAMPTZ,
    source record_source NOT NULL DEFAULT 'app',
    PRIMARY KEY (did, vault)
);

-- The on-chain whitelist entry holds no wallet address, so this is the only record of which
-- wallets were granted.
CREATE TABLE vault_wallet_grant (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    did privy_did NOT NULL,
    vault solana_pubkey NOT NULL,
    wallet solana_pubkey NOT NULL,
    granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at TIMESTAMPTZ,
    source record_source NOT NULL DEFAULT 'app',
    UNIQUE (did, vault, wallet),
    FOREIGN KEY (did, vault) REFERENCES vault_access
);

CREATE INDEX vault_wallet_grant_wallet ON vault_wallet_grant (wallet);

CREATE TABLE subscription_signature (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    did privy_did NOT NULL REFERENCES investor,
    vault solana_pubkey NOT NULL,
    wallet solana_pubkey NOT NULL,
    proposal_id u64 NOT NULL,
    proposal_pda solana_pubkey NOT NULL UNIQUE,
    amount_atomic u64 NOT NULL CHECK (amount_atomic > 0),
    typed_name TEXT NOT NULL CHECK (length(btrim(typed_name)) BETWEEN 1 AND 256),
    subject_type kyc_subject_type NOT NULL,
    wording_version TEXT NOT NULL,
    document_set_id TEXT NOT NULL,
    documents JSONB NOT NULL CHECK (jsonb_typeof(documents) = 'object'),
    signed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    submit_by TIMESTAMPTZ NOT NULL,
    source record_source NOT NULL DEFAULT 'app',
    UNIQUE (vault, wallet, proposal_id),
    CHECK (submit_by > signed_at)
);

CREATE INDEX subscription_signature_did ON subscription_signature (did);

-- The latest row per signature is the verdict; a correction adds a row.
CREATE TABLE signature_review (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    signature_id UUID NOT NULL REFERENCES subscription_signature,
    decision review_decision NOT NULL,
    reviewer_id TEXT NOT NULL,
    kyc_name_shown TEXT NOT NULL,
    note TEXT,
    decided_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX signature_review_signature_decided_at ON signature_review (signature_id, decided_at DESC);

CREATE TABLE audit_event (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    subject_did privy_did,
    vault solana_pubkey,
    wallet solana_pubkey,
    details JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(details) = 'object'),
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX audit_event_subject_did ON audit_event (subject_did, occurred_at DESC);
CREATE INDEX audit_event_vault ON audit_event (vault, occurred_at DESC);

-- Written by the backfill only, which runs as the migrator.
CREATE TABLE privy_metadata_archive (
    did privy_did PRIMARY KEY,
    raw JSONB NOT NULL,
    captured_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    source_env TEXT NOT NULL
);

-- On a shared server, other accounts could otherwise connect and read the public schema.
DO $$
BEGIN
    EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO records_investor, records_curator', current_database());
END
$$;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO records_investor, records_curator;

-- Legal records are append-only: neither role gets UPDATE or DELETE on terms, signatures,
-- verdicts or the audit log.
GRANT SELECT, INSERT ON investor TO records_investor;
GRANT UPDATE (kyc_subject_type) ON investor TO records_investor;
GRANT SELECT, INSERT ON terms_acceptance TO records_investor;
GRANT SELECT, INSERT ON subscription_signature TO records_investor;
GRANT SELECT ON vault_access TO records_investor;

GRANT SELECT ON investor TO records_curator;
GRANT INSERT (did) ON investor TO records_curator;
GRANT SELECT ON terms_acceptance TO records_curator;
GRANT SELECT ON subscription_signature TO records_curator;
GRANT SELECT, INSERT ON signature_review TO records_curator;
GRANT SELECT, INSERT ON vault_access TO records_curator;
GRANT UPDATE (granted_at, revoked_at) ON vault_access TO records_curator;
GRANT SELECT, INSERT ON vault_wallet_grant TO records_curator;
GRANT UPDATE (granted_at, revoked_at) ON vault_wallet_grant TO records_curator;
GRANT SELECT, INSERT ON audit_event TO records_curator;
