-- At redemption the investor ticks a box accepting the redemption amount as payment in full for
-- the tokens they surrender. The counsel confirmed no signature is needed. This replaces V2's
-- redemption_signature, which assumed a typed name and was never written.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM redemption_signature) THEN
        RAISE EXCEPTION 'redemption_signature has rows; move them before dropping it';
    END IF;
END
$$;

DROP TABLE redemption_signature;

-- One row per redemption proposal. amount_atomic is in vTokens; wording_version names the
-- checkbox text accepted.
CREATE TABLE redemption_acceptance (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    did privy_did NOT NULL REFERENCES investor,
    vault solana_pubkey NOT NULL,
    wallet solana_pubkey NOT NULL,
    proposal_id u64 NOT NULL,
    proposal_pda solana_pubkey NOT NULL UNIQUE,
    amount_atomic u64 NOT NULL CHECK (amount_atomic > 0),
    wording_version TEXT NOT NULL CHECK (length(btrim(wording_version)) > 0),
    accepted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (vault, wallet, proposal_id)
);

CREATE INDEX redemption_acceptance_did ON redemption_acceptance (did, accepted_at DESC);

GRANT SELECT, INSERT ON redemption_acceptance TO records_investor;
GRANT SELECT ON redemption_acceptance TO records_curator;
