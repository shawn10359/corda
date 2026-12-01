-- The app writes one row per acknowledgement of the offering documents. Rows migrated from Privy
-- carry the per-set aggregate that metadata held.
CREATE TABLE deposit_acknowledgement (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    did privy_did NOT NULL REFERENCES investor,
    document_set_id TEXT NOT NULL,
    -- NULL only for a migrated set id that is no longer in the registry.
    documents JSONB CHECK (documents IS NULL OR jsonb_typeof(documents) = 'object'),
    first_acknowledged_at TIMESTAMPTZ NOT NULL,
    last_acknowledged_at TIMESTAMPTZ NOT NULL,
    count INTEGER NOT NULL CHECK (count >= 1),
    source record_source NOT NULL DEFAULT 'app',
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (last_acknowledged_at >= first_acknowledged_at)
);

CREATE INDEX deposit_acknowledgement_did ON deposit_acknowledgement (did, recorded_at DESC);

-- A redemption is signed by typing a name, as a subscription is. amount_atomic is in vTokens.
CREATE TABLE redemption_signature (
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
    signed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    submit_by TIMESTAMPTZ NOT NULL,
    source record_source NOT NULL DEFAULT 'app',
    UNIQUE (vault, wallet, proposal_id),
    CHECK (submit_by > signed_at)
);

CREATE INDEX redemption_signature_did ON redemption_signature (did);

GRANT SELECT, INSERT ON deposit_acknowledgement TO records_investor;
GRANT SELECT ON deposit_acknowledgement TO records_curator;
GRANT SELECT, INSERT ON redemption_signature TO records_investor;
GRANT SELECT ON redemption_signature TO records_curator;
